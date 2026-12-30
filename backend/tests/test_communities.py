import base64
import threading
import uuid
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from datetime import timezone as dt_timezone

import pytest
from django.db import IntegrityError, connection, transaction
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.settings import api_settings
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import rules, services
from apps.communities.models import Community, Membership, Role
from apps.communities.serializers import CommunitySerializer
from config.cursors import decode, encode
from tests import concurrency

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

URL = "/api/communities/"


def detail(community_id: object) -> str:
    return f"{URL}{community_id}/"


def create(client: APIClient, name: str) -> str:
    response = client.post(URL, {"name": name}, format="json")
    assert response.status_code == 201, response.content
    return str(response.json()["id"])


def communities_page(
    client: APIClient, cursor: str | None = None
) -> tuple[list[dict[str, object]], str | None]:
    params = {"cursor": cursor} if cursor is not None else {}
    response = client.get(URL, params)
    assert response.status_code == 200
    body = response.json()
    assert isinstance(body, dict) and set(body) == {"communities", "next_cursor"}
    communities: list[dict[str, object]] = body["communities"]
    next_cursor: str | None = body["next_cursor"]
    return communities, next_cursor


def cursor_token(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode()).rstrip(b"=").decode()


def test_encode_writes_a_date_outside_utc_as_utc_canonical() -> None:
    at = datetime(2026, 12, 24, 12, 0, tzinfo=dt_timezone(timedelta(hours=-3)))

    token = encode(at, "1")

    assert token == cursor_token("2026-12-24T15:00:00+00:00|1")
    assert decode(token, rules.COMMUNITY_CURSOR_MAX_LENGTH) == (
        datetime(2026, 12, 24, 15, 0, tzinfo=UTC),
        "1",
    )


def joins(
    account: Account, count: int, *, start: int = 0, base: datetime | None = None
) -> list[Membership]:
    """Pertencimentos direto no banco, com `joined_at` crescente e controlado."""
    origin = base if base is not None else timezone.now() - timedelta(days=1)
    memberships: list[Membership] = []
    for n in range(count):
        community = Community.objects.create(name=f"Comunidade {start + n}")
        membership = Membership.objects.create(
            community=community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
        )
        Membership.objects.filter(pk=membership.pk).update(
            joined_at=origin + timedelta(minutes=start + n)
        )
        memberships.append(membership)
    return memberships


# --- criar, listar, ver ---


def test_whoever_creates_a_community_is_its_owner(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")

    response = client_for(ana).post(URL, {"name": "Mix de Quinta"}, format="json")

    assert response.status_code == 201
    community_id = response.json()["id"]
    membership = Membership.objects.get()
    assert response.json() == {
        "id": community_id,
        "name": "Mix de Quinta",
        "role": "owner",
        "member_id": str(membership.member_id),
    }
    assert (str(membership.community_id), membership.account_id, membership.role) == (
        community_id,
        ana.pk,
        Role.OWNER,
    )
    assert membership.member_id != ana.pk


@pytest.mark.django_db(transaction=True)
def test_the_created_community_response_is_built_before_the_commit(
    make_account: MakeAccount,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ana = make_account("ana")
    threads: list[threading.Thread] = []
    outcomes: list[list[str]] = []
    original = CommunitySerializer.to_representation

    def reading(serializer: CommunitySerializer, membership: Membership) -> dict[str, object]:
        # A exclusão concorrente entra no instante em que a resposta é montada.
        thread, outcome = concurrency.start_competing(
            lambda: services.delete_community(ana, membership.community_id),
            refusals=(services.MemberNotFound,),
        )
        threads.append(thread)
        outcomes.append(outcome)
        return original(serializer, membership)

    monkeypatch.setattr(CommunitySerializer, "to_representation", reading)
    try:
        response = client_for(ana).post(URL, {"name": "Mix de Quinta"}, format="json")
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert response.status_code == 201
    # A comunidade ainda não commitada não existe para quem tenta apagá-la.
    assert outcomes == [["MemberNotFound"]]
    community_id = response.json()["id"]
    assert Community.objects.filter(pk=community_id).exists()


def test_each_community_has_its_own_member_id_for_the_same_account(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    client = client_for(ana)

    first = client.post(URL, {"name": "Mix de Quinta"}, format="json").json()
    second = client.post(URL, {"name": "Aquecimento"}, format="json").json()

    assert first["member_id"] != second["member_id"]
    assert {first["member_id"], second["member_id"]} != {str(ana.pk)}
    rows = list(Membership.objects.filter(account=ana).values_list("member_id", flat=True))
    assert {str(row) for row in rows} == {first["member_id"], second["member_id"]}


def test_the_list_has_only_my_communities(make_account: MakeAccount, client_for: ClientFor) -> None:
    ana_account, bia_account = make_account("ana"), make_account("bia")
    ana, bia = client_for(ana_account), client_for(bia_account)
    first = create(ana, "Mix de Quinta")
    create(bia, "Só da Bia")
    second = create(ana, "Aquecimento")

    response = ana.get(URL)

    assert response.status_code == 200
    first_member = Membership.objects.get(community_id=first, account=ana_account)
    second_member = Membership.objects.get(community_id=second, account=ana_account)
    assert response.json() == {
        "communities": [
            {
                "id": first,
                "name": "Mix de Quinta",
                "role": "owner",
                "member_id": str(first_member.member_id),
            },
            {
                "id": second,
                "name": "Aquecimento",
                "role": "owner",
                "member_id": str(second_member.member_id),
            },
        ],
        "next_cursor": None,
    }


def test_a_member_sees_the_community_and_its_members_without_external_identity(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("sub-externo-da-ana"), make_account("sub-externo-da-bia")
    community_id = create(client_for(ana), "Mix de Quinta")
    Membership.objects.create(
        community_id=community_id, account=bia, role=Role.MEMBER, member_id=uuid.uuid4()
    )
    create(client_for(make_account("carla")), "De outra pessoa")

    response = client_for(bia).get(detail(community_id))

    assert response.status_code == 200
    body = response.json()
    ana_membership = Membership.objects.get(community_id=community_id, account=ana)
    bia_membership = Membership.objects.get(community_id=community_id, account=bia)
    assert {k: body[k] for k in ("id", "name", "role", "member_id")} == {
        "id": community_id,
        "name": "Mix de Quinta",
        "role": "member",
        "member_id": str(bia_membership.member_id),
    }
    assert set(body) == {"id", "name", "role", "member_id", "members"}
    assert [set(m) for m in body["members"]] == [{"member_id", "role", "joined_at"}] * 2
    assert [(m["member_id"], m["role"]) for m in body["members"]] == [
        (str(ana_membership.member_id), "owner"),
        (str(bia_membership.member_id), "member"),
    ]
    assert ana_membership.member_id != bia_membership.member_id
    text = response.content.decode()
    assert "sub-externo" not in text
    assert str(ana.pk) not in text
    assert str(bia.pk) not in text


def test_who_is_not_a_member_gets_the_same_answer_as_for_a_community_that_does_not_exist(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = client_for(make_account("ana"))
    community_id = create(ana, "Mix de Quinta")
    assert ana.get(detail(community_id)).status_code == 200
    estranho = client_for(make_account("estranho"))
    # Ser membro de alguma comunidade não abre as outras.
    create(estranho, "Do estranho")

    real = estranho.get(detail(community_id))
    inexistente = estranho.get(detail(uuid.uuid4()))

    assert real.status_code == 404
    assert real.json() == {"code": "not_found"}
    assert (inexistente.status_code, inexistente.content) == (real.status_code, real.content)


def test_role_and_id_sent_by_the_client_are_ignored(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    chosen = str(uuid.uuid4())

    response = client_for(make_account("ana")).post(
        URL, {"name": "Mix", "role": "member", "id": chosen}, format="json"
    )

    assert response.status_code == 201
    assert response.json()["role"] == "owner"
    assert response.json()["id"] != chosen


# --- nome ---


def test_the_name_is_trimmed_and_may_have_accents(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    response = client_for(make_account("ana")).post(
        URL, {"name": "  Várzea São João  "}, format="json"
    )

    assert response.status_code == 201
    assert response.json()["name"] == "Várzea São João"


def test_a_name_of_exactly_60_characters_is_accepted(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    create(client_for(make_account("ana")), "a" * 60)


@pytest.mark.parametrize(
    "body",
    [{}, {"name": ""}, {"name": "   "}, {"name": "a" * 61}, {"name": "a\x00b"}, {"name": None}],
    ids=["ausente", "vazio", "só espaços", "61 caracteres", "com NUL", "nulo"],
)
def test_an_invalid_name_creates_nothing(
    make_account: MakeAccount, client_for: ClientFor, body: dict[str, object]
) -> None:
    response = client_for(make_account("ana")).post(URL, body, format="json")

    assert response.status_code == 400
    assert response.json() == {"code": "invalid_request"}
    assert not Community.objects.exists()


def test_a_name_with_a_lone_surrogate_creates_nothing(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    body = '{"name": "a\\ud800b"}'

    response = client_for(make_account("ana")).post(URL, body, content_type="application/json")

    assert response.status_code == 400
    assert response.json() == {"code": "invalid_request"}
    assert not Community.objects.exists()


@pytest.mark.parametrize(
    "name",
    [
        "a\x1bb",
        "a\nb",
        "a\x7fb",
        "a\u200bb",
        "a\u202eb",
        "a\ufeffb",
        "a\u200db",
        "a\u2028b",
        "a\u2029b",
    ],
    ids=["ESC", "LF", "DEL", "U+200B", "U+202E", "U+FEFF", "U+200D", "U+2028", "U+2029"],
)
def test_a_name_with_control_format_or_separator_character_creates_nothing(
    make_account: MakeAccount, client_for: ClientFor, name: str
) -> None:
    response = client_for(make_account("ana")).post(URL, {"name": name}, format="json")

    assert response.status_code == 400
    assert response.json() == {"code": "invalid_request"}
    assert not Community.objects.exists()


@pytest.mark.parametrize(
    "name",
    [
        "\u3164",
        "\u2800",
        "\u115f",
        "\u1160",
        "\uffa0",
        "\u303f",
        "\U0001d159",
        "\u3164 \u2800",
        "\u034f",
        "\ue000",
        "\u2065",
    ],
    ids=[
        "U+3164",
        "U+2800",
        "U+115F",
        "U+1160",
        "U+FFA0",
        "U+303F",
        "U+1D159",
        "mistura",
        "U+034F",
        "U+E000",
        "U+2065",
    ],
)
def test_a_name_without_a_visible_character_creates_nothing(
    make_account: MakeAccount, client_for: ClientFor, name: str
) -> None:
    response = client_for(make_account("ana")).post(URL, {"name": name}, format="json")

    assert response.status_code == 400
    assert response.json() == {"code": "invalid_request"}
    assert not Community.objects.exists()


@pytest.mark.parametrize("name", ["Mix\u3164", "\u3164Mix"], ids=["no fim", "no começo"])
def test_a_visible_name_may_contain_an_invisible_filler(
    make_account: MakeAccount, client_for: ClientFor, name: str
) -> None:
    response = client_for(make_account("ana")).post(URL, {"name": name}, format="json")

    assert response.status_code == 201
    assert response.json()["name"] == name


@pytest.mark.parametrize(
    "name", ["42", "---", "\U0001f680"], ids=["número", "pontuação", "símbolo"]
)
def test_a_name_with_numbers_punctuation_or_symbol_is_accepted(
    make_account: MakeAccount, client_for: ClientFor, name: str
) -> None:
    response = client_for(make_account("ana")).post(URL, {"name": name}, format="json")

    assert response.status_code == 201
    assert response.json()["name"] == name


# --- limite de 5 comunidades por dono ---


def test_the_sixth_community_of_an_owner_is_refused(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    for n in range(5):
        services.create_community(ana, f"Comunidade {n}")
    assert Membership.objects.filter(account=ana, role=Role.OWNER).count() == 5

    response = client_for(ana).post(URL, {"name": "A sexta"}, format="json")

    assert response.status_code == 409
    assert response.json() == {"code": "community_limit_reached"}
    assert Community.objects.count() == 5


def test_being_a_member_elsewhere_does_not_count_towards_the_owner_limit(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    for n in range(5):
        theirs = services.create_community(bia, f"Da Bia {n}").community
        Membership.objects.create(
            community=theirs, account=ana, role=Role.MEMBER, member_id=uuid.uuid4()
        )

    create(client_for(ana), "Minha primeira")


def attempt_creation(account: Account, barrier: threading.Barrier, outcomes: list[str]) -> None:
    try:
        # Conecta antes da barreira: senão a abertura da conexão pode pôr as threads em fila.
        connection.ensure_connection()
        barrier.wait(timeout=10)
        services.create_community(account, "Disputada")
        outcomes.append("criada")
    except services.CommunityLimitReached:
        outcomes.append("recusada")
    finally:
        connection.close()


@pytest.mark.django_db(transaction=True)
def test_simultaneous_creations_never_pass_the_limit(make_account: MakeAccount) -> None:
    for round_number in range(20):
        ana = make_account(f"ana-{round_number}")
        for n in range(4):
            services.create_community(ana, f"Comunidade {n}")
        barrier = threading.Barrier(4)
        outcomes: list[str] = []

        threads = [
            threading.Thread(target=attempt_creation, args=(ana, barrier, outcomes))
            for _ in range(4)
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)

        assert sorted(outcomes) == ["criada", "recusada", "recusada", "recusada"]
        assert Membership.objects.filter(account=ana, role=Role.OWNER).count() == 5


def test_the_twentieth_community_can_be_created_and_the_twenty_first_is_refused(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    joins(ana, 19)
    client = client_for(ana)

    accepted = client.post(URL, {"name": "A vigésima"}, format="json")
    refused = client.post(URL, {"name": "A vigésima primeira"}, format="json")

    assert accepted.status_code == 201
    assert (refused.status_code, refused.json()) == (409, {"code": "community_limit_reached"})
    assert Membership.objects.filter(account=ana).count() == 20
    assert Community.objects.count() == 20
    assert Community.objects.filter(name="A vigésima").exists()


# --- paginação da lista ---


def test_an_empty_list_has_no_cursor(make_account: MakeAccount, client_for: ClientFor) -> None:
    response = client_for(make_account("ana")).get(URL)

    assert response.status_code == 200
    assert response.json() == {"communities": [], "next_cursor": None}


def test_the_list_walks_every_page_without_repeating_communities(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    joined = joins(ana, 25)
    client = client_for(ana)
    pages: list[list[object]] = []
    cursor: str | None = None
    while True:
        page, cursor = communities_page(client, cursor)
        pages.append([row["id"] for row in page])
        if cursor is None:
            break
        assert len(pages) < 10

    assert [len(page) for page in pages] == [10, 10, 5]
    assert [community_id for page in pages for community_id in page] == [
        str(membership.community_id) for membership in joined
    ]


@pytest.mark.parametrize(
    ("count", "has_next"),
    [(9, False), (10, False), (11, True)],
    ids=["9", "10", "11"],
)
def test_the_page_boundary_sends_a_cursor_only_when_something_is_left(
    make_account: MakeAccount, client_for: ClientFor, count: int, has_next: bool
) -> None:
    ana = make_account("ana")
    joined = joins(ana, count)

    page, cursor = communities_page(client_for(ana))

    assert [row["id"] for row in page] == [
        str(membership.community_id) for membership in joined[:10]
    ]
    assert (cursor is not None) is has_next


def test_a_new_membership_between_pages_does_not_shift_the_next_page(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    base = timezone.now() - timedelta(days=1)
    joined = joins(ana, 15, base=base)
    client = client_for(ana)
    first, cursor = communities_page(client)
    assert cursor is not None
    intercalated = Community.objects.create(name="Nova no meio")
    newcomer = Membership.objects.create(
        community=intercalated, account=ana, role=Role.MEMBER, member_id=uuid.uuid4()
    )
    Membership.objects.filter(pk=newcomer.pk).update(joined_at=base + timedelta(minutes=5))

    rest, end = communities_page(client, cursor)

    assert [row["id"] for row in first][-1] == str(joined[9].community_id)
    assert [row["id"] for row in rest] == [
        str(membership.community_id) for membership in joined[10:]
    ]
    assert end is None


@pytest.mark.parametrize(
    "victim", ["cursor", "next-page-first"], ids=["a do cursor", "a primeira da página seguinte"]
)
def test_a_left_membership_between_pages_does_not_skip_or_repeat(
    make_account: MakeAccount, client_for: ClientFor, victim: str
) -> None:
    ana = make_account("ana")
    joined = joins(ana, 15)
    client = client_for(ana)
    _, cursor = communities_page(client)
    assert cursor is not None
    gone = joined[9] if victim == "cursor" else joined[10]
    Membership.objects.filter(pk=gone.pk).delete()

    rest, end = communities_page(client, cursor)

    expected = [membership for membership in joined[10:] if membership.pk != gone.pk]
    assert [row["id"] for row in rest] == [str(membership.community_id) for membership in expected]
    assert end is None


def test_a_tie_in_joined_at_is_broken_by_insertion_order_and_the_cursor_walks_it(
    make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = make_account("ana")
    joined = joins(ana, 3)
    same = timezone.now() - timedelta(days=1)
    Membership.objects.filter(account=ana).update(joined_at=same)
    monkeypatch.setattr(rules, "COMMUNITY_PAGE_SIZE", 1)
    client = client_for(ana)

    pages: list[object] = []
    cursor: str | None = None
    while True:
        page, cursor = communities_page(client, cursor)
        pages.append(page[0]["id"])
        if cursor is None:
            break
        assert len(pages) < 10

    assert pages == [str(membership.community_id) for membership in joined]


def test_the_list_follows_joined_at_and_the_cursor_cuts_by_joined_at_not_just_pk(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    base = timezone.now() - timedelta(days=1)
    joined = joins(ana, 15)
    for index, membership in enumerate(joined):
        Membership.objects.filter(pk=membership.pk).update(
            joined_at=base + timedelta(minutes=15 - index)
        )
    expected = [membership for membership in reversed(joined)]
    client = client_for(ana)

    first, cursor = communities_page(client)
    assert cursor is not None
    rest, end = communities_page(client, cursor)

    assert [row["id"] for row in first] == [
        str(membership.community_id) for membership in expected[:10]
    ]
    assert [row["id"] for row in rest] == [
        str(membership.community_id) for membership in expected[10:]
    ]
    assert end is None


def test_a_cursor_after_every_community_returns_an_empty_page(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    joins(ana, 1)
    after = cursor_token("2999-01-01T00:00:00+00:00|1")

    response = client_for(ana).get(URL, {"cursor": after})

    assert (response.status_code, response.json()) == (
        200,
        {"communities": [], "next_cursor": None},
    )


@pytest.mark.parametrize(
    "cursor",
    [
        "",
        "abc",
        "nao*base64",
        cursor_token("sem-separador"),
        cursor_token("nao-data|1"),
        cursor_token("2026-12-24T12:00:00|1"),
        cursor_token("2026-12-24T12:00:00+00:00|nao-inteiro"),
        cursor_token("0001-01-01T00:00:00+04:00|1"),
        cursor_token("9999-12-31T23:59:59-14:00|1"),
        cursor_token("2026-12-24 12:00:00+00:00|1"),
        cursor_token("2026-12-24T12:00:00Z|1"),
        cursor_token("2026-12-24T12:00:00-03:00|1"),
        cursor_token("2026-12-24T12:00:00+00:00|01"),
        cursor_token("2026-12-24T12:00:00+00:00|+1"),
        cursor_token("2026-12-24T12:00:00+00:00|0"),
        cursor_token("2026-12-24T12:00:00+00:00|-1"),
        cursor_token("2026-12-24T12:00:00+00:00|9223372036854775808"),
        base64.urlsafe_b64encode(b"2026-12-24T12:00:00+00:00|12").decode(),
        "a" * 201,
    ],
    ids=[
        "vazio",
        "abc",
        "não base64",
        "sem separador",
        "não data",
        "sem fuso",
        "pk não inteiro",
        "data mínima com fuso",
        "data máxima com fuso",
        "espaço no lugar do T",
        "Z",
        "offset",
        "pk com zero à esquerda",
        "pk com mais",
        "pk zero",
        "pk negativo",
        "pk acima do bigint",
        "base64 com padding",
        "acima do limite de tamanho",
    ],
)
def test_an_invalid_cursor_is_a_bad_request(
    make_account: MakeAccount, client_for: ClientFor, cursor: str
) -> None:
    ana = make_account("ana")
    joins(ana, 1)

    response = client_for(ana).get(URL, {"cursor": cursor})

    assert (response.status_code, response.json()) == (400, {"code": "invalid_request"})


def test_a_valid_cursor_longer_than_the_limit_is_refused(
    make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "COMMUNITY_CURSOR_MAX_LENGTH", 20)
    ana = make_account("ana")
    joins(ana, 1)
    valid = cursor_token("2026-12-24T12:00:00+00:00|1")

    response = client_for(ana).get(URL, {"cursor": valid})

    assert (response.status_code, response.json()) == (400, {"code": "invalid_request"})


def test_a_cursor_from_another_account_only_walks_this_accounts_list(
    make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    base = timezone.now() - timedelta(days=1)
    joins(ana, 2, base=base)
    bia_joined = joins(bia, 2, base=base)
    Membership.objects.filter(pk=bia_joined[0].pk).update(joined_at=base - timedelta(minutes=5))
    Membership.objects.filter(pk=bia_joined[1].pk).update(joined_at=base + timedelta(minutes=30))
    monkeypatch.setattr(rules, "COMMUNITY_PAGE_SIZE", 1)
    _, cursor = communities_page(client_for(ana))
    assert cursor is not None

    page, end = communities_page(client_for(bia), cursor)

    assert [row["id"] for row in page] == [str(bia_joined[1].community_id)]
    assert end is None


def test_a_cursor_page_asks_the_same_number_of_queries(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    joins(ana, 15)
    client = client_for(ana)
    with CaptureQueriesContext(connection) as first:
        page, cursor = communities_page(client)
    assert len(page) == 10
    assert cursor is not None
    with CaptureQueriesContext(connection) as rest:
        communities_page(client, cursor)

    assert len(rest) == len(first)


# --- quem pode chamar ---


def test_anonymous_is_refused_on_every_route(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    community_id = create(client_for(make_account("ana")), "Mix")
    anonymous = APIClient()

    answers = {
        "listar": anonymous.get(URL),
        "criar": anonymous.post(URL, {"name": "x"}, format="json"),
        "ver": anonymous.get(detail(community_id)),
    }

    assert {k: (r.status_code, r.json()) for k, r in answers.items()} == {
        k: (403, {"code": "not_authenticated"}) for k in answers
    }
    assert Community.objects.count() == 1


def test_a_session_without_the_csrf_token_cannot_create(make_account: MakeAccount) -> None:
    client = APIClient(enforce_csrf_checks=True)
    client.force_login(make_account("ana"))
    assert client.get(URL).status_code == 200

    response = client.post(URL, {"name": "Mix"}, format="json")

    assert response.status_code == 403
    assert response.json() == {"code": "permission_denied"}
    assert not Community.objects.exists()


def test_the_sixth_creation_request_in_a_minute_is_throttled(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = client_for(make_account("ana"))
    for _ in range(5):
        assert ana.post(URL, {"name": ""}, format="json").status_code == 400

    response = ana.post(URL, {"name": "Mix"}, format="json")

    assert response.status_code == 429
    assert response.json() == {"code": "throttled"}
    assert not Community.objects.exists()


def test_reading_is_not_throttled_by_the_creation_limit(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = client_for(make_account("ana"))

    assert [ana.get(URL).status_code for _ in range(8)] == [200] * 8


# --- forma das respostas ---


def test_only_json_goes_in_and_out_and_errors_carry_only_a_code(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = client_for(make_account("ana"))

    answers = {
        "formulário": ana.post(URL, {"name": "Mix"}, format="multipart"),
        "json quebrado": ana.post(URL, "{", content_type="application/json"),
        "pede html": ana.get(URL, HTTP_ACCEPT="text/html"),
        "método": ana.delete(URL),
    }

    assert {k: (r.status_code, r.json()) for k, r in answers.items()} == {
        "formulário": (415, {"code": "unsupported_media_type"}),
        "json quebrado": (400, {"code": "parse_error"}),
        "pede html": (406, {"code": "not_acceptable"}),
        "método": (405, {"code": "method_not_allowed"}),
    }
    assert not Community.objects.exists()


def test_no_api_answer_may_be_cached(make_account: MakeAccount, client_for: ClientFor) -> None:
    ana = client_for(make_account("ana"))
    community_id = create(ana, "Mix")

    answers = {
        "listar": ana.get(URL),
        "criar": ana.post(URL, {"name": "Outra"}, format="json"),
        "ver": ana.get(detail(community_id)),
        "anônimo": APIClient().get(URL),
    }

    assert {k: r.headers.get("Cache-Control") for k, r in answers.items()} == {
        k: "no-store" for k in answers
    }


def test_a_view_without_its_own_rules_is_already_closed() -> None:
    def names(classes: Sequence[object]) -> list[str]:
        return [getattr(c, "__name__", repr(c)) for c in classes]

    assert names(api_settings.DEFAULT_PERMISSION_CLASSES) == ["IsAuthenticated"]
    assert names(api_settings.DEFAULT_AUTHENTICATION_CLASSES) == ["SessionAuthentication"]
    assert names(api_settings.DEFAULT_PARSER_CLASSES) == ["JSONParser"]
    assert names(api_settings.DEFAULT_RENDERER_CLASSES) == ["JSONRenderer"]


# --- o que o banco garante, mesmo sem passar pela API ---


@pytest.mark.parametrize(
    ("same_account", "role"),
    [(True, Role.MEMBER), (False, Role.OWNER), (False, "admin")],
    ids=["mesma conta duas vezes", "segundo dono", "papel desconhecido"],
)
def test_the_database_refuses_an_impossible_membership(
    make_account: MakeAccount, same_account: bool, role: str
) -> None:
    ana = make_account("ana")
    community = Community.objects.create(name="Mix")
    Membership.objects.create(
        community=community, account=ana, role=Role.OWNER, member_id=uuid.uuid4()
    )
    account = ana if same_account else make_account("bia")

    with pytest.raises(IntegrityError), transaction.atomic():
        Membership.objects.create(
            community=community, account=account, role=role, member_id=uuid.uuid4()
        )


def test_the_database_refuses_an_empty_name() -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        Community.objects.create(name="")

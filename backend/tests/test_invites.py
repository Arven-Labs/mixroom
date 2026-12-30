import hashlib
import threading
import uuid
from collections.abc import Callable, Sequence
from datetime import datetime, timedelta

import pytest
from django.db import IntegrityError, connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import rules, services
from apps.communities.models import Community, FormerMember, Invite, Membership, Role
from apps.communities.serializers import CommunitySerializer, InviteSerializer
from tests import concurrency

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

REDEEM = "/api/invites/redeem/"


def invites_url(community_id: object) -> str:
    return f"/api/communities/{community_id}/invites/"


def owned(account: Account, name: str = "Mix de Quinta") -> Membership:
    return services.create_community(account, name)


def add_members(community: Community, make_account: MakeAccount, count: int) -> None:
    for n in range(count):
        Membership.objects.create(
            community=community,
            account=make_account(f"membro-{community.pk}-{n}"),
            role=Role.MEMBER,
            member_id=uuid.uuid4(),
        )


def is_member(account: Account, community: Community) -> bool:
    return Membership.objects.filter(account=account, community=community).exists()


def join_directly(account: Account, count: int, start: int = 0) -> list[Community]:
    """Pertencimentos como membro direto no banco, para preparar o teto (P-21)."""
    communities: list[Community] = []
    for n in range(count):
        community = Community.objects.create(name=f"Direta {start + n}")
        Membership.objects.create(
            community=community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
        )
        communities.append(community)
    return communities


# --- criar ---


def test_the_owner_creates_an_invite_and_sees_its_code_once(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    community = owned(ana).community

    response = client_for(ana).post(invites_url(community.pk), {}, format="json")

    assert response.status_code == 201
    assert response.headers["Cache-Control"] == "no-store"
    body = response.json()
    assert set(body) == {"id", "invite_code", "expires_at", "max_uses", "uses"}
    assert (body["max_uses"], body["uses"]) == (10, 0)
    assert len(body["invite_code"]) == 22
    invite = Invite.objects.get()
    assert invite.code_hash == hashlib.sha256(body["invite_code"].encode()).hexdigest()
    assert body["invite_code"] not in str(Invite.objects.values().get())
    remaining = invite.expires_at - timezone.now()
    assert timedelta(days=6, hours=23) < remaining <= timedelta(days=7)


@pytest.mark.django_db(transaction=True)
def test_the_invite_response_is_built_before_the_commit(
    make_account: MakeAccount,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    threads: list[threading.Thread] = []
    outcomes: list[list[str]] = []
    original = InviteSerializer.to_representation

    def reading(serializer: InviteSerializer, invite: Invite) -> dict[str, object]:
        # A revogação concorrente entra no instante em que a resposta é montada.
        thread, outcome = concurrency.start_competing(
            lambda: services.revoke_invite(membership, invite.pk),
            refusals=(services.InviteNotFound,),
        )
        threads.append(thread)
        outcomes.append(outcome)
        return original(serializer, invite)

    monkeypatch.setattr(InviteSerializer, "to_representation", reading)
    try:
        response = client_for(ana).post(invites_url(membership.community_id), {}, format="json")
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert response.status_code == 201
    # O convite ainda não commitado não existe para quem tenta revogá-lo.
    assert outcomes == [["InviteNotFound"]]
    saved = Invite.objects.get(pk=uuid.UUID(response.json()["id"]))
    assert saved.revoked_at is None


def test_two_invites_never_share_a_code(make_account: MakeAccount) -> None:
    membership = owned(make_account("ana"))

    codes = {services.create_invite(membership, 10, 7)[1] for _ in range(5)}

    assert len(codes) == 5


@pytest.mark.parametrize(
    "body",
    [{"max_uses": 1, "expires_in_days": 1}, {"max_uses": 50, "expires_in_days": 30}],
    ids=["mínimos", "máximos"],
)
def test_the_limits_of_an_invite_are_accepted(
    make_account: MakeAccount, client_for: ClientFor, body: dict[str, int]
) -> None:
    ana = make_account("ana")
    community = owned(ana).community

    response = client_for(ana).post(invites_url(community.pk), body, format="json")

    assert response.status_code == 201
    assert response.json()["max_uses"] == body["max_uses"]
    remaining = Invite.objects.get().expires_at - timezone.now()
    days = body["expires_in_days"]
    assert timedelta(days=days - 1, hours=23) < remaining <= timedelta(days=days)


@pytest.mark.parametrize(
    "body",
    [
        {"max_uses": 0},
        {"max_uses": 51},
        {"expires_in_days": 0},
        {"expires_in_days": 31},
        {"max_uses": "muitos"},
        {"max_uses": None},
    ],
    ids=["0 usos", "51 usos", "0 dias", "31 dias", "texto", "nulo"],
)
def test_an_invite_outside_the_limits_is_refused(
    make_account: MakeAccount, client_for: ClientFor, body: dict[str, object]
) -> None:
    ana = make_account("ana")
    community = owned(ana).community

    response = client_for(ana).post(invites_url(community.pk), body, format="json")

    assert response.status_code == 400
    assert response.json() == {"code": "invalid_request"}
    assert not Invite.objects.exists()


def test_the_eleventh_active_invite_is_refused_and_dead_ones_do_not_count(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    made = [services.create_invite(membership, 10, 7)[0] for _ in range(10)]
    url = invites_url(membership.community_id)

    refused = client_for(ana).post(url, {}, format="json")

    assert refused.status_code == 409
    assert refused.json() == {"code": "invite_limit_reached"}
    assert Invite.objects.count() == 10

    # Um revogado, um vencido e um esgotado liberam três vagas.
    Invite.objects.filter(pk=made[0].pk).update(revoked_at=timezone.now())
    Invite.objects.filter(pk=made[1].pk).update(expires_at=timezone.now() - timedelta(seconds=1))
    Invite.objects.filter(pk=made[2].pk).update(uses=10)

    statuses = [client_for(ana).post(url, {}, format="json").status_code for _ in range(4)]
    assert statuses == [201, 201, 201, 409]


def test_the_eleventh_creation_request_in_a_minute_is_throttled(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    community = owned(ana).community
    client = client_for(ana)
    url = invites_url(community.pk)
    for _ in range(10):
        assert client.post(url, {"max_uses": 0}, format="json").status_code == 400

    response = client.post(url, {}, format="json")

    assert response.status_code == 429
    assert response.json() == {"code": "throttled"}
    assert client.get(url).status_code == 200


# --- listar e revogar ---


def test_the_list_shows_only_usable_invites_and_never_the_code(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    usable, code = services.create_invite(membership, 5, 7)
    revoked = services.create_invite(membership, 5, 7)[0]
    Invite.objects.filter(pk=revoked.pk).update(revoked_at=timezone.now())
    expired = services.create_invite(membership, 5, 7)[0]
    Invite.objects.filter(pk=expired.pk).update(expires_at=timezone.now() - timedelta(seconds=1))
    used_up = services.create_invite(membership, 5, 7)[0]
    Invite.objects.filter(pk=used_up.pk).update(uses=5)
    other = owned(ana, "Outra")
    services.create_invite(other, 5, 7)
    # Gravado depois, mas com data anterior: só a ordenação o põe na frente.
    older = services.create_invite(membership, 5, 7)[0]
    Invite.objects.filter(pk=older.pk).update(created_at=usable.created_at - timedelta(hours=1))

    response = client_for(ana).get(invites_url(membership.community_id))

    assert response.status_code == 200
    body = response.json()
    assert [i["id"] for i in body] == [str(older.pk), str(usable.pk)]
    assert set(body[0]) == {"id", "expires_at", "max_uses", "uses"}
    assert code not in response.content.decode()
    assert usable.code_hash not in response.content.decode()


def test_a_revoked_invite_stops_working(make_account: MakeAccount, client_for: ClientFor) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    invite, code = services.create_invite(membership, 10, 7)
    url = f"{invites_url(membership.community_id)}{invite.pk}/"
    client = client_for(ana)

    assert client.delete(url).status_code == 204
    first = Invite.objects.get().revoked_at
    assert first is not None
    assert client.delete(url).status_code == 204
    assert Invite.objects.get().revoked_at == first
    response = client_for(bia).post(REDEEM, {"invite_code": code}, format="json")

    assert response.status_code == 409
    assert response.json() == {"code": "invite_revoked"}
    assert not is_member(bia, membership.community)


def test_an_owner_cannot_revoke_an_invite_of_another_community(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    mine = owned(ana)
    theirs = owned(bia, "Da Bia")
    invite = services.create_invite(theirs, 10, 7)[0]

    response = client_for(ana).delete(f"{invites_url(mine.community_id)}{invite.pk}/")

    assert response.status_code == 404
    assert response.json() == {"code": "not_found"}
    invite.refresh_from_db()
    assert invite.revoked_at is None


# --- quem pode ---


@pytest.mark.parametrize(("who", "status"), [("member", 403), ("stranger", 404)])
def test_only_the_owner_manages_invites(
    make_account: MakeAccount, client_for: ClientFor, who: str, status: int
) -> None:
    ana, outro = make_account("ana"), make_account("outro")
    membership = owned(ana)
    invite = services.create_invite(membership, 10, 7)[0]
    # Ser dono de outra comunidade não dá direito nenhum nesta.
    owned(outro, "Do outro")
    if who == "member":
        Membership.objects.create(
            community=membership.community, account=outro, role=Role.MEMBER, member_id=uuid.uuid4()
        )
    url = invites_url(membership.community_id)
    client = client_for(outro)

    answers = {
        "criar": client.post(url, {}, format="json"),
        "listar": client.get(url),
        "revogar": client.delete(f"{url}{invite.pk}/"),
    }

    code = "permission_denied" if status == 403 else "not_found"
    assert {k: (r.status_code, r.json()) for k, r in answers.items()} == {
        k: (status, {"code": code}) for k in answers
    }
    assert Invite.objects.count() == 1
    invite.refresh_from_db()
    assert invite.revoked_at is None


def test_anonymous_and_missing_csrf_are_refused(make_account: MakeAccount) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    invite, code = services.create_invite(membership, 10, 7)
    url = invites_url(membership.community_id)
    anonymous = APIClient()
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(bia)

    answers = {
        "anônimo cria": anonymous.post(url, {}, format="json"),
        "anônimo lista": anonymous.get(url),
        "anônimo revoga": anonymous.delete(f"{url}{invite.pk}/"),
        "anônimo resgata": anonymous.post(REDEEM, {"invite_code": code}, format="json"),
    }

    assert {k: (r.status_code, r.json()) for k, r in answers.items()} == {
        k: (403, {"code": "not_authenticated"}) for k in answers
    }
    without_csrf = no_token.post(REDEEM, {"invite_code": code}, format="json")
    assert (without_csrf.status_code, without_csrf.json()) == (403, {"code": "permission_denied"})
    assert not is_member(bia, membership.community)

    owner_without_token = APIClient(enforce_csrf_checks=True)
    owner_without_token.force_login(ana)
    refused = [
        owner_without_token.post(url, {}, format="json"),
        owner_without_token.delete(f"{url}{invite.pk}/"),
    ]
    assert [(r.status_code, r.json()) for r in refused] == [
        (403, {"code": "permission_denied"})
    ] * 2
    assert Invite.objects.get().revoked_at is None


def test_a_membership_that_stopped_being_the_owner_cannot_create(
    make_account: MakeAccount,
) -> None:
    """O papel é relido dentro da trava: o objeto de quem chama pode estar velho."""
    membership = owned(make_account("ana"))
    Membership.objects.filter(pk=membership.pk).update(role=Role.MEMBER)
    # Há outro dono: o que vale é o papel de quem pede, não existir dono.
    Membership.objects.create(
        community=membership.community,
        account=make_account("bia"),
        role=Role.OWNER,
        member_id=uuid.uuid4(),
    )

    with pytest.raises(services.NotOwner):
        services.create_invite(membership, 10, 7)

    assert not Invite.objects.exists()


def test_losing_the_role_midway_answers_forbidden(
    make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = make_account("ana")
    community = owned(ana).community

    def lost(*args: object, **kwargs: object) -> None:
        raise services.NotOwner

    monkeypatch.setattr(services, "create_invite", lost)

    response = client_for(ana).post(invites_url(community.pk), {}, format="json")

    assert (response.status_code, response.json()) == (403, {"code": "permission_denied"})


def test_creating_and_redeeming_are_counted_apart(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    community = owned(ana).community
    client = client_for(ana)
    url = invites_url(community.pk)
    for _ in range(10):
        client.post(url, {"max_uses": 0}, format="json")
    assert client.post(url, {}, format="json").status_code == 429

    response = client.post(REDEEM, {"invite_code": "A" * 22}, format="json")

    assert response.status_code == 404


def test_the_code_comes_from_sixteen_random_bytes(
    make_account: MakeAccount, monkeypatch: pytest.MonkeyPatch
) -> None:
    membership = owned(make_account("ana"))
    asked: list[object] = []

    def fake_token(nbytes: int) -> str:
        asked.append(nbytes)
        return "A" * 22

    monkeypatch.setattr("secrets.token_urlsafe", fake_token)

    code = services.create_invite(membership, 10, 7)[1]

    assert (asked, code) == ([16], "A" * 22)


# --- resgatar ---


def test_redeeming_a_code_makes_me_a_member(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    invite, code = services.create_invite(membership, 10, 7)

    response = client_for(bia).post(REDEEM, {"invite_code": code}, format="json")

    assert response.status_code == 200
    joined = Membership.objects.get(community=membership.community, account=bia)
    assert response.json() == {
        "id": str(membership.community_id),
        "name": "Mix de Quinta",
        "role": "member",
        "member_id": str(joined.member_id),
    }
    assert joined.member_id != bia.pk
    invite.refresh_from_db()
    assert invite.uses == 1


@pytest.mark.django_db(transaction=True)
def test_the_redeem_response_is_built_before_the_commit(
    make_account: MakeAccount,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    _, code = services.create_invite(membership, 10, 7)
    threads: list[threading.Thread] = []
    outcomes: list[list[str]] = []
    original = CommunitySerializer.to_representation

    def reading(serializer: CommunitySerializer, joined: Membership) -> dict[str, object]:
        # A saída concorrente entra no instante em que a resposta é montada.
        thread, outcome = concurrency.start_competing(
            lambda: services.leave(bia, membership.community_id),
            refusals=(services.MemberNotFound,),
        )
        threads.append(thread)
        outcomes.append(outcome)
        return original(serializer, joined)

    monkeypatch.setattr(CommunitySerializer, "to_representation", reading)
    try:
        response = client_for(bia).post(REDEEM, {"invite_code": code}, format="json")
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert response.status_code == 200
    # O pertencimento ainda não commitado não existe para quem tenta sair.
    assert outcomes == [["MemberNotFound"]]
    assert Membership.objects.filter(community=membership.community, account=bia).exists()


def test_coming_back_keeps_the_member_id(make_account: MakeAccount, client_for: ClientFor) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    _, first_code = services.create_invite(membership, 10, 7)
    client = client_for(bia)
    first = client.post(REDEEM, {"invite_code": first_code}, format="json").json()
    services.leave(bia, membership.community_id)
    _, second_code = services.create_invite(membership, 10, 7)

    again = client.post(REDEEM, {"invite_code": second_code}, format="json").json()

    assert again["member_id"] == first["member_id"]
    assert again["member_id"] != str(bia.pk)


def test_who_is_already_in_gets_the_community_back_without_spending_a_use(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    invite, code = services.create_invite(membership, 1, 7)
    assert client_for(bia).post(REDEEM, {"invite_code": code}, format="json").status_code == 200

    again = client_for(bia).post(REDEEM, {"invite_code": code}, format="json")
    owner = client_for(ana).post(REDEEM, {"invite_code": code}, format="json")

    assert (again.status_code, again.json()["role"]) == (200, "member")
    assert (owner.status_code, owner.json()["role"]) == (200, "owner")
    invite.refresh_from_db()
    assert invite.uses == 1
    assert Membership.objects.count() == 2


PAST = timezone.now() - timedelta(seconds=1)


@pytest.mark.parametrize(
    "dead",
    [
        {"revoked_at": timezone.now()},
        {"expires_at": PAST},
        {"uses": 10},
        {},
    ],
    ids=["revogado", "vencido", "esgotado", "comunidade cheia"],
)
def test_a_member_is_never_turned_away(
    make_account: MakeAccount, client_for: ClientFor, dead: dict[str, object]
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    Membership.objects.create(
        community=membership.community, account=bia, role=Role.MEMBER, member_id=uuid.uuid4()
    )
    if not dead:
        add_members(membership.community, make_account, 48)
    invite, code = services.create_invite(membership, 10, 7)
    Invite.objects.filter(pk=invite.pk).update(**dead)
    uses = Invite.objects.get().uses

    response = client_for(bia).post(REDEEM, {"invite_code": code}, format="json")

    assert (response.status_code, response.json()["role"]) == (200, "member")
    assert Invite.objects.get().uses == uses


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"expires_at": PAST}, "invite_expired"),
        ({"uses": 10}, "invite_exhausted"),
        ({"revoked_at": timezone.now()}, "invite_revoked"),
        ({"revoked_at": timezone.now(), "uses": 10}, "invite_revoked"),
        ({"revoked_at": timezone.now(), "expires_at": PAST}, "invite_revoked"),
        ({"expires_at": PAST, "uses": 10}, "invite_expired"),
    ],
    ids=[
        "vencido",
        "esgotado",
        "revogado",
        "revogado e esgotado",
        "revogado e vencido",
        "vencido e esgotado",
    ],
)
def test_a_dead_invite_says_why(
    make_account: MakeAccount, client_for: ClientFor, change: dict[str, object], code: str
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    invite, invite_code = services.create_invite(membership, 10, 7)
    Invite.objects.filter(pk=invite.pk).update(**change)

    response = client_for(bia).post(REDEEM, {"invite_code": invite_code}, format="json")

    assert response.status_code == 409
    assert response.json() == {"code": code}
    assert not is_member(bia, membership.community)


@pytest.mark.parametrize(
    "body",
    [
        {"invite_code": "A" * 22},
        {"invite_code": "curto"},
        {"invite_code": "A" * 10000},
        {"invite_code": "á" * 22},
        {"invite_code": ["A" * 22]},
        {},
        [],
    ],
    ids=["desconhecido", "curto", "enorme", "acentuado", "lista", "ausente", "corpo é lista"],
)
def test_a_code_that_is_not_an_invite_is_not_found(
    make_account: MakeAccount, client_for: ClientFor, body: object
) -> None:
    services.create_invite(owned(make_account("ana")), 10, 7)

    response = client_for(make_account("bia")).post(REDEEM, body, format="json")

    assert response.status_code == 404
    assert response.json() == {"code": "not_found"}
    assert Membership.objects.count() == 1


def test_the_fiftieth_member_gets_in_and_the_next_one_does_not(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    membership = owned(make_account("ana"))
    add_members(membership.community, make_account, 48)
    invite, code = services.create_invite(membership, 10, 7)
    bia, caio = make_account("bia"), make_account("caio")

    fiftieth = client_for(bia).post(REDEEM, {"invite_code": code}, format="json")
    next_one = client_for(caio).post(REDEEM, {"invite_code": code}, format="json")

    assert fiftieth.status_code == 200
    assert next_one.status_code == 409
    assert next_one.json() == {"code": "community_full"}
    assert not is_member(caio, membership.community)
    invite.refresh_from_db()
    assert invite.uses == 1


def test_an_exhausted_invite_speaks_before_a_full_community(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    membership = owned(make_account("ana"))
    add_members(membership.community, make_account, 49)
    invite, code = services.create_invite(membership, 10, 7)
    Invite.objects.filter(pk=invite.pk).update(uses=10)

    response = client_for(make_account("bia")).post(REDEEM, {"invite_code": code}, format="json")

    assert response.json() == {"code": "invite_exhausted"}


def plant(membership: Membership, code: str) -> None:
    """Um convite vivo para `code`, mesmo fora do formato que o sistema gera."""
    Invite.objects.create(
        community=membership.community,
        created_by_id=membership.account_id,
        code_hash=hashlib.sha256(code.encode()).hexdigest(),
        expires_at=timezone.now() + timedelta(days=1),
        max_uses=1,
    )


@pytest.mark.parametrize(
    "code",
    ["curto", "A" * 21, "A" * 23, "A" * 21 + "+", "á" * 22, "A" * 10000],
    ids=["curto", "21", "23", "sinal de mais", "acentuado", "enorme"],
)
def test_a_code_out_of_shape_is_not_even_looked_up(
    make_account: MakeAccount, client_for: ClientFor, code: str
) -> None:
    plant(owned(make_account("ana")), code)

    response = client_for(make_account("bia")).post(REDEEM, {"invite_code": code}, format="json")

    assert (response.status_code, response.json()) == (404, {"code": "not_found"})


def test_a_planted_code_in_shape_is_found(make_account: MakeAccount, client_for: ClientFor) -> None:
    """Controle do teste de cima: o convite plantado funciona."""
    plant(owned(make_account("ana")), "A" * 22)

    response = client_for(make_account("bia")).post(
        REDEEM, {"invite_code": "A" * 22}, format="json"
    )

    assert response.status_code == 200


def test_spaces_around_a_pasted_code_are_ignored(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    code = services.create_invite(owned(make_account("ana")), 10, 7)[1]

    response = client_for(make_account("bia")).post(
        REDEEM, {"invite_code": f" {code}\n"}, format="json"
    )

    assert response.status_code == 200


def test_the_eleventh_redeem_in_a_minute_is_throttled(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    membership = owned(ana)
    code = services.create_invite(membership, 10, 7)[1]
    client = client_for(bia)
    for _ in range(10):
        response = client.post(REDEEM, {"invite_code": str(uuid.uuid4())}, format="json")
        assert response.status_code == 404

    response = client.post(REDEEM, {"invite_code": code}, format="json")

    assert response.status_code == 429
    assert response.json() == {"code": "throttled"}
    assert not is_member(bia, membership.community)


# --- teto de comunidades por conta ---


def test_the_twentieth_community_is_allowed_and_the_twenty_first_is_refused(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    for n in range(5):
        services.create_community(ana, f"Da Ana {n}")
    join_directly(ana, 14)
    dona = make_account("dona")
    twentieth = services.create_community(dona, "A vigésima")
    twenty_first = services.create_community(dona, "A vigésima primeira")
    invite20, code20 = services.create_invite(twentieth, 10, 7)
    invite21, code21 = services.create_invite(twenty_first, 10, 7)
    client = client_for(ana)

    accepted = client.post(REDEEM, {"invite_code": code20}, format="json")
    refused = client.post(REDEEM, {"invite_code": code21}, format="json")

    assert accepted.status_code == 200
    assert (refused.status_code, refused.json()) == (409, {"code": "community_limit_reached"})
    assert Membership.objects.filter(account=ana).count() == 20
    assert is_member(ana, twentieth.community)
    assert not is_member(ana, twenty_first.community)
    invite20.refresh_from_db()
    invite21.refresh_from_db()
    assert (invite20.uses, invite21.uses) == (1, 0)


def test_a_member_at_the_limit_gets_the_community_back_without_spending_a_use(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    for n in range(5):
        services.create_community(ana, f"Da Ana {n}")
    join_directly(ana, 14)
    dona = make_account("dona")
    owner = services.create_community(dona, "A vigésima")
    invite, code = services.create_invite(owner, 1, 7)
    client = client_for(ana)
    assert client.post(REDEEM, {"invite_code": code}, format="json").status_code == 200

    again = client.post(REDEEM, {"invite_code": code}, format="json")

    assert (again.status_code, again.json()["role"]) == (200, "member")
    assert Membership.objects.filter(account=ana).count() == 20
    invite.refresh_from_db()
    assert invite.uses == 1


def test_leaving_a_community_frees_a_slot_to_join_another(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    for n in range(5):
        services.create_community(ana, f"Da Ana {n}")
    joined = join_directly(ana, 15)
    services.leave(ana, joined[0].pk)
    dona = make_account("dona")
    owner = services.create_community(dona, "A nova")
    _, code = services.create_invite(owner, 10, 7)

    response = client_for(ana).post(REDEEM, {"invite_code": code}, format="json")

    assert response.status_code == 200
    assert Membership.objects.filter(account=ana).count() == 20
    assert is_member(ana, owner.community)


# --- disputas ---

REFUSALS = (
    services.CommunityFull,
    services.InviteExhausted,
    services.InviteLimitReached,
    services.CommunityLimitReached,
)


def run_together(*calls: Callable[[], object]) -> list[str]:
    return concurrency.run_together(*calls, refusals=REFUSALS)


def redeeming(account: Account, code: str) -> Callable[[], object]:
    return lambda: services.redeem_invite(account, code)


def creating_community(account: Account) -> Callable[[], object]:
    return lambda: services.create_community(account, "Criada agora")


def creating(membership: Membership) -> Callable[[], object]:
    return lambda: services.create_invite(membership, 10, 7)


@pytest.mark.django_db(transaction=True)
def test_two_invites_competing_for_the_last_seat_let_only_one_in(
    make_account: MakeAccount,
) -> None:
    for n in range(10):
        membership = owned(make_account(f"dona-{n}"))
        add_members(membership.community, make_account, 48)
        first = services.create_invite(membership, 10, 7)[1]
        second = services.create_invite(membership, 10, 7)[1]

        outcomes = run_together(
            redeeming(make_account(f"um-{n}"), first),
            redeeming(make_account(f"dois-{n}"), second),
        )

        assert outcomes == ["CommunityFull", "ok"]
        assert Membership.objects.filter(community=membership.community).count() == 50


@pytest.mark.django_db(transaction=True)
def test_a_single_use_invite_lets_only_one_of_two_accounts_in(make_account: MakeAccount) -> None:
    for n in range(10):
        membership = owned(make_account(f"dona-{n}"))
        code = services.create_invite(membership, 1, 7)[1]

        outcomes = run_together(
            redeeming(make_account(f"um-{n}"), code),
            redeeming(make_account(f"dois-{n}"), code),
        )

        assert outcomes == ["InviteExhausted", "ok"]
        assert Membership.objects.filter(community=membership.community).count() == 2


@pytest.mark.django_db(transaction=True)
def test_the_same_account_redeeming_twice_at_once_joins_once(make_account: MakeAccount) -> None:
    for n in range(10):
        membership = owned(make_account(f"dona-{n}"))
        invite, code = services.create_invite(membership, 10, 7)
        bia = make_account(f"bia-{n}")

        outcomes = run_together(redeeming(bia, code), redeeming(bia, code))

        assert outcomes == ["ok", "ok"]
        invite.refresh_from_db()
        assert invite.uses == 1


@pytest.mark.django_db(transaction=True)
def test_one_account_with_two_invites_at_once_joins_once(make_account: MakeAccount) -> None:
    """Dois convites da mesma comunidade serializam pela trava da comunidade e ela entra uma vez."""
    for n in range(10):
        membership = owned(make_account(f"dona-{n}"))
        first = services.create_invite(membership, 10, 7)[1]
        second = services.create_invite(membership, 10, 7)[1]
        bia = make_account(f"bia-{n}")

        outcomes = run_together(redeeming(bia, first), redeeming(bia, second))

        assert outcomes == ["ok", "ok"]
        assert sum(i.uses for i in Invite.objects.filter(community=membership.community)) == 1


@pytest.mark.django_db(transaction=True)
def test_two_redeems_at_once_by_one_account_never_pass_the_limit(
    make_account: MakeAccount,
) -> None:
    for n in range(10):
        ana = make_account(f"ana-{n}")
        join_directly(ana, 19)
        first = owned(make_account(f"dona-um-{n}"), "Uma")
        second = owned(make_account(f"dona-dois-{n}"), "Outra")
        first_code = services.create_invite(first, 10, 7)[1]
        second_code = services.create_invite(second, 10, 7)[1]

        outcomes = run_together(redeeming(ana, first_code), redeeming(ana, second_code))

        assert outcomes == ["CommunityLimitReached", "ok"]
        assert Membership.objects.filter(account=ana).count() == 20


@pytest.mark.django_db(transaction=True)
def test_creating_and_redeeming_at_once_by_one_account_never_pass_the_limit(
    make_account: MakeAccount,
) -> None:
    for n in range(10):
        ana = make_account(f"ana-{n}")
        join_directly(ana, 19)
        dona = make_account(f"dona-{n}")
        invite_owner = owned(dona, "Da dona")
        code = services.create_invite(invite_owner, 10, 7)[1]

        outcomes = run_together(
            creating_community(ana),
            redeeming(ana, code),
        )

        assert outcomes == ["CommunityLimitReached", "ok"]
        assert Membership.objects.filter(account=ana).count() == 20


@pytest.mark.django_db(transaction=True)
def test_redeeming_while_a_member_is_removed_does_not_deadlock_on_the_account(
    make_account: MakeAccount,
) -> None:
    dona = make_account("dona")
    owner = owned(dona, "Comunidade")
    _, code = services.create_invite(owner, 10, 7)
    bia = make_account("bia")
    membership = Membership.objects.create(
        community=owner.community, account=bia, role=Role.MEMBER, member_id=uuid.uuid4()
    )

    waited, outcomes = concurrency.behind_the_community_lock(
        owner.community_id,
        lambda: services.redeem_invite(bia, code),
        lambda: services.remove_member(dona, owner.community_id, membership.member_id),
    )

    assert (waited, outcomes) == (True, ["ok"])
    assert is_member(bia, owner.community)


@pytest.mark.django_db(transaction=True)
def test_two_creations_with_nine_active_invites_make_only_one(make_account: MakeAccount) -> None:
    for n in range(10):
        membership = owned(make_account(f"dona-{n}"))
        for _ in range(9):
            services.create_invite(membership, 10, 7)

        outcomes = run_together(creating(membership), creating(membership))

        assert outcomes == ["InviteLimitReached", "ok"]
        assert Invite.objects.filter(community=membership.community).count() == 10


# --- convites mortos (P-23) ---


def plant_invite(
    membership: Membership,
    tag: str,
    *,
    created_at: datetime,
    expires_at: datetime | None = None,
    revoked_at: datetime | None = None,
    uses: int = 0,
    max_uses: int = 10,
    pk: uuid.UUID | None = None,
) -> Invite:
    """Um convite direto no banco, com a data de criação escolhida (não passa pelo serviço)."""
    invite = Invite.objects.create(
        pk=pk or uuid.uuid4(),
        community_id=membership.community_id,
        created_by_id=membership.account_id,
        code_hash=hashlib.sha256(tag.encode()).hexdigest(),
        expires_at=expires_at if expires_at is not None else timezone.now() - timedelta(days=1),
        max_uses=max_uses,
        uses=uses,
        revoked_at=revoked_at,
    )
    Invite.objects.filter(pk=invite.pk).update(created_at=created_at)
    invite.refresh_from_db()
    return invite


def plant_dead_batch(
    membership: Membership, prefix: str, count: int, *, start: datetime
) -> list[Invite]:
    """`count` convites vencidos, criados a partir de `start`, um por segundo."""
    rows = [
        Invite(
            community_id=membership.community_id,
            created_by_id=membership.account_id,
            code_hash=hashlib.sha256(f"{prefix}-{n}".encode()).hexdigest(),
            expires_at=timezone.now() - timedelta(days=1),
            max_uses=10,
        )
        for n in range(count)
    ]
    Invite.objects.bulk_create(rows)
    for n, row in enumerate(rows):
        row.created_at = start + timedelta(seconds=n)
    Invite.objects.bulk_update(rows, ["created_at"])
    return rows


def test_a_new_invite_keeps_at_most_fifty_dead_invites_per_community(
    make_account: MakeAccount,
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    now = timezone.now()
    dead = plant_dead_batch(membership, "morto", 51, start=now - timedelta(hours=1))

    created, _ = services.create_invite(membership, 10, 7)

    remaining = set(
        Invite.objects.filter(community=membership.community).values_list("pk", flat=True)
    )
    assert dead[0].pk not in remaining
    assert {invite.pk for invite in dead[1:]} <= remaining
    assert created.pk in remaining
    assert len(remaining) == 51


@pytest.mark.parametrize("kind", ["revoked", "expired", "exhausted"])
def test_each_kind_of_dead_invite_counts_toward_the_limit(
    make_account: MakeAccount, kind: str
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    now = timezone.now()
    expires_at = now - timedelta(seconds=1)
    revoked_at = None
    uses, max_uses = 0, 10
    if kind == "revoked":
        expires_at = now + timedelta(days=7)
        revoked_at = now
    elif kind == "exhausted":
        expires_at = now + timedelta(days=7)
        uses, max_uses = 1, 1
    target = plant_invite(
        membership,
        f"antigo-{kind}",
        created_at=now - timedelta(hours=2),
        expires_at=expires_at,
        revoked_at=revoked_at,
        uses=uses,
        max_uses=max_uses,
    )
    base = plant_dead_batch(membership, f"recente-{kind}", 50, start=now - timedelta(hours=1))

    services.create_invite(membership, 10, 7)

    assert not Invite.objects.filter(pk=target.pk).exists()
    assert Invite.objects.filter(pk__in=[invite.pk for invite in base]).count() == 50


def test_dead_invites_of_other_communities_are_untouched(make_account: MakeAccount) -> None:
    ana, caio = make_account("ana"), make_account("caio")
    mine = owned(ana)
    theirs = owned(caio, "Do Caio")
    now = timezone.now()
    old = plant_invite(theirs, "do-caio", created_at=now - timedelta(hours=3))
    outside = plant_dead_batch(mine, "da-ana", 50, start=now - timedelta(hours=2))

    services.create_invite(theirs, 10, 7)

    assert Invite.objects.filter(pk=old.pk).exists()
    assert Invite.objects.filter(pk__in=[invite.pk for invite in outside]).count() == 50


def test_usable_invites_never_count_and_are_never_deleted(make_account: MakeAccount) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    now = timezone.now()
    active = [services.create_invite(membership, 10, 7)[0] for _ in range(9)]
    Invite.objects.filter(pk=active[0].pk).update(created_at=now - timedelta(hours=3))
    dead = plant_dead_batch(membership, "morto", 51, start=now - timedelta(hours=1))

    created, _ = services.create_invite(membership, 10, 7)

    active_pks = [invite.pk for invite in [*active, created]]
    assert Invite.objects.filter(pk__in=active_pks).count() == 10
    assert not Invite.objects.filter(pk=dead[0].pk).exists()
    assert Invite.objects.filter(pk__in=[invite.pk for invite in dead[1:]]).count() == 50


def test_creating_and_revoking_in_a_loop_keeps_the_table_bounded(
    make_account: MakeAccount,
) -> None:
    ana = make_account("ana")
    membership = owned(ana)

    for _ in range(55):
        invite, _ = services.create_invite(membership, 10, 7)
        services.revoke_invite(membership, invite.pk)

    # 50 mais recentes mantidos na última criação + o que acabou de ser revogado = 51.
    assert Invite.objects.filter(community=membership.community).count() == 51


def test_a_legacy_backlog_is_pruned_in_batches_to_the_fifty_newest(
    make_account: MakeAccount,
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    now = timezone.now()
    # 170 = 50 mantidos + 120 excedentes, mais que um lote de 100.
    count = 170
    dead = plant_dead_batch(membership, "legado", count, start=now - timedelta(hours=4))
    sizes: list[int] = []

    def spy(
        execute: Callable[..., object],
        sql: str,
        params: Sequence[object] | None,
        many: bool,
        context: object,
    ) -> object:
        sizes.append(len(params) if params is not None else 0)
        return execute(sql, params, many, context)

    with connection.execute_wrapper(spy):
        created, _ = services.create_invite(membership, 10, 7)

    remaining = set(
        Invite.objects.filter(community=membership.community).values_list("pk", flat=True)
    )
    newest = {invite.pk for invite in dead[count - 50 :]}
    oldest = {invite.pk for invite in dead[: count - 50]}
    assert oldest.isdisjoint(remaining)
    assert remaining == newest | {created.pk}
    # Nenhuma consulta leva o excedente inteiro num `IN` só (o teto são os 50 + um lote).
    assert max(sizes) <= rules.DEAD_INVITE_PRUNE_BATCH + 3


def test_the_resting_state_can_reach_sixty_dead_invites(make_account: MakeAccount) -> None:
    """Contrato em repouso: 50 mortos da poda + até 10 ativos que morrem sem passar por ela."""
    ana = make_account("ana")
    membership = owned(ana)
    now = timezone.now()
    plant_dead_batch(membership, "morto", rules.MAX_DEAD_INVITES, start=now - timedelta(hours=1))
    active = [services.create_invite(membership, 10, 7)[0] for _ in range(10)]
    for invite in active:
        services.revoke_invite(membership, invite.pk)

    assert Invite.objects.filter(community=membership.community).count() == 60


def test_pruning_the_invite_of_origin_nulls_it_on_members_and_former_members(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    invite, code = services.create_invite(membership, 10, 7)
    bia, caio = make_account("bia"), make_account("caio")
    assert client_for(bia).post(REDEEM, {"invite_code": code}, format="json").status_code == 200
    assert client_for(caio).post(REDEEM, {"invite_code": code}, format="json").status_code == 200
    services.leave(bia, membership.community_id)
    assert Membership.objects.get(account=caio).invite_id == invite.pk
    assert FormerMember.objects.get(account=bia).invite_id == invite.pk
    services.revoke_invite(membership, invite.pk)
    now = timezone.now()
    Invite.objects.filter(pk=invite.pk).update(created_at=now - timedelta(hours=2))
    plant_dead_batch(membership, "morto", 50, start=now - timedelta(hours=1))

    services.create_invite(membership, 10, 7)

    assert not Invite.objects.filter(pk=invite.pk).exists()
    assert Membership.objects.get(account=caio).invite_id is None
    assert FormerMember.objects.get(account=bia).invite_id is None
    listed = (
        client_for(ana).get(f"/api/communities/{membership.community_id}/former-members/").json()
    )
    assert listed[0]["invite_id"] is None


def test_a_pruned_dead_code_is_not_found_instead_of_naming_its_death(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    invite, code = services.create_invite(membership, 10, 7)
    caio = make_account("caio")
    assert client_for(caio).post(REDEEM, {"invite_code": code}, format="json").status_code == 200
    services.revoke_invite(membership, invite.pk)
    client = client_for(make_account("bia"))
    before = client.post(REDEEM, {"invite_code": code}, format="json")
    assert (before.status_code, before.json()) == (409, {"code": "invite_revoked"})
    now = timezone.now()
    Invite.objects.filter(pk=invite.pk).update(created_at=now - timedelta(hours=2))
    plant_dead_batch(membership, "morto", 50, start=now - timedelta(hours=1))

    services.create_invite(membership, 10, 7)

    after = client.post(REDEEM, {"invite_code": code}, format="json")
    assert (after.status_code, after.json()) == (404, {"code": "not_found"})
    member_again = client_for(caio).post(REDEEM, {"invite_code": code}, format="json")
    assert (member_again.status_code, member_again.json()) == (404, {"code": "not_found"})


def test_dead_invites_created_at_the_same_instant_are_cut_by_id(
    make_account: MakeAccount,
) -> None:
    ana = make_account("ana")
    membership = owned(ana)
    now = timezone.now()
    pks = [uuid.UUID(int=n) for n in range(1, 52)]
    for n, pk in enumerate(pks, start=1):
        plant_invite(membership, f"empatado-{n}", created_at=now, pk=pk)

    created, _ = services.create_invite(membership, 10, 7)

    remaining = set(
        Invite.objects.filter(community=membership.community).values_list("pk", flat=True)
    )
    assert pks[0] not in remaining
    assert set(pks[1:]) <= remaining
    assert created.pk in remaining
    assert len(remaining) == 51


# --- o que o banco garante ---


@pytest.mark.parametrize(
    "change",
    [{"uses": 2}, {"max_uses": 0, "uses": 0}],
    ids=["mais usos que o máximo", "máximo zero"],
)
def test_the_database_refuses_impossible_counters(
    make_account: MakeAccount, change: dict[str, int]
) -> None:
    invite = services.create_invite(owned(make_account("ana")), 1, 7)[0]

    with pytest.raises(IntegrityError), transaction.atomic():
        Invite.objects.filter(pk=invite.pk).update(**change)


def test_the_database_refuses_a_repeated_code_hash(make_account: MakeAccount) -> None:
    membership = owned(make_account("ana"))
    invite = services.create_invite(membership, 10, 7)[0]

    with pytest.raises(IntegrityError), transaction.atomic():
        Invite.objects.create(
            community=membership.community,
            created_by_id=membership.account_id,
            code_hash=invite.code_hash,
            expires_at=invite.expires_at,
            max_uses=1,
        )

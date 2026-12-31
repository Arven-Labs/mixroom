import importlib
import threading
import uuid
from collections.abc import Callable, Sequence
from datetime import timedelta

import pytest
from django.db import IntegrityError, connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import services as communities
from apps.communities.models import Community, Membership, Role
from apps.lobbies import rules, selectors, services
from apps.lobbies.models import Lobby, LobbySeat
from apps.lobbies.serializers import LobbySerializer
from tests import concurrency
from tests.concurrency import behind_the_community_lock

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]


def lobbies_url(community_id: object) -> str:
    return f"/api/communities/{community_id}/lobbies/"


def action_url(lobby_id: object, action: str) -> str:
    return f"/api/lobbies/{lobby_id}/{action}/"


def community_of(owner: Account, *members: Account, name: str = "Mix de Quinta") -> Community:
    community = communities.create_community(owner, name).community
    for member in members:
        Membership.objects.create(
            community=community, account=member, role=Role.MEMBER, member_id=uuid.uuid4()
        )
    return community


def handle(community: Community, account: Account) -> uuid.UUID:
    """O `member_id` público desta conta nesta comunidade (ADR 0009)."""
    return Membership.objects.get(community=community, account=account).member_id


def seated(lobby_id: uuid.UUID) -> list[tuple[uuid.UUID, bool]]:
    seats = LobbySeat.objects.filter(lobby_id=lobby_id).order_by("joined_at", "pk")
    return [(s.membership.member_id, s.ready) for s in seats]


class Table:
    """Uma comunidade da Ana (dona) com Bia e Caio, e um lobby aberto pela Bia."""

    def __init__(self, make_account: MakeAccount) -> None:
        self.ana, self.bia, self.caio = (make_account(n) for n in ("ana", "bia", "caio"))
        self.community = community_of(self.ana, self.bia, self.caio)
        self.lobby = services.create_lobby(self.bia, self.community.pk)


@pytest.fixture
def table(make_account: MakeAccount) -> Table:
    return Table(make_account)


def depart_and_return(table: Table, how: str) -> uuid.UUID:
    """A Bia deixa a comunidade (`how`) e volta por convite; devolve o `member_id` dela."""
    bia = handle(table.community, table.bia)
    owner = Membership.objects.get(community=table.community, role=Role.OWNER)
    _, code = communities.create_invite(owner, 10, 7)
    if how == "left":
        communities.leave(table.bia, table.community.pk)
    elif how == "removed":
        communities.remove_member(table.ana, table.community.pk, bia)
    else:
        communities.ban(table.ana, table.community.pk, bia)
        communities.unban(table.ana, table.community.pk, bia)
    communities.redeem_invite(table.bia, code)
    return bia


def fill(table: Table, make_account: MakeAccount, total: int) -> None:
    """Senta mais gente até o lobby ter `total` pessoas."""
    for n in range(total - LobbySeat.objects.filter(lobby=table.lobby).count()):
        account = make_account(f"extra-{table.lobby.pk}-{n}")
        Membership.objects.create(
            community=table.community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
        )
        services.join(account, table.lobby.pk)


# --- abrir e ver ---


def test_a_member_opens_a_lobby_and_takes_the_first_seat(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    community = community_of(ana, bia)

    response = client_for(bia).post(lobbies_url(community.pk))

    assert response.status_code == 201
    assert response.headers["Cache-Control"] == "no-store"
    body = response.json()
    assert set(body) == {
        "id",
        "community_id",
        "created_by",
        "created_by_active",
        "created_at",
        "seats",
    }
    assert (body["community_id"], body["created_by"]) == (
        str(community.pk),
        str(handle(community, bia)),
    )
    assert body["created_by_active"] is True
    assert [set(s) for s in body["seats"]] == [{"member_id", "ready", "team", "joined_at"}]
    assert [(s["member_id"], s["ready"]) for s in body["seats"]] == [
        (str(handle(community, bia)), False)
    ]
    assert str(Lobby.objects.get().pk) == body["id"]


def test_the_list_shows_only_the_lobby_of_this_community(
    table: Table, client_for: ClientFor
) -> None:
    other = community_of(table.ana, name="Outra")
    client = client_for(table.ana)
    empty = client.get(lobbies_url(other.pk))
    services.create_lobby(table.ana, other.pk)

    response = client.get(lobbies_url(table.community.pk))

    assert (empty.status_code, empty.json()) == (200, [])
    assert response.status_code == 200
    assert [i["id"] for i in response.json()] == [str(table.lobby.pk)]
    # As vagas também são só as deste lobby.
    assert [[s["member_id"] for s in i["seats"]] for i in response.json()] == [
        [str(handle(table.community, table.bia))]
    ]


def test_the_list_serializes_seats_like_a_write_response(
    table: Table, client_for: ClientFor
) -> None:
    client = client_for(table.bia)
    listed = client.get(lobbies_url(table.community.pk)).json()[0]
    written = client.put(action_url(table.lobby.pk, "ready"), {"ready": False}, format="json")

    assert written.status_code == 200
    assert listed["seats"] == written.json()["seats"]
    assert set(listed["seats"][0]) == {"member_id", "ready", "team", "joined_at"}


def test_the_list_orders_seats_by_arrival_not_by_row(table: Table, client_for: ClientFor) -> None:
    services.join(table.caio, table.lobby.pk)
    bia = LobbySeat.objects.get(membership__account=table.bia)
    LobbySeat.objects.filter(membership__account=table.caio).update(
        joined_at=bia.joined_at - timedelta(hours=1)
    )

    listed = client_for(table.ana).get(lobbies_url(table.community.pk)).json()

    assert [seat["member_id"] for seat in listed[0]["seats"]] == [
        str(handle(table.community, table.caio)),
        str(handle(table.community, table.bia)),
    ]


def test_the_list_breaks_a_joined_at_tie_by_insertion_order(
    table: Table, client_for: ClientFor
) -> None:
    services.join(table.caio, table.lobby.pk)
    caio = LobbySeat.objects.get(membership__account=table.caio)
    # Só a vaga da Bia (pk menor) é reescrita: no heap ela passa para o fim, então sem o
    # desempate por pk a ordenação só por joined_at tende a devolver Caio antes de Bia.
    LobbySeat.objects.filter(membership__account=table.bia).update(joined_at=caio.joined_at)

    listed = client_for(table.ana).get(lobbies_url(table.community.pk)).json()

    assert [seat["member_id"] for seat in listed[0]["seats"]] == [
        str(handle(table.community, table.bia)),
        str(handle(table.community, table.caio)),
    ]


def test_the_list_shows_a_lobby_with_no_seats_as_an_empty_list(
    table: Table, client_for: ClientFor
) -> None:
    LobbySeat.objects.filter(lobby=table.lobby).delete()

    listed = client_for(table.ana).get(lobbies_url(table.community.pk)).json()

    assert [lobby["id"] for lobby in listed] == [str(table.lobby.pk)]
    assert listed[0]["seats"] == []


@pytest.mark.django_db(transaction=True)
def test_the_lobby_list_keeps_its_seats_when_the_lobby_is_closed_during_the_read(
    table: Table, client_for: ClientFor
) -> None:
    bia = str(handle(table.community, table.bia))
    errors: list[Exception] = []
    closed = False
    threads: list[threading.Thread] = []

    def closing() -> None:
        try:
            services.close(table.ana, table.lobby.pk)
        except Exception as error:
            errors.append(error)
        finally:
            connection.close()

    def close_after_the_lobby_query(
        execute: Callable[..., object],
        sql: str,
        params: Sequence[object] | None,
        many: bool,
        context: object,
    ) -> object:
        nonlocal closed
        result = execute(sql, params, many, context)
        if not closed and sql.startswith("SELECT") and 'FROM "lobbies_lobby"' in sql:
            closed = True
            thread = threading.Thread(target=closing)
            threads.append(thread)
            thread.start()
            thread.join(timeout=10)
            assert not thread.is_alive()
        return result

    try:
        with connection.execute_wrapper(close_after_the_lobby_query):
            response = client_for(table.caio).get(lobbies_url(table.community.pk))
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert errors == []
    assert response.status_code == 200
    [listed] = response.json()
    assert [seat["member_id"] for seat in listed["seats"]] == [bia]
    assert not Lobby.objects.filter(pk=table.lobby.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_the_lobby_list_keeps_created_by_active_when_the_creator_leaves_during_the_read(
    table: Table, client_for: ClientFor
) -> None:
    services.join(table.caio, table.lobby.pk)
    bia = str(handle(table.community, table.bia))
    caio = str(handle(table.community, table.caio))
    errors: list[Exception] = []
    left = False
    threads: list[threading.Thread] = []

    def leaving() -> None:
        try:
            communities.leave(table.bia, table.community.pk)
        except Exception as error:
            errors.append(error)
        finally:
            connection.close()

    def leave_after_the_lobby_query(
        execute: Callable[..., object],
        sql: str,
        params: Sequence[object] | None,
        many: bool,
        context: object,
    ) -> object:
        nonlocal left
        result = execute(sql, params, many, context)
        if not left and sql.startswith("SELECT") and 'FROM "lobbies_lobby"' in sql:
            left = True
            thread = threading.Thread(target=leaving)
            threads.append(thread)
            thread.start()
            thread.join(timeout=10)
            assert not thread.is_alive()
        return result

    try:
        with connection.execute_wrapper(leave_after_the_lobby_query):
            response = client_for(table.ana).get(lobbies_url(table.community.pk))
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert errors == []
    assert left is True
    assert not Membership.objects.filter(community=table.community, account=table.bia).exists()
    assert response.status_code == 200
    [listed] = response.json()
    assert [seat["member_id"] for seat in listed["seats"]] == [bia, caio]
    assert listed["created_by"] == bia
    assert listed["created_by_active"] is True


def test_a_community_has_one_lobby_at_a_time(table: Table, client_for: ClientFor) -> None:
    response = client_for(table.caio).post(lobbies_url(table.community.pk))

    assert response.status_code == 409
    assert response.json() == {"code": "lobby_already_open"}
    assert Lobby.objects.count() == 1
    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]


# --- entrar, sair, pronto ---


def test_joining_takes_a_seat_in_order_of_arrival(table: Table, client_for: ClientFor) -> None:
    response = client_for(table.caio).post(action_url(table.lobby.pk, "join"))

    assert response.status_code == 200
    assert response.json()["id"] == str(table.lobby.pk)
    assert [s["member_id"] for s in response.json()["seats"]] == [
        str(handle(table.community, table.bia)),
        str(handle(table.community, table.caio)),
    ]


def test_joining_again_changes_nothing(table: Table, client_for: ClientFor) -> None:
    services.join(table.caio, table.lobby.pk)
    services.set_ready(table.caio, table.lobby.pk, True)

    response = client_for(table.caio).post(action_url(table.lobby.pk, "join"))

    assert response.status_code == 200
    assert seated(table.lobby.pk) == [
        (handle(table.community, table.bia), False),
        (handle(table.community, table.caio), True),
    ]


def test_leaving_frees_the_seat_and_can_be_repeated(table: Table, client_for: ClientFor) -> None:
    services.join(table.caio, table.lobby.pk)
    client = client_for(table.caio)

    statuses = [client.post(action_url(table.lobby.pk, "leave")).status_code for _ in range(2)]

    assert statuses == [204, 204]
    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]


def test_the_lobby_goes_on_without_who_opened_it(table: Table, client_for: ClientFor) -> None:
    services.join(table.caio, table.lobby.pk)

    services.leave(table.bia, table.lobby.pk)

    assert Lobby.objects.filter(pk=table.lobby.pk).exists()
    assert seated(table.lobby.pk) == [(handle(table.community, table.caio), False)]
    listed = client_for(table.caio).get(lobbies_url(table.community.pk)).json()
    assert [lobby["created_by"] for lobby in listed] == [str(handle(table.community, table.bia))]


@pytest.mark.parametrize("how", ["left", "removed", "banned"])
def test_who_opened_and_came_back_no_longer_manages_the_lobby(
    table: Table, client_for: ClientFor, how: str
) -> None:
    services.join(table.caio, table.lobby.pk)
    original = depart_and_return(table, how)

    assert handle(table.community, table.bia) == original
    listed = client_for(table.ana).get(lobbies_url(table.community.pk)).json()
    assert [(item["created_by"], item["created_by_active"]) for item in listed] == [
        (str(original), False)
    ]
    bia = client_for(table.bia)
    shuffled = bia.post(f"/api/lobbies/{table.lobby.pk}/teams/shuffle/")
    closed = bia.post(action_url(table.lobby.pk, "close"))

    assert [(shuffled.status_code, shuffled.json()), (closed.status_code, closed.json())] == [
        (403, {"code": "permission_denied"}),
        (403, {"code": "permission_denied"}),
    ]
    assert Lobby.objects.filter(pk=table.lobby.pk).exists()
    assert client_for(table.ana).post(action_url(table.lobby.pk, "close")).status_code == 204


def test_who_came_back_can_open_a_new_lobby(table: Table, client_for: ClientFor) -> None:
    services.join(table.caio, table.lobby.pk)
    services.close(table.ana, table.lobby.pk)
    depart_and_return(table, "removed")

    response = client_for(table.bia).post(lobbies_url(table.community.pk))

    assert response.status_code == 201
    body = response.json()
    assert body["created_by"] == str(handle(table.community, table.bia))
    assert body["created_by_active"] is True


def test_an_old_membership_in_another_community_does_not_keep_the_command(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    services.join(table.caio, table.lobby.pk)
    outro = make_account("outro")
    other = community_of(outro, table.bia, name="Outra")
    Membership.objects.filter(community=other, account=table.bia).update(
        joined_at=table.lobby.created_at - timedelta(minutes=5)
    )
    depart_and_return(table, "removed")

    listed = client_for(table.ana).get(lobbies_url(table.community.pk)).json()

    assert [item["created_by_active"] for item in listed] == [False]


def test_the_opener_is_active_when_the_membership_started_in_the_same_instant(
    table: Table, client_for: ClientFor
) -> None:
    Membership.objects.filter(community=table.community, account=table.bia).update(
        joined_at=table.lobby.created_at
    )

    listed = client_for(table.ana).get(lobbies_url(table.community.pk)).json()

    assert [item["created_by_active"] for item in listed] == [True]


def test_the_last_one_out_deletes_the_lobby_and_another_can_open(
    table: Table, client_for: ClientFor
) -> None:
    # Há gente em outro lobby: só o desta mesa pode sumir.
    other = community_of(table.ana, name="Outra")
    elsewhere = services.create_lobby(table.ana, other.pk)
    client = client_for(table.bia)
    assert client.post(action_url(table.lobby.pk, "leave")).status_code == 204
    assert [lobby.pk for lobby in Lobby.objects.all()] == [elsewhere.pk]

    again = client.post(action_url(table.lobby.pk, "leave"))
    reopened = client.post(lobbies_url(table.community.pk))

    assert (again.status_code, again.json()) == (404, {"code": "not_found"})
    assert reopened.status_code == 201
    assert reopened.json()["id"] != str(table.lobby.pk)


def test_the_tenth_gets_a_seat_and_the_eleventh_does_not(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    fill(table, make_account, 9)
    ninth_member = make_account("dani")
    eleventh = make_account("eva")
    for account in (ninth_member, eleventh):
        Membership.objects.create(
            community=table.community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
        )

    tenth = client_for(ninth_member).post(action_url(table.lobby.pk, "join"))
    refused = client_for(eleventh).post(action_url(table.lobby.pk, "join"))

    assert tenth.status_code == 200
    assert (refused.status_code, refused.json()) == (409, {"code": "lobby_full"})
    assert len(seated(table.lobby.pk)) == 10
    # Quem já está dentro não é barrado pela lotação.
    assert client_for(table.bia).post(action_url(table.lobby.pk, "join")).status_code == 200


def test_ready_can_be_set_and_undone_without_touching_the_others(
    table: Table, client_for: ClientFor
) -> None:
    services.join(table.caio, table.lobby.pk)
    client = client_for(table.caio)
    url = action_url(table.lobby.pk, "ready")

    on = client.put(url, {"ready": True}, format="json")
    after_on = seated(table.lobby.pk)
    off = client.put(url, {"ready": False}, format="json")

    assert (on.status_code, off.status_code) == (200, 200)
    assert [s["ready"] for s in on.json()["seats"]] == [False, True]
    assert after_on == [
        (handle(table.community, table.bia), False),
        (handle(table.community, table.caio), True),
    ]
    assert seated(table.lobby.pk) == [
        (handle(table.community, table.bia), False),
        (handle(table.community, table.caio), False),
    ]


def test_the_seats_come_in_order_of_arrival(table: Table) -> None:
    services.join(table.caio, table.lobby.pk)

    # A chegada passa a divergir da ordem em que as linhas foram gravadas.
    bia = LobbySeat.objects.get(membership__account=table.bia)
    LobbySeat.objects.filter(membership__account=table.caio).update(
        joined_at=bia.joined_at - timedelta(hours=1)
    )

    seats = selectors.seats_of(table.lobby)
    assert [s.membership.member_id for s in seats] == [
        handle(table.community, table.caio),
        handle(table.community, table.bia),
    ]


@pytest.mark.django_db(transaction=True)
def test_ready_opens_its_own_transaction(make_account: MakeAccount) -> None:
    table = Table(make_account)

    services.set_ready(table.bia, table.lobby.pk, True)

    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), True)]


def test_ready_without_a_seat_is_refused(table: Table, client_for: ClientFor) -> None:
    response = client_for(table.caio).put(
        action_url(table.lobby.pk, "ready"), {"ready": True}, format="json"
    )

    assert (response.status_code, response.json()) == (409, {"code": "not_in_lobby"})
    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]


@pytest.mark.parametrize(
    "body",
    [{}, {"ready": "talvez"}, {"ready": None}, []],
    ids=["ausente", "texto", "nulo", "corpo é lista"],
)
def test_ready_needs_a_yes_or_no(table: Table, client_for: ClientFor, body: object) -> None:
    response = client_for(table.bia).put(action_url(table.lobby.pk, "ready"), body, format="json")

    assert (response.status_code, response.json()) == (400, {"code": "invalid_request"})
    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]


# --- encerrar ---


@pytest.mark.parametrize(
    ("who", "left"),
    [("bia", False), ("bia", True), ("ana", False)],
    ids=["quem abriu", "quem abriu e já saiu", "dona da comunidade"],
)
def test_who_opened_or_owns_can_close(
    table: Table, client_for: ClientFor, who: str, left: bool
) -> None:
    services.join(table.caio, table.lobby.pk)
    if left:
        services.leave(table.bia, table.lobby.pk)
    client = client_for(getattr(table, who))

    response = client.post(action_url(table.lobby.pk, "close"))

    assert response.status_code == 204
    assert not Lobby.objects.exists()
    assert not LobbySeat.objects.exists()
    assert client.post(action_url(table.lobby.pk, "close")).status_code == 404


def test_another_member_cannot_close(table: Table, client_for: ClientFor) -> None:
    services.join(table.caio, table.lobby.pk)
    # Ser dono de outra comunidade não vale aqui.
    community_of(table.caio, name="Do Caio")

    response = client_for(table.caio).post(action_url(table.lobby.pk, "close"))

    assert (response.status_code, response.json()) == (403, {"code": "permission_denied"})
    assert Lobby.objects.filter(pk=table.lobby.pk).exists()
    assert len(seated(table.lobby.pk)) == 2


# --- quem pode ---


def ask_everything(client: APIClient, community_id: object, lobby_id: object) -> dict[str, object]:
    return {
        "listar": client.get(lobbies_url(community_id)),
        "abrir": client.post(lobbies_url(community_id)),
        "entrar": client.post(action_url(lobby_id, "join")),
        "sair": client.post(action_url(lobby_id, "leave")),
        "pronto": client.put(action_url(lobby_id, "ready"), {"ready": True}, format="json"),
        "encerrar": client.post(action_url(lobby_id, "close")),
    }


def answers_of(responses: dict[str, object]) -> dict[str, object]:
    return {k: (r.status_code, r.json()) for k, r in responses.items()}  # type: ignore[attr-defined]


@pytest.mark.parametrize("who", ["stranger", "owner of another"])
def test_who_is_not_a_member_finds_nothing(
    table: Table, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    outro = make_account("outro")
    if who == "owner of another":
        other = community_of(outro, name="Do outro")
        services.create_lobby(outro, other.pk)

    responses = ask_everything(client_for(outro), table.community.pk, table.lobby.pk)

    assert answers_of(responses) == {k: (404, {"code": "not_found"}) for k in responses}
    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]
    assert Lobby.objects.filter(community=table.community).count() == 1


def test_a_lobby_that_does_not_exist_is_not_found(table: Table, client_for: ClientFor) -> None:
    client = client_for(table.ana)
    missing = uuid.uuid4()

    responses = [
        client.post(action_url(missing, "join")),
        client.post(action_url(missing, "leave")),
        client.put(action_url(missing, "ready"), {"ready": True}, format="json"),
        client.post(action_url(missing, "close")),
    ]

    assert [(r.status_code, r.json()) for r in responses] == [(404, {"code": "not_found"})] * 4


def test_anonymous_and_missing_csrf_are_refused(table: Table) -> None:
    anonymous = APIClient()
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(table.ana)

    for client, code in ((anonymous, "not_authenticated"), (no_token, "permission_denied")):
        responses = ask_everything(client, table.community.pk, table.lobby.pk)
        if client is no_token:
            responses.pop("listar")

        assert answers_of(responses) == {k: (403, {"code": code}) for k in responses}

    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]


@pytest.mark.parametrize("action", ["join", "leave", "ready", "close"])
def test_each_action_rereads_the_membership(table: Table, action: str) -> None:
    """Sem pertencimento, nenhuma ação alcança o lobby."""
    services.join(table.caio, table.lobby.pk)
    Membership.objects.filter(community=table.community, account=table.bia).delete()
    calls: dict[str, Callable[[], object]] = {
        "join": lambda: services.join(table.bia, table.lobby.pk),
        "leave": lambda: services.leave(table.bia, table.lobby.pk),
        "ready": lambda: services.set_ready(table.bia, table.lobby.pk, True),
        "close": lambda: services.close(table.bia, table.lobby.pk),
    }

    with pytest.raises(services.LobbyNotFound):
        calls[action]()

    assert seated(table.lobby.pk) == [(handle(table.community, table.caio), False)]


def test_opening_needs_a_membership(table: Table) -> None:
    Lobby.objects.all().delete()
    Membership.objects.filter(community=table.community, account=table.bia).delete()

    with pytest.raises(services.LobbyNotFound):
        services.create_lobby(table.bia, table.community.pk)
    with pytest.raises(services.LobbyNotFound):
        services.create_lobby(table.ana, uuid.uuid4())

    assert not Lobby.objects.exists()


# --- o que muda enquanto se espera a trava ---


def removing(account: Account, community: Community) -> Callable[[], object]:
    return lambda: Membership.objects.filter(community=community, account=account).delete()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("action", ["create", "join", "leave", "ready", "close"])
def test_someone_removed_while_waiting_does_nothing(make_account: MakeAccount, action: str) -> None:
    table = Table(make_account)
    lobby_id = table.lobby.pk
    who = table.ana if action == "join" else table.bia
    if action == "create":
        Lobby.objects.all().delete()
    calls: dict[str, Callable[[], object]] = {
        "create": lambda: services.create_lobby(who, table.community.pk),
        "join": lambda: services.join(who, lobby_id),
        "leave": lambda: services.leave(who, lobby_id),
        "ready": lambda: services.set_ready(who, lobby_id, True),
        "close": lambda: services.close(who, lobby_id),
    }

    waited, outcomes = behind_the_community_lock(
        table.community.pk, calls[action], removing(who, table.community)
    )

    assert (waited, outcomes) == (True, ["LobbyNotFound"])


@pytest.mark.django_db(transaction=True)
def test_a_lobby_closed_while_waiting_is_not_found(make_account: MakeAccount) -> None:
    table = Table(make_account)

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.join(table.caio, table.lobby.pk),
        lambda: Lobby.objects.filter(pk=table.lobby.pk).delete(),
    )

    assert (waited, outcomes) == (True, ["LobbyNotFound"])
    assert not LobbySeat.objects.exists()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("action", ["create", "join", "leave", "ready", "close"])
def test_a_stranger_does_not_wait_for_the_community_lock(
    make_account: MakeAccount, action: str
) -> None:
    table = Table(make_account)
    outsider = make_account("fora")
    # Membro de outra comunidade não pode passar pela pré-checagem por engano.
    community_of(outsider, name="De fora")
    calls: dict[str, Callable[[], object]] = {
        "create": lambda: services.create_lobby(outsider, table.community.pk),
        "join": lambda: services.join(outsider, table.lobby.pk),
        "leave": lambda: services.leave(outsider, table.lobby.pk),
        "ready": lambda: services.set_ready(outsider, table.lobby.pk, True),
        "close": lambda: services.close(outsider, table.lobby.pk),
    }

    waited, outcomes = behind_the_community_lock(table.community.pk, calls[action], lambda: None)

    assert (waited, outcomes) == (False, ["LobbyNotFound"])


# --- limites de taxa ---


def test_the_sixth_opening_in_a_minute_is_throttled(table: Table, client_for: ClientFor) -> None:
    client = client_for(table.caio)
    url = lobbies_url(table.community.pk)
    for _ in range(5):
        assert client.post(url).status_code == 409

    response = client.post(url)

    assert (response.status_code, response.json()) == (429, {"code": "throttled"})
    assert client.get(url).status_code == 200
    # Abrir e agir são contados à parte.
    assert client.post(action_url(table.lobby.pk, "join")).status_code == 200


def test_actions_share_sixty_a_minute(table: Table, client_for: ClientFor) -> None:
    client = client_for(table.caio)
    ready = action_url(table.lobby.pk, "ready")
    for _ in range(30):
        assert client.put(ready, {"ready": True}, format="json").status_code == 409
        assert client.post(action_url(table.lobby.pk, "leave")).status_code == 204

    refused = [
        client.put(ready, {"ready": True}, format="json"),
        client.post(action_url(table.lobby.pk, "join")),
        client.post(action_url(table.lobby.pk, "leave")),
        client.post(action_url(table.lobby.pk, "close")),
    ]

    assert [(r.status_code, r.json()) for r in refused] == [(429, {"code": "throttled"})] * 4
    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]


# --- disputas ---

REFUSALS = (services.LobbyAlreadyOpen, services.LobbyFull, services.LobbyNotFound)


def run_together(*calls: Callable[[], object]) -> list[str]:
    return concurrency.run_together(*calls, refusals=REFUSALS)


def opening(account: Account, community: Community) -> Callable[[], object]:
    return lambda: services.create_lobby(account, community.pk)


def joining(account: Account, lobby: Lobby) -> Callable[[], object]:
    return lambda: services.join(account, lobby.pk)


def leaving(account: Account, lobby: Lobby) -> Callable[[], object]:
    return lambda: services.leave(account, lobby.pk)


def closing(account: Account, lobby: Lobby) -> Callable[[], object]:
    return lambda: services.close(account, lobby.pk)


def trio(make_account: MakeAccount, n: int) -> tuple[Account, Account, Account, Community]:
    dona, um, dois = (make_account(f"{name}-{n}") for name in ("dona", "um", "dois"))
    return dona, um, dois, community_of(dona, um, dois)


@pytest.mark.django_db(transaction=True)
def test_two_members_opening_at_once_make_one_lobby(make_account: MakeAccount) -> None:
    for n in range(10):
        _, um, dois, community = trio(make_account, n)

        outcomes = run_together(opening(um, community), opening(dois, community))

        assert outcomes == ["LobbyAlreadyOpen", "ok"]
        assert Lobby.objects.filter(community=community).count() == 1
        assert LobbySeat.objects.filter(lobby__community=community).count() == 1


@pytest.mark.django_db(transaction=True)
def test_two_competing_for_the_last_seat_let_only_one_in(make_account: MakeAccount) -> None:
    for n in range(10):
        dona, um, dois, community = trio(make_account, n)
        lobby = services.create_lobby(dona, community.pk)
        for k in range(8):
            account = make_account(f"extra-{n}-{k}")
            Membership.objects.create(
                community=community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
            )
            services.join(account, lobby.pk)

        outcomes = run_together(joining(um, lobby), joining(dois, lobby))

        assert outcomes == ["LobbyFull", "ok"]
        assert LobbySeat.objects.filter(lobby=lobby).count() == 10


@pytest.mark.django_db(transaction=True)
def test_the_same_account_joining_twice_at_once_takes_one_seat(
    make_account: MakeAccount,
) -> None:
    for n in range(10):
        dona, um, _, community = trio(make_account, n)
        lobby = services.create_lobby(dona, community.pk)

        outcomes = run_together(joining(um, lobby), joining(um, lobby))

        assert outcomes == ["ok", "ok"]
        assert LobbySeat.objects.filter(lobby=lobby).count() == 2


@pytest.mark.django_db(transaction=True)
def test_joining_while_the_last_one_leaves_never_breaks(make_account: MakeAccount) -> None:
    for n in range(20):
        dona, um, _, community = trio(make_account, n)
        lobby = services.create_lobby(dona, community.pk)

        outcomes = run_together(leaving(dona, lobby), joining(um, lobby))

        # Ou entrou antes, e o lobby segue com essa pessoa, ou chegou tarde e ele já não existe.
        assert outcomes in (["ok", "ok"], ["LobbyNotFound", "ok"])
        alive = Lobby.objects.filter(pk=lobby.pk).exists()
        assert alive == (outcomes == ["ok", "ok"])
        assert LobbySeat.objects.filter(lobby_id=lobby.pk).count() == int(alive)


@pytest.mark.django_db(transaction=True)
def test_joining_while_it_closes_never_breaks(make_account: MakeAccount) -> None:
    for n in range(20):
        dona, um, _, community = trio(make_account, n)
        lobby = services.create_lobby(dona, community.pk)

        outcomes = run_together(closing(dona, lobby), joining(um, lobby))

        assert outcomes in (["ok", "ok"], ["LobbyNotFound", "ok"])
        assert not Lobby.objects.filter(pk=lobby.pk).exists()
        assert not LobbySeat.objects.filter(lobby_id=lobby.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_the_last_two_leaving_at_once_delete_the_lobby(make_account: MakeAccount) -> None:
    for n in range(10):
        dona, um, _, community = trio(make_account, n)
        lobby = services.create_lobby(dona, community.pk)
        services.join(um, lobby.pk)

        outcomes = run_together(leaving(dona, lobby), leaving(um, lobby))

        assert outcomes == ["ok", "ok"]
        assert not Lobby.objects.filter(pk=lobby.pk).exists()


# --- a resposta montada na mesma transação da escrita ---


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("action", ["create", "join", "ready", "shuffle", "move", "swap"])
def test_the_lobby_response_keeps_its_seats_when_closed_right_after(
    make_account: MakeAccount,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    table = Table(make_account)
    if action == "create":
        Lobby.objects.all().delete()
    elif action in ("ready", "shuffle", "move"):
        services.join(table.caio, table.lobby.pk)
    elif action == "swap":
        services.join(table.caio, table.lobby.pk)
        services.set_team(table.bia, table.lobby.pk, handle(table.community, table.bia), 1)
        services.set_team(table.bia, table.lobby.pk, handle(table.community, table.caio), 2)
    threads: list[threading.Thread] = []
    outcomes: list[list[str]] = []
    original_get_seats = LobbySerializer.get_seats

    def reading(serializer: LobbySerializer, lobby: Lobby) -> list[object]:
        # O concorrente entra no instante em que a resposta vai ler os assentos.
        thread, outcome = concurrency.start_competing(
            lambda: services.close(table.ana, lobby.pk),
            refusals=(services.LobbyNotFound,),
        )
        threads.append(thread)
        outcomes.append(outcome)
        return original_get_seats(serializer, lobby)

    monkeypatch.setattr(LobbySerializer, "get_seats", reading)
    client = client_for(table.caio if action in ("join", "ready") else table.bia)
    expected_status = 201 if action == "create" else 200
    try:
        if action == "create":
            response = client.post(lobbies_url(table.community.pk))
        elif action == "join":
            response = client.post(action_url(table.lobby.pk, "join"))
        elif action == "ready":
            response = client.put(
                action_url(table.lobby.pk, "ready"), {"ready": True}, format="json"
            )
        elif action == "shuffle":
            response = client.post(f"/api/lobbies/{table.lobby.pk}/teams/shuffle/")
        elif action == "swap":
            response = client.post(
                f"/api/lobbies/{table.lobby.pk}/seats/swap/",
                {
                    "a": str(handle(table.community, table.bia)),
                    "b": str(handle(table.community, table.caio)),
                },
                format="json",
            )
        else:
            target = handle(table.community, table.caio)
            response = client.put(
                f"/api/lobbies/{table.lobby.pk}/seats/{target}/team/",
                {"team": 1},
                format="json",
            )
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert response.status_code == expected_status
    body = response.json()
    lobby_id = uuid.UUID(body["id"]) if action == "create" else table.lobby.pk
    assert body["id"] == str(lobby_id)
    people = [table.bia] if action == "create" else [table.bia, table.caio]
    seats = {seat["member_id"]: seat for seat in body["seats"]}
    assert set(seats) == {str(handle(table.community, account)) for account in people}
    if action == "ready":
        assert seats[str(handle(table.community, table.caio))]["ready"] is True
    elif action == "shuffle":
        assert {seat["team"] for seat in seats.values()} == {1, 2}
    elif action == "move":
        assert seats[str(handle(table.community, table.caio))]["team"] == 1
    elif action == "swap":
        assert seats[str(handle(table.community, table.bia))]["team"] == 2
        assert seats[str(handle(table.community, table.caio))]["team"] == 1
    assert all(not thread.is_alive() for thread in threads)
    if action == "create":
        # O encerramento chegou antes do commit: ainda não há lobby para ele ver.
        assert outcomes == [["LobbyNotFound"]]
        assert Lobby.objects.filter(pk=lobby_id).exists()
    else:
        assert outcomes == [["ok"]]
        assert not Lobby.objects.filter(pk=lobby_id).exists()


# --- expiração do lobby parado (P-25) ---


def age_lobby(lobby: Lobby, seconds: int) -> None:
    """Envelhece a última atividade do lobby direto no banco, sem esperar o relógio."""
    Lobby.objects.filter(pk=lobby.pk).update(
        last_activity_at=timezone.now() - timedelta(seconds=seconds)
    )


def test_a_lobby_inside_the_idle_limit_is_still_listed_and_usable(
    table: Table, client_for: ClientFor
) -> None:
    age_lobby(table.lobby, rules.LOBBY_IDLE_SECONDS - 60)
    client = client_for(table.caio)

    listed = client.get(lobbies_url(table.community.pk))
    joined = client.post(action_url(table.lobby.pk, "join"))

    assert [lobby["id"] for lobby in listed.json()] == [str(table.lobby.pk)]
    assert joined.status_code == 200
    table.lobby.refresh_from_db()
    assert rules.is_idle(table.lobby.last_activity_at, timezone.now()) is False


def test_an_idle_lobby_is_hidden_and_refuses_every_action(table: Table) -> None:
    services.join(table.caio, table.lobby.pk)
    LobbySeat.objects.filter(lobby=table.lobby, membership__account=table.bia).update(team=1)
    LobbySeat.objects.filter(lobby=table.lobby, membership__account=table.caio).update(team=2)
    before = list(
        LobbySeat.objects.filter(lobby=table.lobby)
        .order_by("pk")
        .values_list("membership__member_id", "ready", "team")
    )
    age_lobby(table.lobby, rules.LOBBY_IDLE_SECONDS + 60)
    bia = handle(table.community, table.bia)
    caio = handle(table.community, table.caio)
    calls: dict[str, Callable[[], object]] = {
        "join": lambda: services.join(table.ana, table.lobby.pk),
        "leave": lambda: services.leave(table.caio, table.lobby.pk),
        "ready": lambda: services.set_ready(table.bia, table.lobby.pk, True),
        "shuffle": lambda: services.shuffle_teams(table.bia, table.lobby.pk),
        "team": lambda: services.set_team(table.bia, table.lobby.pk, caio, 1),
        "swap": lambda: services.swap_seats(table.bia, table.lobby.pk, bia, caio),
        "close": lambda: services.close(table.bia, table.lobby.pk),
    }

    for call in calls.values():
        with pytest.raises(services.LobbyNotFound):
            call()

    # A recusa não apaga: a varredura acontece na abertura do próximo lobby.
    assert Lobby.objects.filter(pk=table.lobby.pk).exists()
    after = list(
        LobbySeat.objects.filter(lobby=table.lobby)
        .order_by("pk")
        .values_list("membership__member_id", "ready", "team")
    )
    assert after == before


def test_the_idle_boundary_is_the_same_in_list_and_sweep(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = timezone.now()
    monkeypatch.setattr(timezone, "now", lambda: now)
    boundary = now - timedelta(seconds=rules.LOBBY_IDLE_SECONDS)
    client = client_for(table.caio)

    Lobby.objects.filter(pk=table.lobby.pk).update(last_activity_at=boundary + timedelta(seconds=1))
    listed = client.get(lobbies_url(table.community.pk))
    still_open = client.post(lobbies_url(table.community.pk))

    assert [lobby["id"] for lobby in listed.json()] == [str(table.lobby.pk)]
    assert still_open.status_code == 409

    Lobby.objects.filter(pk=table.lobby.pk).update(last_activity_at=boundary)
    assert client.get(lobbies_url(table.community.pk)).json() == []
    assert client.post(action_url(table.lobby.pk, "leave")).status_code == 404
    created = client.post(lobbies_url(table.community.pk))

    assert created.status_code == 201
    assert created.json()["id"] != str(table.lobby.pk)


def test_an_idle_lobby_is_not_found_by_list_or_action(table: Table, client_for: ClientFor) -> None:
    age_lobby(table.lobby, rules.LOBBY_IDLE_SECONDS + 60)
    client = client_for(table.bia)

    listed = client.get(lobbies_url(table.community.pk))
    joined = client.post(action_url(table.lobby.pk, "join"))
    closed = client.post(action_url(table.lobby.pk, "close"))

    assert listed.json() == []
    assert (joined.status_code, joined.json()) == (404, {"code": "not_found"})
    assert (closed.status_code, closed.json()) == (404, {"code": "not_found"})
    assert Lobby.objects.filter(pk=table.lobby.pk).exists()


def test_opening_a_lobby_replaces_the_idle_one(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    old_id = table.lobby.pk
    age_lobby(table.lobby, rules.LOBBY_IDLE_SECONDS + 60)
    dani = make_account("dani")
    other = community_of(dani, name="Do Dani")
    elsewhere = services.create_lobby(dani, other.pk)
    age_lobby(elsewhere, rules.LOBBY_IDLE_SECONDS + 60)

    response = client_for(table.caio).post(lobbies_url(table.community.pk))

    assert response.status_code == 201
    body = response.json()
    assert body["id"] != str(old_id)
    assert [s["member_id"] for s in body["seats"]] == [str(handle(table.community, table.caio))]
    assert not Lobby.objects.filter(pk=old_id).exists()
    assert Lobby.objects.filter(pk=elsewhere.pk).exists()
    assert list(Lobby.objects.filter(community=table.community).values_list("pk", flat=True)) == [
        uuid.UUID(body["id"])
    ]


def test_opening_a_lobby_starts_its_activity_clock(
    make_account: MakeAccount, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    community = community_of(ana, bia)
    fixed = timezone.now() + timedelta(hours=1)
    monkeypatch.setattr(timezone, "now", lambda: fixed)

    lobby = services.create_lobby(bia, community.pk)
    lobby.refresh_from_db()

    assert lobby.last_activity_at == fixed


def _seeded_lobby(table: Table) -> None:
    """Bia e Caio sentados, um em cada time; a Ana (dona) de fora."""
    services.join(table.caio, table.lobby.pk)
    LobbySeat.objects.filter(lobby=table.lobby, membership__account=table.bia).update(team=1)
    LobbySeat.objects.filter(lobby=table.lobby, membership__account=table.caio).update(team=2)


@pytest.mark.parametrize("action", ["join", "leave", "ready", "shuffle", "team", "swap"])
def test_an_accepted_write_refreshes_the_lobby_activity(table: Table, action: str) -> None:
    _seeded_lobby(table)
    bia = handle(table.community, table.bia)
    caio = handle(table.community, table.caio)
    calls: dict[str, Callable[[], object]] = {
        "join": lambda: services.join(table.ana, table.lobby.pk),
        "leave": lambda: services.leave(table.caio, table.lobby.pk),
        "ready": lambda: services.set_ready(table.bia, table.lobby.pk, True),
        "shuffle": lambda: services.shuffle_teams(table.bia, table.lobby.pk),
        "team": lambda: services.set_team(table.bia, table.lobby.pk, caio, 1),
        "swap": lambda: services.swap_seats(table.bia, table.lobby.pk, bia, caio),
    }
    age_lobby(table.lobby, rules.LOBBY_IDLE_SECONDS - 60)
    before = Lobby.objects.get(pk=table.lobby.pk).last_activity_at
    assert rules.is_idle(before, timezone.now()) is False

    calls[action]()

    after = Lobby.objects.get(pk=table.lobby.pk).last_activity_at
    assert after > before
    assert rules.is_idle(after, timezone.now()) is False


@pytest.mark.parametrize("action", ["join", "leave", "ready", "team", "team_none", "swap"])
def test_a_request_that_changes_nothing_does_not_refresh_the_lobby_activity(
    table: Table, action: str
) -> None:
    services.join(table.caio, table.lobby.pk)
    LobbySeat.objects.filter(lobby=table.lobby).update(team=1)
    if action == "team_none":
        LobbySeat.objects.filter(lobby=table.lobby, membership__account=table.caio).update(
            team=None
        )
    bia = handle(table.community, table.bia)
    caio = handle(table.community, table.caio)
    calls: dict[str, Callable[[], object]] = {
        "join": lambda: services.join(table.bia, table.lobby.pk),
        "leave": lambda: services.leave(table.ana, table.lobby.pk),
        "ready": lambda: services.set_ready(table.bia, table.lobby.pk, False),
        "team": lambda: services.set_team(table.bia, table.lobby.pk, caio, 1),
        "team_none": lambda: services.set_team(table.bia, table.lobby.pk, caio, None),
        "swap": lambda: services.swap_seats(table.bia, table.lobby.pk, bia, caio),
    }
    age_lobby(table.lobby, rules.LOBBY_IDLE_SECONDS - 60)
    before = Lobby.objects.get(pk=table.lobby.pk).last_activity_at

    calls[action]()

    assert Lobby.objects.get(pk=table.lobby.pk).last_activity_at == before


@pytest.mark.django_db(transaction=True)
def test_two_members_opening_with_an_idle_lobby_make_one_new_lobby(
    make_account: MakeAccount,
) -> None:
    for n in range(10):
        ana, bia, caio = (make_account(f"{name}-{n}") for name in ("ana", "bia", "caio"))
        community = community_of(ana, bia, caio)
        lobby = services.create_lobby(bia, community.pk)
        age_lobby(lobby, rules.LOBBY_IDLE_SECONDS + 60)

        outcomes = run_together(opening(ana, community), opening(caio, community))

        assert outcomes == ["LobbyAlreadyOpen", "ok"]
        assert Lobby.objects.filter(community=community).count() == 1


def test_the_activity_backfill_starts_existing_lobbies_from_the_migration_instant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    migration = importlib.import_module("apps.lobbies.migrations.0004_lobby_last_activity_at")
    fixed = timezone.now()

    class FakeLobby:
        created_at = fixed - timedelta(days=2)
        last_activity_at = None
        saved: list[str] | None = None

        def save(self, update_fields: list[str]) -> None:
            self.saved = update_fields

    class FakeManager:
        def __init__(self, lobby: FakeLobby) -> None:
            self._lobby = lobby

        def all(self) -> "FakeManager":
            return self

        def iterator(self) -> list[FakeLobby]:
            return [self._lobby]

    class FakeLobbyModel:
        def __init__(self, lobby: FakeLobby) -> None:
            self.objects = FakeManager(lobby)

    class FakeApps:
        def __init__(self, lobby: FakeLobby) -> None:
            self._model = FakeLobbyModel(lobby)

        def get_model(self, app: str, model: str) -> FakeLobbyModel:
            return self._model

    lobby = FakeLobby()
    monkeypatch.setattr(timezone, "now", lambda: fixed)

    migration.fill_last_activity_at(FakeApps(lobby), None)

    assert lobby.last_activity_at == fixed
    assert lobby.saved == ["last_activity_at"]


# --- o que o banco garante ---


def test_the_database_refuses_a_second_lobby_in_a_community(table: Table) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        Lobby.objects.create(
            community=table.community, created_by=table.ana, created_by_member_id=uuid.uuid4()
        )


def test_the_database_refuses_a_second_seat_for_the_same_member(table: Table) -> None:
    membership = Membership.objects.get(community=table.community, account=table.bia)
    assert LobbySeat.objects.filter(lobby=table.lobby, membership=membership).count() == 1

    with pytest.raises(IntegrityError), transaction.atomic():
        LobbySeat.objects.create(lobby=table.lobby, membership=membership)


def test_deleting_a_membership_takes_the_seat_with_it(table: Table) -> None:
    services.join(table.caio, table.lobby.pk)

    Membership.objects.filter(community=table.community, account=table.caio).delete()

    assert seated(table.lobby.pk) == [(handle(table.community, table.bia), False)]

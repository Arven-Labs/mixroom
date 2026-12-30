import secrets
import uuid
from collections.abc import Callable

import pytest
from django.db import IntegrityError, transaction
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import services as communities
from apps.communities.models import Community, Membership, Role
from apps.lobbies import rules, services
from apps.lobbies.models import Lobby, LobbySeat
from tests import concurrency
from tests.concurrency import behind_the_community_lock
from tests.test_lobbies import Table, action_url, community_of, depart_and_return, fill

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

NOT_FOUND = (404, {"code": "not_found"})
FORBIDDEN = (403, {"code": "permission_denied"})


@pytest.fixture
def table(make_account: MakeAccount) -> Table:
    """A Bia abriu o lobby e está sentada; a Ana (dona) e o Caio ainda não."""
    return Table(make_account)


def shuffle_url(lobby_id: object) -> str:
    return f"/api/lobbies/{lobby_id}/teams/shuffle/"


def team_url(lobby_id: object, member_id: object) -> str:
    return f"/api/lobbies/{lobby_id}/seats/{member_id}/team/"


def swap_url(lobby_id: object) -> str:
    return f"/api/lobbies/{lobby_id}/seats/swap/"


def swap_body(first: object, second: object) -> dict[str, str]:
    return {"a": str(first), "b": str(second)}


def handle(community: Community, account: Account) -> uuid.UUID:
    """O `member_id` público desta conta nesta comunidade (ADR 0009)."""
    return Membership.objects.get(community=community, account=account).member_id


def answer(response: object) -> tuple[int, object]:
    status = response.status_code  # type: ignore[attr-defined]
    return status, response.json() if response.content else None  # type: ignore[attr-defined]


def teams(lobby_id: uuid.UUID) -> dict[uuid.UUID, int | None]:
    seats = LobbySeat.objects.filter(lobby_id=lobby_id).select_related("membership")
    return {seat.membership.member_id: seat.team for seat in seats}


def put_in(lobby_id: uuid.UUID, team: int | None, *accounts: Account) -> None:
    """Direto no banco, para montar o cenário."""
    seats = LobbySeat.objects.filter(lobby_id=lobby_id, membership__account__in=accounts)
    assert seats.update(team=team) == len(accounts)


def sizes(lobby_id: uuid.UUID) -> tuple[int, int, int]:
    """Quantos no time 1, no time 2 e sem time."""
    values = list(teams(lobby_id).values())
    return values.count(1), values.count(2), values.count(None)


def seat_three(table: Table) -> None:
    """Na ordem de chegada: Bia, Ana, Caio."""
    services.join(table.ana, table.lobby.pk)
    services.join(table.caio, table.lobby.pk)


def rotate(items: list[object]) -> None:
    items.append(items.pop(0))


# --- sortear ---


@pytest.mark.parametrize(("total", "expected"), [(2, (1, 1)), (7, (4, 3)), (10, (5, 5))])
def test_shuffling_splits_everyone_seated(
    table: Table,
    make_account: MakeAccount,
    client_for: ClientFor,
    total: int,
    expected: tuple[int, int],
) -> None:
    fill(table, make_account, total)

    response = client_for(table.bia).post(shuffle_url(table.lobby.pk))

    assert response.status_code == 200
    assert sizes(table.lobby.pk) == (*expected, 0)
    shown = {s["member_id"]: s["team"] for s in response.json()["seats"]}
    assert shown == {str(account): team for account, team in teams(table.lobby.pk).items()}


def test_the_teams_follow_the_shuffled_order_and_replace_the_old_ones(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 2, table.bia, table.ana, table.caio)
    monkeypatch.setattr(services, "shuffle", rotate)

    services.shuffle_teams(table.bia, table.lobby.pk)

    # Ana, Caio, Bia: 1, 2, 1.
    assert teams(table.lobby.pk) == {
        handle(table.community, table.ana): 1,
        handle(table.community, table.caio): 2,
        handle(table.community, table.bia): 1,
    }


def test_the_shuffle_is_really_random(table: Table, make_account: MakeAccount) -> None:
    assert isinstance(services.shuffle.__self__, secrets.SystemRandom)  # type: ignore[attr-defined]
    fill(table, make_account, 10)
    seen = set()

    for _ in range(12):
        services.shuffle_teams(table.bia, table.lobby.pk)
        seen.add(tuple(sorted(teams(table.lobby.pk).items())))

    # São 252 divisões de 10 em 5 e 5: doze iguais seguidas não acontecem.
    assert len(seen) > 1


def test_one_person_is_not_enough_to_shuffle(table: Table, client_for: ClientFor) -> None:
    response = client_for(table.bia).post(shuffle_url(table.lobby.pk))

    assert answer(response) == (409, {"code": "not_enough_players"})
    assert teams(table.lobby.pk) == {handle(table.community, table.bia): None}


def test_shuffling_leaves_who_is_ready_alone(table: Table) -> None:
    seat_three(table)
    services.set_ready(table.ana, table.lobby.pk, True)

    services.shuffle_teams(table.bia, table.lobby.pk)

    ready = LobbySeat.objects.filter(ready=True).values_list("membership__account_id", flat=True)
    assert list(ready) == [table.ana.pk]
    assert sizes(table.lobby.pk) == (2, 1, 0)


# --- ajustar ---


def test_a_person_is_put_moved_and_taken_out(table: Table, client_for: ClientFor) -> None:
    seat_three(table)
    services.set_ready(table.caio, table.lobby.pk, True)
    owner = client_for(table.ana)
    url = team_url(table.lobby.pk, handle(table.community, table.caio))
    ready = LobbySeat.objects.filter(ready=True).values_list("membership__account_id", flat=True)

    for team in (2, 1, None):
        response = owner.put(url, {"team": team}, format="json")

        assert response.status_code == 200
        assert teams(table.lobby.pk) == {
            handle(table.community, table.bia): None,
            handle(table.community, table.ana): None,
            handle(table.community, table.caio): team,
        }
        shown = {s["member_id"]: s["team"] for s in response.json()["seats"]}
        assert shown[str(handle(table.community, table.caio))] == team
        assert list(ready.all()) == [table.caio.pk]


def test_the_teams_of_one_community_ignore_the_others(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani = make_account("dani")
    community = community_of(dani, name="Do Dani")
    other = services.create_lobby(dani, community.pk)
    five = [make_account(f"dani-{n}") for n in range(5)]
    for account in five:
        Membership.objects.create(
            community=community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
        )
        services.join(account, other.pk)
    put_in(other.pk, 1, *five)
    before = teams(other.pk)
    seat_three(table)
    client = client_for(table.bia)

    moved = client.put(
        team_url(table.lobby.pk, handle(table.community, table.bia)), {"team": 1}, format="json"
    )
    shuffled = client.post(shuffle_url(table.lobby.pk))

    assert (moved.status_code, shuffled.status_code) == (200, 200)
    assert sizes(table.lobby.pk) == (2, 1, 0)
    assert teams(other.pk) == before


def test_taking_someone_out_does_not_count_who_has_no_team(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    fill(table, make_account, 7)
    put_in(table.lobby.pk, 1, table.bia)

    response = client_for(table.bia).put(
        team_url(table.lobby.pk, handle(table.community, table.bia)),
        {"team": None},
        format="json",
    )

    assert response.status_code == 200
    assert sizes(table.lobby.pk) == (0, 0, 7)


@pytest.mark.parametrize("full", [1, 2])
def test_a_team_takes_five(
    table: Table, make_account: MakeAccount, client_for: ClientFor, full: int
) -> None:
    other_team = 3 - full
    fill(table, make_account, 7)
    seats = LobbySeat.objects.order_by("joined_at", "pk").select_related("membership__account")
    people = [seat.membership.account for seat in seats]
    put_in(table.lobby.pk, full, *people[:5])
    client = client_for(table.bia)
    sixth = team_url(table.lobby.pk, handle(table.community, people[5]))

    refused = client.put(sixth, {"team": full}, format="json")

    assert answer(refused) == (409, {"code": "team_full"})
    assert teams(table.lobby.pk)[handle(table.community, people[5])] is None
    # O outro time tem vaga, e quem já está no cheio pode ser "movido" para ele mesmo.
    assert client.put(sixth, {"team": other_team}, format="json").status_code == 200
    stays = team_url(table.lobby.pk, handle(table.community, people[0]))
    assert client.put(stays, {"team": full}, format="json").status_code == 200
    assert sizes(table.lobby.pk) == ((5, 1, 1) if full == 1 else (1, 5, 1))


@pytest.mark.parametrize("body", [{"team": 0}, {"team": 3}, {"team": "a"}, {"team": True}, {}])
def test_only_one_two_or_nothing_is_a_team(
    table: Table, client_for: ClientFor, body: dict[str, object]
) -> None:
    put_in(table.lobby.pk, 2, table.bia)

    response = client_for(table.bia).put(
        team_url(table.lobby.pk, handle(table.community, table.bia)), body, format="json"
    )

    assert answer(response) == (400, {"code": "invalid_request"})
    assert teams(table.lobby.pk) == {handle(table.community, table.bia): 2}


def test_the_account_uuid_is_not_accepted_in_the_team_route(
    table: Table, client_for: ClientFor
) -> None:
    seat_three(table)
    client = client_for(table.ana)
    bia = handle(table.community, table.bia)

    raw = client.put(team_url(table.lobby.pk, table.caio.pk), {"team": 1}, format="json")
    proper = client.put(team_url(table.lobby.pk, bia), {"team": 1}, format="json")

    assert answer(raw) == NOT_FOUND
    assert proper.status_code == 200
    assert teams(table.lobby.pk)[bia] == 1


def test_only_who_is_seated_in_this_lobby_can_be_put_in_a_team(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani = make_account("dani")
    other = community_of(dani, name="Do Dani")
    elsewhere = services.create_lobby(dani, other.pk)
    client = client_for(table.bia)

    responses = [
        answer(client.put(team_url(table.lobby.pk, who), {"team": 1}, format="json"))
        for who in (
            handle(table.community, table.caio),
            handle(other, dani),
            uuid.uuid4(),
        )
    ]

    assert responses == [NOT_FOUND] * 3
    assert teams(elsewhere.pk) == {handle(other, dani): None}
    assert teams(table.lobby.pk) == {handle(table.community, table.bia): None}


def test_entering_and_leaving_keep_the_teams(table: Table) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.ana, table.caio)

    services.leave(table.caio, table.lobby.pk)
    assert teams(table.lobby.pk) == {
        handle(table.community, table.bia): 1,
        handle(table.community, table.ana): 2,
    }

    services.join(table.caio, table.lobby.pk)
    assert teams(table.lobby.pk) == {
        handle(table.community, table.bia): 1,
        handle(table.community, table.ana): 2,
        handle(table.community, table.caio): None,
    }


# --- trocar ---


def test_two_people_on_full_teams_swap_in_one_request(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    fill(table, make_account, 10)
    seats = list(
        LobbySeat.objects.filter(lobby=table.lobby)
        .order_by("joined_at", "pk")
        .select_related("membership__account")
    )
    people = [seat.membership.account for seat in seats]
    put_in(table.lobby.pk, 1, *people[:5])
    put_in(table.lobby.pk, 2, *people[5:])
    first, second = people[0], people[5]
    services.set_ready(first, table.lobby.pk, True)
    before = teams(table.lobby.pk)
    expected = dict(before)
    expected[handle(table.community, first)] = 2
    expected[handle(table.community, second)] = 1

    response = client_for(table.bia).post(
        swap_url(table.lobby.pk),
        swap_body(handle(table.community, first), handle(table.community, second)),
        format="json",
    )

    assert response.status_code == 200
    assert sizes(table.lobby.pk) == (5, 5, 0)
    assert teams(table.lobby.pk) == expected
    shown = {s["member_id"]: s["team"] for s in response.json()["seats"]}
    assert shown == {str(member): team for member, team in expected.items()}
    ready = LobbySeat.objects.get(lobby=table.lobby, membership__account=first).ready
    assert ready is True


def test_swapping_with_someone_without_a_team_moves_both(
    table: Table, client_for: ClientFor
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    bia, caio = handle(table.community, table.bia), handle(table.community, table.caio)

    response = client_for(table.ana).post(
        swap_url(table.lobby.pk), swap_body(bia, caio), format="json"
    )

    assert response.status_code == 200
    after = teams(table.lobby.pk)
    assert after[bia] is None
    assert after[caio] == 1


def test_swapping_two_people_in_the_same_team_changes_nothing(
    table: Table, client_for: ClientFor
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia, table.caio)
    put_in(table.lobby.pk, 2, table.ana)
    before = teams(table.lobby.pk)

    response = client_for(table.bia).post(
        swap_url(table.lobby.pk),
        swap_body(handle(table.community, table.bia), handle(table.community, table.caio)),
        format="json",
    )

    assert response.status_code == 200
    assert teams(table.lobby.pk) == before
    shown = {s["member_id"]: s["team"] for s in response.json()["seats"]}
    assert shown == {str(member): team for member, team in before.items()}


def test_swapping_the_same_person_is_refused(table: Table, client_for: ClientFor) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    before = teams(table.lobby.pk)
    bia = handle(table.community, table.bia)

    response = client_for(table.bia).post(
        swap_url(table.lobby.pk), swap_body(bia, bia), format="json"
    )

    assert answer(response) == (400, {"code": "invalid_request"})
    assert teams(table.lobby.pk) == before


@pytest.mark.parametrize("missing", ["a", "b"])
def test_swap_needs_both_member_ids(table: Table, client_for: ClientFor, missing: str) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    body = swap_body(handle(table.community, table.bia), handle(table.community, table.caio))
    del body[missing]

    response = client_for(table.bia).post(swap_url(table.lobby.pk), body, format="json")

    assert answer(response) == (400, {"code": "invalid_request"})
    assert sizes(table.lobby.pk) == (1, 1, 1)


@pytest.mark.parametrize(
    "body",
    [
        {"a": "nao-e-uuid", "b": "tambem-nao"},
        {"a": None, "b": None},
        {"a": [], "b": {}},
        {"a": 1.5, "b": 2.5},
        {"a": "1", "b": "2"},
    ],
)
def test_only_member_uuids_are_accepted_in_the_swap_route(
    table: Table, client_for: ClientFor, body: dict[str, object]
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    before = teams(table.lobby.pk)

    response = client_for(table.bia).post(swap_url(table.lobby.pk), body, format="json")

    assert answer(response) == (400, {"code": "invalid_request"})
    assert teams(table.lobby.pk) == before


def test_swap_only_reaches_seated_members_of_this_lobby(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    client = client_for(table.bia)
    bia, caio = handle(table.community, table.bia), handle(table.community, table.caio)
    dani = make_account("dani")
    other = community_of(dani, name="Do Dani")
    other_lobby = services.create_lobby(dani, other.pk)
    ok = client.post(swap_url(table.lobby.pk), swap_body(bia, caio), format="json")

    assert ok.status_code == 200
    after = teams(table.lobby.pk)
    assert (after[bia], after[caio]) == (2, 1)
    unseated = make_account("unseated")
    unseated_member = uuid.uuid4()
    Membership.objects.create(
        community=table.community,
        account=unseated,
        role=Role.MEMBER,
        member_id=unseated_member,
    )

    outsiders = (
        unseated_member,
        table.bia.pk,
        handle(other, dani),
        uuid.uuid4(),
    )
    for outsider in outsiders:
        refused = client.post(swap_url(table.lobby.pk), swap_body(bia, outsider), format="json")
        assert answer(refused) == NOT_FOUND
        refused = client.post(swap_url(table.lobby.pk), swap_body(outsider, bia), format="json")
        assert answer(refused) == NOT_FOUND

    for lobby_id in (uuid.uuid4(), other_lobby.pk):
        refused = client.post(swap_url(lobby_id), swap_body(bia, caio), format="json")
        assert answer(refused) == NOT_FOUND

    assert teams(table.lobby.pk) == after
    assert teams(other_lobby.pk) == {handle(other, dani): None}


@pytest.mark.parametrize("who", ["opener", "owner", "opener out of the lobby"])
def test_who_opened_and_the_owner_swap_seats(table: Table, client_for: ClientFor, who: str) -> None:
    seat_three(table)
    if who == "opener out of the lobby":
        put_in(table.lobby.pk, 1, table.ana)
        put_in(table.lobby.pk, 2, table.caio)
        services.leave(table.bia, table.lobby.pk)
        actor, first, second = table.bia, table.ana, table.caio
    else:
        put_in(table.lobby.pk, 1, table.bia)
        put_in(table.lobby.pk, 2, table.caio)
        if who == "owner":
            services.leave(table.ana, table.lobby.pk)
        actor = table.ana if who == "owner" else table.bia
        first, second = table.bia, table.caio

    response = client_for(actor).post(
        swap_url(table.lobby.pk),
        swap_body(handle(table.community, first), handle(table.community, second)),
        format="json",
    )

    assert response.status_code == 200
    after = teams(table.lobby.pk)
    assert after[handle(table.community, first)] == 2
    assert after[handle(table.community, second)] == 1


def test_another_member_cannot_swap(table: Table, client_for: ClientFor) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    before = teams(table.lobby.pk)
    bia, caio = handle(table.community, table.bia), handle(table.community, table.caio)

    response = client_for(table.caio).post(
        swap_url(table.lobby.pk), swap_body(bia, caio), format="json"
    )

    assert answer(response) == FORBIDDEN
    assert teams(table.lobby.pk) == before


def test_who_is_not_a_member_finds_no_swap(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    bia, caio = handle(table.community, table.bia), handle(table.community, table.caio)
    ok = client_for(table.ana).post(swap_url(table.lobby.pk), swap_body(bia, caio), format="json")

    assert ok.status_code == 200
    after = teams(table.lobby.pk)
    outro = make_account("outro")
    communities.create_community(outro, "Do outro")
    client = client_for(outro)

    for lobby_id in (table.lobby.pk, uuid.uuid4()):
        refused = client.post(swap_url(lobby_id), swap_body(bia, caio), format="json")
        assert answer(refused) == NOT_FOUND

    assert teams(table.lobby.pk) == after


def test_anonymous_and_missing_csrf_do_not_swap(table: Table) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    before = teams(table.lobby.pk)
    body = swap_body(handle(table.community, table.bia), handle(table.community, table.caio))
    anonymous = APIClient()
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(table.bia)

    for client, code in ((anonymous, "not_authenticated"), (no_token, "permission_denied")):
        response = client.post(swap_url(table.lobby.pk), body, format="json")
        assert answer(response) == (403, {"code": code})

    assert teams(table.lobby.pk) == before


# --- quem pode ---


def manage(client: APIClient, lobby_id: object, target: object) -> dict[str, tuple[int, object]]:
    return {
        "sortear": answer(client.post(shuffle_url(lobby_id))),
        "mover": answer(client.put(team_url(lobby_id, target), {"team": 1}, format="json")),
    }


@pytest.mark.parametrize("who", ["opener", "owner", "opener out of the lobby"])
def test_who_opened_and_the_owner_manage_the_teams(
    table: Table, client_for: ClientFor, who: str
) -> None:
    seat_three(table)
    actor = table.ana if who == "owner" else table.bia
    if who == "opener out of the lobby":
        services.leave(table.bia, table.lobby.pk)
    if who == "owner":
        services.leave(table.ana, table.lobby.pk)
    target = table.caio

    answers = manage(client_for(actor), table.lobby.pk, handle(table.community, target))

    assert {k: status for k, (status, _) in answers.items()} == {"sortear": 200, "mover": 200}
    assert teams(table.lobby.pk)[handle(table.community, target)] == 1


@pytest.mark.parametrize("how", ["left", "removed", "banned"])
def test_who_opened_and_came_back_does_not_manage_the_teams(
    table: Table, client_for: ClientFor, how: str
) -> None:
    seat_three(table)
    depart_and_return(table, how)

    answers = manage(client_for(table.bia), table.lobby.pk, handle(table.community, table.caio))

    assert answers == {"sortear": FORBIDDEN, "mover": FORBIDDEN}
    assert sizes(table.lobby.pk) == (0, 0, 2)


def test_another_member_cannot_manage_the_teams(table: Table, client_for: ClientFor) -> None:
    seat_three(table)

    answers = manage(client_for(table.caio), table.lobby.pk, handle(table.community, table.caio))

    assert answers == {"sortear": FORBIDDEN, "mover": FORBIDDEN}
    assert sizes(table.lobby.pk) == (0, 0, 3)


@pytest.mark.parametrize("who", ["stranger", "owner of another"])
def test_who_is_not_a_member_finds_no_lobby(
    table: Table, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    seat_three(table)
    outro = make_account("outro")
    if who == "owner of another":
        communities.create_community(outro, "Do outro")
    client = client_for(outro)

    nothing = {"sortear": NOT_FOUND, "mover": NOT_FOUND}
    bia = handle(table.community, table.bia)
    assert manage(client, table.lobby.pk, bia) == nothing
    assert manage(client, uuid.uuid4(), bia) == nothing
    assert sizes(table.lobby.pk) == (0, 0, 3)


def test_anonymous_and_missing_csrf_change_no_team(table: Table) -> None:
    seat_three(table)
    anonymous = APIClient()
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(table.bia)

    for client, code in ((anonymous, "not_authenticated"), (no_token, "permission_denied")):
        answers = manage(client, table.lobby.pk, handle(table.community, table.bia))

        assert answers == {k: (403, {"code": code}) for k in ("sortear", "mover")}

    assert sizes(table.lobby.pk) == (0, 0, 3)


def test_managing_teams_counts_in_the_sixty_actions_a_minute(
    table: Table, client_for: ClientFor
) -> None:
    client = client_for(table.bia)
    ready = action_url(table.lobby.pk, "ready")
    for _ in range(58):
        assert client.put(ready, {"ready": True}, format="json").status_code == 200
    target = team_url(table.lobby.pk, handle(table.community, table.bia))
    assert client.put(target, {"team": 1}, format="json").status_code == 200
    assert client.post(shuffle_url(table.lobby.pk)).status_code == 409

    refused = manage(client, table.lobby.pk, handle(table.community, table.bia))

    throttled = (429, {"code": "throttled"})
    assert refused == {"sortear": throttled, "mover": throttled}
    swap = client.post(
        swap_url(table.lobby.pk),
        swap_body(handle(table.community, table.bia), handle(table.community, table.caio)),
        format="json",
    )
    assert answer(swap) == throttled


# --- disputas ---


@pytest.mark.django_db(transaction=True)
def test_two_people_do_not_both_get_the_fifth_place(make_account: MakeAccount) -> None:
    table = Table(make_account)
    fill(table, make_account, 6)
    seats = LobbySeat.objects.order_by("joined_at", "pk").select_related("membership__account")
    people = [seat.membership.account for seat in seats]

    def moving(target: Account) -> Callable[[], object]:
        return lambda: services.set_team(
            table.bia, table.lobby.pk, handle(table.community, target), 1
        )

    for _ in range(20):
        LobbySeat.objects.update(team=None)
        put_in(table.lobby.pk, 1, *people[:4])

        outcomes = concurrency.run_together(
            moving(people[4]), moving(people[5]), refusals=(services.TeamFull,)
        )

        assert outcomes == ["TeamFull", "ok"]
        assert sizes(table.lobby.pk) == (5, 0, 1)


def demote(account: Account) -> object:
    return Membership.objects.filter(account=account).update(role=Role.MEMBER)


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("action", ["shuffle", "move"])
@pytest.mark.parametrize(
    ("change", "refusal"),
    [("demoted", "NotAllowed"), ("closed", "LobbyNotFound"), ("removed", "LobbyNotFound")],
)
def test_what_changes_while_managing_waits_is_read_again(
    make_account: MakeAccount, action: str, change: str, refusal: str
) -> None:
    table = Table(make_account)
    seat_three(table)
    calls: dict[str, Callable[[], object]] = {
        "shuffle": lambda: services.shuffle_teams(table.ana, table.lobby.pk),
        "move": lambda: services.set_team(
            table.ana, table.lobby.pk, handle(table.community, table.caio), 1
        ),
    }
    changes: dict[str, Callable[[], object]] = {
        "demoted": lambda: demote(table.ana),
        "closed": lambda: Lobby.objects.all().delete(),
        "removed": lambda: Membership.objects.filter(account=table.ana).delete(),
    }

    waited, outcomes = behind_the_community_lock(table.community.pk, calls[action], changes[change])

    assert (waited, outcomes) == (True, [refusal])


@pytest.mark.django_db(transaction=True)
def test_a_target_who_left_while_the_move_waited_is_not_found(make_account: MakeAccount) -> None:
    table = Table(make_account)
    seat_three(table)

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.set_team(
            table.bia, table.lobby.pk, handle(table.community, table.caio), 1
        ),
        lambda: LobbySeat.objects.filter(membership__account=table.caio).delete(),
    )

    assert (waited, outcomes) == (True, ["SeatNotFound"])


def test_swapping_in_the_same_team_does_not_announce(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia, table.caio)
    calls: list[uuid.UUID] = []
    monkeypatch.setattr(services.realtime, "notify_lobby", calls.append)

    services.swap_seats(
        table.bia,
        table.lobby.pk,
        handle(table.community, table.bia),
        handle(table.community, table.caio),
    )

    assert calls == []


def test_a_failure_while_announcing_undoes_the_swap(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    before = teams(table.lobby.pk)

    def explode(lobby_id: uuid.UUID) -> None:
        raise RuntimeError(f"falha ao avisar {lobby_id}")

    monkeypatch.setattr(services.realtime, "notify_lobby", explode)

    with pytest.raises(RuntimeError, match="falha ao avisar"):
        services.swap_seats(
            table.bia,
            table.lobby.pk,
            handle(table.community, table.bia),
            handle(table.community, table.caio),
        )

    assert teams(table.lobby.pk) == before


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("change", "refusal"),
    [("demoted", "NotAllowed"), ("closed", "LobbyNotFound"), ("removed", "LobbyNotFound")],
)
def test_what_changes_while_swapping_waits_is_read_again(
    make_account: MakeAccount, change: str, refusal: str
) -> None:
    table = Table(make_account)
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    changes: dict[str, Callable[[], object]] = {
        "demoted": lambda: demote(table.ana),
        "closed": lambda: Lobby.objects.all().delete(),
        "removed": lambda: Membership.objects.filter(account=table.ana).delete(),
    }

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.swap_seats(
            table.ana,
            table.lobby.pk,
            handle(table.community, table.bia),
            handle(table.community, table.caio),
        ),
        changes[change],
    )

    assert (waited, outcomes) == (True, [refusal])


@pytest.mark.django_db(transaction=True)
def test_a_target_who_left_while_the_swap_waited_is_not_found(
    make_account: MakeAccount,
) -> None:
    table = Table(make_account)
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.swap_seats(
            table.bia,
            table.lobby.pk,
            handle(table.community, table.bia),
            handle(table.community, table.caio),
        ),
        lambda: LobbySeat.objects.filter(membership__account=table.caio).delete(),
    )

    assert (waited, outcomes) == (True, ["SeatNotFound"])


@pytest.mark.django_db(transaction=True)
def test_a_swap_that_waited_uses_the_teams_of_now(make_account: MakeAccount) -> None:
    table = Table(make_account)
    seat_three(table)
    put_in(table.lobby.pk, 1, table.bia)
    put_in(table.lobby.pk, 2, table.caio)
    bia, caio = handle(table.community, table.bia), handle(table.community, table.caio)

    def change() -> None:
        LobbySeat.objects.filter(lobby=table.lobby, membership__account=table.bia).update(team=2)

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.swap_seats(table.bia, table.lobby.pk, bia, caio),
        change,
    )

    assert (waited, outcomes) == (True, ["ok"])
    after = teams(table.lobby.pk)
    assert (after[bia], after[caio]) == (2, 2)


@pytest.mark.django_db(transaction=True)
def test_two_overlapping_swaps_serialize(make_account: MakeAccount) -> None:
    table = Table(make_account)
    seat_three(table)
    bia, ana, caio = (
        handle(table.community, table.bia),
        handle(table.community, table.ana),
        handle(table.community, table.caio),
    )

    for _ in range(20):
        LobbySeat.objects.filter(lobby=table.lobby).update(team=None)
        put_in(table.lobby.pk, 1, table.bia)
        put_in(table.lobby.pk, 2, table.ana, table.caio)

        outcomes = concurrency.run_together(
            lambda: services.swap_seats(table.bia, table.lobby.pk, bia, ana),
            lambda: services.swap_seats(table.bia, table.lobby.pk, bia, caio),
            refusals=(),
        )
        final = teams(table.lobby.pk)

        assert outcomes == ["ok", "ok"]
        assert final in (
            {bia: 2, ana: 1, caio: 2},
            {bia: 2, ana: 2, caio: 1},
        )


@pytest.mark.django_db(transaction=True)
def test_a_shuffle_that_waited_splits_who_is_seated_now(make_account: MakeAccount) -> None:
    table = Table(make_account)
    seat_three(table)
    late = [
        Membership.objects.create(
            community=table.community,
            account=make_account(name),
            role=Role.MEMBER,
            member_id=uuid.uuid4(),
        )
        for name in ("dani", "eva")
    ]

    def change() -> None:
        LobbySeat.objects.filter(membership__account=table.caio).delete()
        for membership in late:
            LobbySeat.objects.create(lobby=table.lobby, membership=membership)

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.shuffle_teams(table.bia, table.lobby.pk),
        change,
    )

    assert (waited, outcomes) == (True, ["ok"])
    assert sizes(table.lobby.pk) == (2, 2, 0)


# --- o que as regras garantem ---


def test_a_full_lobby_fits_in_the_two_teams() -> None:
    # O sorteio não confere o teto do time: é esta conta que o garante.
    assert rules.MAX_SEATS == len(rules.TEAMS) * rules.MAX_TEAM


# --- o que o banco garante ---


def test_the_database_knows_only_two_teams(table: Table) -> None:
    put_in(table.lobby.pk, 2, table.bia)

    with pytest.raises(IntegrityError), transaction.atomic():
        LobbySeat.objects.update(team=3)

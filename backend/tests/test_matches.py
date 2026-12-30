import base64
import threading
import uuid
from collections.abc import Callable, Sequence
from datetime import timedelta
from functools import partial

import pytest
from django.db import IntegrityError, connection, transaction
from django.db.models import ProtectedError
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import services as communities
from apps.communities.models import FormerMember, Membership, Role
from apps.lobbies import rules as lobby_rules
from apps.lobbies import services as lobbies
from apps.lobbies.models import Lobby, LobbySeat
from apps.matches import rules, services
from apps.matches.models import Match, MatchPlayer
from apps.matches.serializers import MatchSerializer
from tests import concurrency
from tests.concurrency import behind_the_community_lock
from tests.test_lobbies import Table, community_of, depart_and_return

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

NOT_FOUND = (404, {"code": "not_found"})
FORBIDDEN = (403, {"code": "permission_denied"})
FINISHED = (409, {"code": "match_finished"})
FIELDS = {
    "id",
    "community_id",
    "started_by",
    "started_by_active",
    "started_at",
    "ended_at",
    "map",
    "score1",
    "score2",
    "source",
    "players",
}
SCORE = {"score1": 13, "score2": 9, "map": "Mirage"}


def handle(community_id: uuid.UUID, account: Account) -> uuid.UUID:
    """O `member_id` público da conta nesta comunidade (ADR 0009).

    Para conta que nunca foi membro, devolve um UUID novo: só os cenários de vínculo
    (`PROTECT`) criam partida com conta de fora.
    """
    membership = Membership.objects.filter(community_id=community_id, account=account).first()
    if membership is not None:
        return membership.member_id
    former = FormerMember.objects.filter(community_id=community_id, account=account).first()
    return former.member_id if former is not None else uuid.uuid4()


def start_url(lobby_id: object) -> str:
    return f"/api/lobbies/{lobby_id}/matches/"


def history_url(community_id: object) -> str:
    return f"/api/communities/{community_id}/matches/"


def clear_url(community_id: object) -> str:
    return f"/api/communities/{community_id}/matches/clear/"


def result_url(match_id: object) -> str:
    return f"/api/matches/{match_id}/result/"


def cancel_url(match_id: object) -> str:
    return f"/api/matches/{match_id}/cancel/"


def match_url(match_id: object) -> str:
    return f"/api/matches/{match_id}/"


def answer(response: object) -> tuple[int, object]:
    status = response.status_code  # type: ignore[attr-defined]
    return status, response.json() if response.content else None  # type: ignore[attr-defined]


def put_in(lobby: Lobby, account: Account, team: int | None) -> None:
    seat = LobbySeat.objects.filter(lobby=lobby, membership__account=account)
    assert seat.update(team=team) == 1


def teams_of(table: Table) -> None:
    """A Bia (que abriu) no time 1, o Caio no 2 e a Ana (dona) sentada sem time."""
    lobbies.join(table.ana, table.lobby.pk)
    lobbies.join(table.caio, table.lobby.pk)
    put_in(table.lobby, table.bia, 1)
    put_in(table.lobby, table.caio, 2)


@pytest.fixture
def table(make_account: MakeAccount) -> Table:
    table = Table(make_account)
    teams_of(table)
    return table


def stored(
    table: Table,
    *,
    finished: bool = False,
    starter: Account | None = None,
    second: Account | None = None,
    age: int = 0,
) -> Match:
    """Direto no banco: a Bia no time 1 e o Caio (ou `second`) no 2."""
    now = timezone.now()
    result = {"ended_at": now, "score1": 13, "score2": 9, "map_name": "Mirage"}
    starter_account = starter or table.bia
    second_account = second or table.caio
    match = Match.objects.create(
        community=table.community,
        started_by=starter_account,
        started_by_member_id=handle(table.community.pk, starter_account),
        **(result if finished else {}),
    )
    # O time 2 entra primeiro: a resposta tem de ordenar, e não repetir a ordem do banco.
    MatchPlayer.objects.create(
        match=match,
        account=second_account,
        team=2,
        member_id=handle(table.community.pk, second_account),
    )
    MatchPlayer.objects.create(
        match=match,
        account=table.bia,
        team=1,
        member_id=handle(table.community.pk, table.bia),
    )
    if age:
        Match.objects.filter(pk=match.pk).update(started_at=now - timedelta(minutes=age))
    return match


def state(match: Match) -> tuple[bool, str, int | None, int | None]:
    match.refresh_from_db()
    return match.ended_at is not None, match.map_name, match.score1, match.score2


OPEN = (False, "", None, None)


def row(match: Match) -> dict[str, object]:
    return dict(Match.objects.filter(pk=match.pk).values().get())


def finished_neighbor(table: Table) -> Match:
    """Outra partida encerrada da mesma comunidade: nenhuma escrita pode alcançá-la."""
    match = stored(table, finished=True, age=10)
    day_ago = timezone.now() - timedelta(days=1)
    Match.objects.filter(pk=match.pk).update(
        ended_at=day_ago, score1=16, score2=14, map_name="Inferno"
    )
    return match


def history_page(
    client: APIClient, community_id: object, cursor: str | None = None
) -> tuple[list[dict[str, object]], str | None]:
    params = {"cursor": cursor} if cursor is not None else {}
    response = client.get(history_url(community_id), params)
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"matches", "next_cursor"}
    matches: list[dict[str, object]] = body["matches"]
    next_cursor: str | None = body["next_cursor"]
    return matches, next_cursor


def history(client: APIClient, table: Table) -> list[dict[str, object]]:
    matches, _ = history_page(client, table.community.pk)
    return matches


def cursor_token(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode()).rstrip(b"=").decode()


CANONICAL_CURSOR_TEXT = "2026-12-24T12:00:00+00:00|00000000-0000-0000-0000-0000000000ab"


def token_with_junk(text: str) -> str:
    token = cursor_token(text)
    return token[:5] + "*" + token[5:]


def lineup(match: dict[str, object]) -> set[tuple[str, int]]:
    players: list[dict[str, object]] = match["players"]  # type: ignore[assignment]
    return {(str(p["member_id"]), int(str(p["team"]))) for p in players}


def expected_lineup(table: Table) -> set[tuple[str, int]]:
    return {
        (str(handle(table.community.pk, table.bia)), 1),
        (str(handle(table.community.pk, table.caio)), 2),
    }


# --- iniciar ---


@pytest.mark.parametrize("who", ["bia", "ana"], ids=["quem abriu", "dona sem time"])
def test_starting_copies_the_two_teams(table: Table, client_for: ClientFor, who: str) -> None:
    starter = getattr(table, who)

    response = client_for(starter).post(start_url(table.lobby.pk))

    assert response.status_code == 201
    body = response.json()
    assert set(body) == FIELDS
    assert (body["community_id"], body["started_by"]) == (
        str(table.community.pk),
        str(handle(table.community.pk, starter)),
    )
    assert (body["ended_at"], body["map"], body["score1"], body["score2"]) == (None, "", None, None)
    assert body["source"] == "manual"
    assert body["started_by_active"] is True
    assert [set(p) for p in body["players"]] == [{"member_id", "team"}] * 2
    assert lineup(body) == expected_lineup(table)
    assert str(Match.objects.get().pk) == body["id"]
    # O lobby continua como estava.
    assert LobbySeat.objects.filter(lobby=table.lobby).count() == 3


@pytest.mark.django_db(transaction=True)
def test_the_start_response_keeps_its_players_when_cancelled_right_after(
    make_account: MakeAccount,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = Table(make_account)
    teams_of(table)
    threads: list[threading.Thread] = []
    outcomes: list[list[str]] = []
    original_get_players = MatchSerializer.get_players

    def reading(serializer: MatchSerializer, match: Match) -> list[object]:
        # O concorrente entra no instante em que a resposta vai ler os jogadores.
        thread, outcome = concurrency.start_competing(
            lambda: services.cancel_match(table.ana, match.pk),
            refusals=(services.MatchNotFound,),
        )
        threads.append(thread)
        outcomes.append(outcome)
        return original_get_players(serializer, match)

    monkeypatch.setattr(MatchSerializer, "get_players", reading)
    try:
        response = client_for(table.bia).post(start_url(table.lobby.pk))
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert response.status_code == 201
    body = response.json()
    assert set(body) == FIELDS
    assert lineup(body) == expected_lineup(table)
    assert all(not thread.is_alive() for thread in threads)
    # O cancelamento chegou antes do commit: a partida ainda não existe para ele.
    assert outcomes == [["MatchNotFound"]]
    assert Match.objects.filter(pk=uuid.UUID(body["id"])).exists()


@pytest.mark.parametrize(
    ("bia", "caio"),
    [(None, None), (1, None), (None, 2), (1, 1), (2, 2)],
    ids=["ninguém", "só o 1", "só o 2", "todos no 1", "todos no 2"],
)
def test_both_teams_need_someone(
    table: Table, client_for: ClientFor, bia: int | None, caio: int | None
) -> None:
    put_in(table.lobby, table.bia, bia)
    put_in(table.lobby, table.caio, caio)

    response = client_for(table.bia).post(start_url(table.lobby.pk))

    assert answer(response) == (409, {"code": "teams_not_ready"})
    assert not Match.objects.exists()


@pytest.mark.parametrize("closing", ["result", "cancel"])
def test_only_one_match_is_open_at_a_time(
    table: Table, client_for: ClientFor, closing: str
) -> None:
    client = client_for(table.bia)
    first = client.post(start_url(table.lobby.pk))
    assert first.status_code == 201

    again = client.post(start_url(table.lobby.pk))

    assert answer(again) == (409, {"code": "match_in_progress"})
    assert Match.objects.count() == 1
    match_id = first.json()["id"]
    if closing == "result":
        assert client.put(result_url(match_id), SCORE, format="json").status_code == 200
    else:
        assert client.post(cancel_url(match_id)).status_code == 204
    assert client.post(start_url(table.lobby.pk)).status_code == 201


def test_an_open_match_does_not_hold_another_community(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    stored(table)
    dani, eva = make_account("dani"), make_account("eva")
    community = community_of(dani, eva, name="Do Dani")
    lobby = lobbies.create_lobby(dani, community.pk)
    lobbies.join(eva, lobby.pk)
    put_in(lobby, dani, 1)
    put_in(lobby, eva, 2)

    response = client_for(dani).post(start_url(lobby.pk))

    assert response.status_code == 201
    assert lineup(response.json()) == {
        (str(handle(community.pk, dani)), 1),
        (str(handle(community.pk, eva)), 2),
    }


def test_another_member_cannot_start(table: Table, client_for: ClientFor) -> None:
    response = client_for(table.caio).post(start_url(table.lobby.pk))

    assert answer(response) == FORBIDDEN
    assert not Match.objects.exists()


@pytest.mark.parametrize("who", ["stranger", "owner of another"])
def test_who_is_not_a_member_finds_nothing(
    table: Table, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    match = stored(table)
    outro = make_account("outro")
    matches = [match]
    if who == "owner of another":
        own = communities.create_community(outro, "Do outro").community
        # A menor chave possível: é a que uma busca sem o filtro da partida acharia.
        matches.append(
            Match.objects.create(
                pk=uuid.UUID(int=1),
                community=own,
                started_by=outro,
                started_by_member_id=uuid.uuid4(),
            )
        )
    client = client_for(outro)

    for community_id, lobby_id, match_id in (
        (table.community.pk, table.lobby.pk, match.pk),
        (uuid.uuid4(), uuid.uuid4(), uuid.uuid4()),
    ):
        assert answer(client.get(history_url(community_id))) == NOT_FOUND
        assert answer(client.post(start_url(lobby_id))) == NOT_FOUND
        assert answer(client.put(result_url(match_id), SCORE, format="json")) == NOT_FOUND
        assert answer(client.post(cancel_url(match_id))) == NOT_FOUND

    assert [state(m) for m in matches] == [OPEN] * len(matches)


def test_anonymous_and_missing_csrf_change_nothing(table: Table) -> None:
    match = stored(table)
    anonymous = APIClient()
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(table.bia)

    for client, code in ((anonymous, "not_authenticated"), (no_token, "permission_denied")):
        responses = [
            client.post(start_url(table.lobby.pk)),
            client.put(result_url(match.pk), SCORE, format="json"),
            client.post(cancel_url(match.pk)),
            client.delete(match_url(match.pk)),
        ]

        assert [answer(r) for r in responses] == [(403, {"code": code})] * 4

    assert answer(anonymous.get(history_url(table.community.pk))) == (
        403,
        {"code": "not_authenticated"},
    )
    assert state(match) == OPEN
    assert Match.objects.count() == 1


# --- o histórico ---


def test_every_member_sees_the_history_newest_first(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    old = stored(table, finished=True, second=table.ana, age=10)
    new = stored(table)
    late = make_account("tarde")
    Membership.objects.create(
        community=table.community, account=late, role=Role.MEMBER, member_id=uuid.uuid4()
    )

    matches = history(client_for(late), table)

    assert [m["id"] for m in matches] == [str(new.pk), str(old.pk)]
    assert [set(m) for m in matches] == [FIELDS] * 2
    assert [(m["map"], m["score1"], m["score2"]) for m in matches] == [
        ("", None, None),
        ("Mirage", 13, 9),
    ]
    assert matches[1]["ended_at"] is not None
    # Cada partida com os seus jogadores, o time 1 primeiro.
    assert [[(p["member_id"], p["team"]) for p in m["players"]] for m in matches] == [  # type: ignore[attr-defined]
        [
            (str(handle(table.community.pk, table.bia)), 1),
            (str(handle(table.community.pk, table.caio)), 2),
        ],
        [
            (str(handle(table.community.pk, table.bia)), 1),
            (str(handle(table.community.pk, table.ana)), 2),
        ],
    ]


def test_the_history_is_only_of_this_community(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    mine = stored(table)
    dani = make_account("dani")
    community = community_of(dani, name="Do Dani")
    Match.objects.create(community=community, started_by=dani, started_by_member_id=uuid.uuid4())

    assert [m["id"] for m in history(client_for(table.bia), table)] == [str(mine.pk)]


@pytest.mark.parametrize(("finished", "has_next"), [(48, False), (49, False), (50, True)])
def test_the_history_page_keeps_fifty_with_the_open_one(
    table: Table, client_for: ClientFor, finished: int, has_next: bool
) -> None:
    oldest = stored(table, finished=True, age=1000)
    for n in range(finished - 1):
        stored(table, finished=True, age=999 - n)
    open_match = stored(table)
    client = client_for(table.bia)

    first, cursor = history_page(client, table.community.pk)

    ids = [m["id"] for m in first]
    assert len(ids) == min(finished + 1, 50)
    assert ids[0] == str(open_match.pk)
    assert (str(oldest.pk) in ids) is not has_next
    assert (cursor is not None) is has_next
    if cursor is not None:
        rest, end = history_page(client, table.community.pk, cursor)
        assert [m["id"] for m in rest] == [str(oldest.pk)]
        assert end is None


def test_the_history_asks_the_same_number_of_queries_for_any_size(
    table: Table, client_for: ClientFor
) -> None:
    client = client_for(table.bia)
    stored(table)
    with CaptureQueriesContext(connection) as one:
        assert len(history(client, table)) == 1
    for n in range(4):
        stored(table, finished=True, age=n + 1)

    with CaptureQueriesContext(connection) as five:
        assert len(history(client, table)) == 5

    assert len(five) == len(one)


@pytest.mark.django_db(transaction=True)
def test_the_history_page_keeps_its_players_when_the_match_is_deleted_during_the_read(
    table: Table, client_for: ClientFor
) -> None:
    match = stored(table, finished=True)
    errors: list[Exception] = []
    deleted = False

    def deleting() -> None:
        try:
            services.delete_match(table.ana, match.pk)
        except Exception as error:
            errors.append(error)
        finally:
            connection.close()

    def delete_after_the_match_query(
        execute: Callable[..., object],
        sql: str,
        params: Sequence[object] | None,
        many: bool,
        context: object,
    ) -> object:
        nonlocal deleted
        result = execute(sql, params, many, context)
        if not deleted and sql.startswith("SELECT") and 'FROM "matches_match"' in sql:
            deleted = True
            thread = threading.Thread(target=deleting)
            thread.start()
            thread.join(timeout=10)
            assert not thread.is_alive()
        return result

    with connection.execute_wrapper(delete_after_the_match_query):
        response = client_for(table.bia).get(history_url(table.community.pk))

    assert errors == []
    assert response.status_code == 200
    [listed] = response.json()["matches"]
    assert lineup(listed) == expected_lineup(table)
    assert not Match.objects.filter(pk=match.pk).exists()


@pytest.mark.parametrize("change", ["moved", "left the lobby", "closed", "removed", "banned"])
def test_the_history_does_not_change_with_what_happens_later(
    table: Table, client_for: ClientFor, change: str
) -> None:
    assert client_for(table.bia).post(start_url(table.lobby.pk)).status_code == 201

    if change == "moved":
        put_in(table.lobby, table.caio, 1)
    elif change == "left the lobby":
        lobbies.leave(table.caio, table.lobby.pk)
    elif change == "closed":
        lobbies.close(table.bia, table.lobby.pk)
    elif change == "removed":
        communities.remove_member(
            table.ana, table.community.pk, handle(table.community.pk, table.caio)
        )
    else:
        communities.ban(table.ana, table.community.pk, handle(table.community.pk, table.caio))

    [match] = history(client_for(table.bia), table)
    assert lineup(match) == expected_lineup(table)
    assert match["started_by"] == str(handle(table.community.pk, table.bia))


def test_a_match_without_players_is_listed_with_an_empty_player_list(
    table: Table, client_for: ClientFor
) -> None:
    match = Match.objects.create(
        community=table.community,
        started_by=table.bia,
        started_by_member_id=handle(table.community.pk, table.bia),
    )

    [listed] = history(client_for(table.bia), table)

    assert listed["id"] == str(match.pk)
    assert listed["players"] == []


def test_players_in_the_same_team_come_in_member_id_order(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    first, second = make_account("um"), make_account("dois")
    by_account = sorted((first, second), key=lambda account: str(account.pk))
    # O menor account_id recebe o maior member_id: as duas ordens divergem.
    small, large = uuid.UUID(int=1), uuid.UUID(int=2)
    Membership.objects.create(
        community=table.community, account=by_account[0], role=Role.MEMBER, member_id=large
    )
    Membership.objects.create(
        community=table.community, account=by_account[1], role=Role.MEMBER, member_id=small
    )
    match = Match.objects.create(
        community=table.community,
        started_by=table.bia,
        started_by_member_id=handle(table.community.pk, table.bia),
    )
    MatchPlayer.objects.create(match=match, account=by_account[0], member_id=large, team=1)
    MatchPlayer.objects.create(match=match, account=by_account[1], member_id=small, team=1)

    response = client_for(table.bia).get(history_url(table.community.pk))

    [listed] = response.json()["matches"]
    assert [(p["member_id"], p["team"]) for p in listed["players"]] == [
        (str(small), 1),
        (str(large), 1),
    ]


def test_a_member_who_left_and_came_back_keeps_the_same_history_handle(
    table: Table, client_for: ClientFor
) -> None:
    original = handle(table.community.pk, table.bia)
    started = client_for(table.bia).post(start_url(table.lobby.pk))
    assert started.status_code == 201
    match_id = str(started.json()["id"])
    assert client_for(table.bia).put(result_url(match_id), SCORE, format="json").status_code == 200
    communities.remove_member(table.ana, table.community.pk, original)
    owner = Membership.objects.get(community=table.community, role=Role.OWNER)
    _, code = communities.create_invite(owner, 10, 7)
    communities.redeem_invite(table.bia, code)

    body: dict[str, list[dict[str, object]]] = (
        client_for(table.bia).get(history_url(table.community.pk)).json()
    )
    [match] = body["matches"]
    players: list[dict[str, object]] = match["players"]  # type: ignore[assignment]

    assert match["started_by"] == str(original)
    assert str(original) in {p["member_id"] for p in players}
    assert handle(table.community.pk, table.bia) == original


def test_an_empty_history_has_no_cursor(table: Table, client_for: ClientFor) -> None:
    response = client_for(table.bia).get(history_url(table.community.pk))

    assert answer(response) == (200, {"matches": [], "next_cursor": None})


def test_the_history_walks_every_page_without_repeating_matches(
    table: Table, client_for: ClientFor
) -> None:
    created = [stored(table, finished=True, age=age) for age in range(120, 0, -1)]
    expected = [str(m.pk) for m in reversed(created)]
    client = client_for(table.bia)

    pages: list[list[object]] = []
    cursor: str | None = None
    while True:
        page, cursor = history_page(client, table.community.pk, cursor)
        pages.append([m["id"] for m in page])
        if cursor is None:
            break
        assert len(pages) < 10

    assert [len(page) for page in pages] == [50, 50, 20]
    assert [match_id for page in pages for match_id in page] == expected
    assert len(set(expected)) == 120


def test_a_new_match_between_pages_does_not_shift_the_next_page(
    table: Table, client_for: ClientFor
) -> None:
    created = [stored(table, finished=True, age=age) for age in range(60, 0, -1)]
    expected = [str(m.pk) for m in reversed(created)]
    client = client_for(table.bia)
    first, cursor = history_page(client, table.community.pk)
    assert [m["id"] for m in first] == expected[:50]
    assert cursor is not None

    stored(table, finished=True)

    rest, end = history_page(client, table.community.pk, cursor)
    assert [m["id"] for m in rest] == expected[50:]
    assert end is None


def test_a_deleted_cursor_match_and_an_older_one_do_not_break_the_next_page(
    table: Table, client_for: ClientFor
) -> None:
    created = [stored(table, finished=True, age=age) for age in range(60, 0, -1)]
    expected = [str(m.pk) for m in reversed(created)]
    client = client_for(table.ana)
    first, cursor = history_page(client, table.community.pk)
    assert [m["id"] for m in first] == expected[:50]
    assert cursor is not None

    # A última da página 1 (a do cursor) e uma da página 2.
    assert client.delete(match_url(created[10].pk)).status_code == 204
    assert client.delete(match_url(created[5].pk)).status_code == 204

    rest, end = history_page(client, table.community.pk, cursor)
    expected_rest = [pk for index, pk in enumerate(expected) if index >= 50 and index != 54]
    assert [m["id"] for m in rest] == expected_rest
    assert end is None


def test_a_tie_in_started_at_is_broken_by_id_and_the_cursor_walks_it(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_SIZE", 2)
    matches = [stored(table, finished=True, age=5) for _ in range(5)]
    same = timezone.now() - timedelta(minutes=5)
    Match.objects.filter(pk__in=[m.pk for m in matches]).update(started_at=same)
    expected = [str(m.pk) for m in sorted(matches, key=lambda m: m.pk, reverse=True)]
    client = client_for(table.bia)

    first, cursor = history_page(client, table.community.pk)
    assert [m["id"] for m in first] == expected[:2]
    assert cursor is not None
    second, cursor = history_page(client, table.community.pk, cursor)
    assert [m["id"] for m in second] == expected[2:4]
    assert cursor is not None
    third, end = history_page(client, table.community.pk, cursor)
    assert [m["id"] for m in third] == expected[4:]
    assert end is None


@pytest.mark.parametrize(
    "cursor",
    [
        "",
        "abc",
        "nao*base64",
        cursor_token("sem-separador"),
        cursor_token("nao-data|00000000-0000-0000-0000-000000000000"),
        cursor_token("2026-12-24T12:00:00|00000000-0000-0000-0000-000000000000"),
        cursor_token("2026-12-24T12:00:00+00:00|nao-uuid"),
        cursor_token("0001-01-01T00:00:00+04:00|00000000-0000-0000-0000-000000000000"),
        cursor_token("9999-12-31T23:59:59-14:00|00000000-0000-0000-0000-000000000000"),
        cursor_token("2026-12-24T12:00:00+00:00|00000000-0000-0000-0000-0000000000AB"),
        cursor_token("2026-12-24T12:00:00+00:00|000000000000000000000000000000ab"),
        cursor_token("2026-12-24T12:00:00+00:00|{00000000-0000-0000-0000-0000000000ab}"),
        cursor_token("2026-12-24 12:00:00+00:00|00000000-0000-0000-0000-0000000000ab"),
        cursor_token("2026-12-24T12:00:00Z|00000000-0000-0000-0000-0000000000ab"),
        cursor_token("2026-12-24T12:00:00-03:00|00000000-0000-0000-0000-0000000000ab"),
        base64.urlsafe_b64encode(CANONICAL_CURSOR_TEXT.encode()).decode(),
        token_with_junk(CANONICAL_CURSOR_TEXT),
        base64.urlsafe_b64encode(b"\xff\xfe").decode(),
        "a" * 201,
    ],
)
def test_an_invalid_cursor_is_a_bad_request(
    table: Table, client_for: ClientFor, cursor: str
) -> None:
    stored(table, finished=True)

    response = client_for(table.bia).get(history_url(table.community.pk), {"cursor": cursor})

    assert answer(response) == (400, {"code": "invalid_request"})


def test_a_cursor_older_than_all_matches_returns_an_empty_page(
    table: Table, client_for: ClientFor
) -> None:
    stored(table, finished=True)
    old = cursor_token("2000-01-01T00:00:00+00:00|00000000-0000-0000-0000-000000000000")

    response = client_for(table.bia).get(history_url(table.community.pk), {"cursor": old})

    assert answer(response) == (200, {"matches": [], "next_cursor": None})


def test_a_valid_cursor_longer_than_the_limit_is_refused(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_CURSOR_MAX_LENGTH", 20)
    stored(table, finished=True)
    old = cursor_token("2000-01-01T00:00:00+00:00|00000000-0000-0000-0000-000000000000")

    response = client_for(table.bia).get(history_url(table.community.pk), {"cursor": old})

    assert answer(response) == (400, {"code": "invalid_request"})


def test_a_cursor_from_another_community_only_walks_this_community(
    table: Table, make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_SIZE", 1)
    newest = stored(table, finished=True, age=1)
    stored(table, finished=True, age=3)
    dani = make_account("dani")
    other = community_of(dani, name="Do Dani")
    far = Match.objects.create(
        community=other,
        started_by=dani,
        ended_at=timezone.now(),
        score1=1,
        score2=0,
        map_name="Nuke",
        started_by_member_id=uuid.uuid4(),
    )
    Match.objects.filter(pk=far.pk).update(started_at=timezone.now() - timedelta(minutes=2))

    first, cursor = history_page(client_for(table.bia), table.community.pk)
    assert [m["id"] for m in first] == [str(newest.pk)]
    assert cursor is not None
    listed, end = history_page(client_for(dani), other.pk, cursor)

    assert [m["id"] for m in listed] == [str(far.pk)]
    assert end is None


def test_a_non_member_with_a_broken_cursor_gets_not_found(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    outro = make_account("outro")

    response = client_for(outro).get(history_url(table.community.pk), {"cursor": "quebrado"})

    assert answer(response) == NOT_FOUND


def test_a_cursor_page_asks_the_same_number_of_queries(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_SIZE", 1)
    stored(table, finished=True, age=2)
    stored(table, finished=True, age=1)
    client = client_for(table.bia)

    with CaptureQueriesContext(connection) as first:
        response = client.get(history_url(table.community.pk))
    cursor = response.json()["next_cursor"]
    assert cursor is not None
    with CaptureQueriesContext(connection) as second:
        assert client.get(history_url(table.community.pk), {"cursor": cursor}).status_code == 200

    assert len(second) == len(first)


# --- resultado ---


@pytest.mark.parametrize("who", ["bia", "ana"], ids=["quem iniciou", "dona"])
def test_who_started_or_owns_records_the_result(
    table: Table, client_for: ClientFor, who: str
) -> None:
    neighbor = finished_neighbor(table)
    before = row(neighbor)
    match = stored(table)

    response = client_for(getattr(table, who)).put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == FIELDS
    assert (body["map"], body["score1"], body["score2"]) == ("Mirage", 13, 9)
    assert body["ended_at"] is not None
    assert lineup(body) == expected_lineup(table)
    assert state(match) == (True, "Mirage", 13, 9)
    assert row(neighbor) == before


@pytest.mark.django_db(transaction=True)
def test_the_result_response_keeps_its_players_when_deleted_right_after(
    table: Table,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    opened = stored(table)
    threads: list[threading.Thread] = []
    outcomes: list[list[str]] = []
    original_get_players = MatchSerializer.get_players

    def reading(serializer: MatchSerializer, match: Match) -> list[object]:
        # O concorrente entra no instante em que a resposta vai ler os jogadores.
        thread, outcome = concurrency.start_competing(
            lambda: services.delete_match(table.ana, match.pk),
            refusals=(services.MatchNotFound,),
        )
        threads.append(thread)
        outcomes.append(outcome)
        return original_get_players(serializer, match)

    monkeypatch.setattr(MatchSerializer, "get_players", reading)
    try:
        response = client_for(table.ana).put(result_url(opened.pk), SCORE, format="json")
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == FIELDS
    assert lineup(body) == expected_lineup(table)
    assert all(not thread.is_alive() for thread in threads)
    # A dona apaga depois do registro: a resposta já leu os jogadores.
    assert outcomes == [["ok"]]
    assert not Match.objects.filter(pk=opened.pk).exists()


@pytest.mark.parametrize(
    ("score1", "score2", "name"), [(0, 99, "a"), (99, 0, "x" * 32), (12, 12, "de_nuke")]
)
def test_the_limits_of_a_result_are_accepted(
    table: Table, client_for: ClientFor, score1: int, score2: int, name: str
) -> None:
    match = stored(table)
    body = {"score1": score1, "score2": score2, "map": name}

    response = client_for(table.bia).put(result_url(match.pk), body, format="json")

    assert response.status_code == 200
    assert state(match) == (True, name, score1, score2)


@pytest.mark.parametrize(
    "change",
    [
        {"score1": -1},
        {"score1": 100},
        {"score2": -1},
        {"score2": 100},
        {"score1": "a"},
        {"score1": True},
        {"score1": None},
        {"map": ""},
        {"map": "   "},
        {"map": "x" * 33},
        {"map": None},
    ],
)
def test_a_wrong_result_is_refused(
    table: Table, client_for: ClientFor, change: dict[str, object]
) -> None:
    match = stored(table)

    response = client_for(table.bia).put(result_url(match.pk), SCORE | change, format="json")

    assert answer(response) == (400, {"code": "invalid_request"})
    assert state(match) == OPEN


@pytest.mark.parametrize("missing", ["score1", "score2", "map"])
def test_a_result_needs_the_three_fields(table: Table, client_for: ClientFor, missing: str) -> None:
    match = stored(table)
    body = {key: value for key, value in SCORE.items() if key != missing}

    response = client_for(table.bia).put(result_url(match.pk), body, format="json")

    assert answer(response) == (400, {"code": "invalid_request"})
    assert state(match) == OPEN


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
def test_a_map_with_control_format_or_separator_character_is_refused(
    table: Table, client_for: ClientFor, name: str
) -> None:
    match = stored(table)

    response = client_for(table.bia).put(result_url(match.pk), SCORE | {"map": name}, format="json")

    assert answer(response) == (400, {"code": "invalid_request"})
    assert state(match) == OPEN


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
def test_a_map_without_a_visible_character_is_refused(
    table: Table, client_for: ClientFor, name: str
) -> None:
    match = stored(table)

    response = client_for(table.bia).put(result_url(match.pk), SCORE | {"map": name}, format="json")

    assert answer(response) == (400, {"code": "invalid_request"})
    assert state(match) == OPEN


@pytest.mark.parametrize("name", ["Mirage\u3164", "\u3164Mirage"], ids=["no fim", "no começo"])
def test_a_visible_map_may_contain_an_invisible_filler(
    table: Table, client_for: ClientFor, name: str
) -> None:
    match = stored(table)

    response = client_for(table.bia).put(result_url(match.pk), SCORE | {"map": name}, format="json")

    assert response.status_code == 200
    assert state(match) == (True, name, 13, 9)


@pytest.mark.parametrize(
    "name", ["42", "---", "\U0001f680"], ids=["número", "pontuação", "símbolo"]
)
def test_a_map_with_numbers_punctuation_or_symbol_is_accepted(
    table: Table, client_for: ClientFor, name: str
) -> None:
    match = stored(table)

    response = client_for(table.bia).put(result_url(match.pk), SCORE | {"map": name}, format="json")

    assert response.status_code == 200
    assert state(match) == (True, name, 13, 9)


def test_another_member_cannot_record_or_cancel(table: Table, client_for: ClientFor) -> None:
    match = stored(table)
    # Ser dono de outra comunidade não dá nada nesta.
    communities.create_community(table.caio, "Do Caio")
    client = client_for(table.caio)

    assert answer(client.put(result_url(match.pk), SCORE, format="json")) == FORBIDDEN
    assert answer(client.post(cancel_url(match.pk))) == FORBIDDEN
    assert state(match) == OPEN


def test_opening_the_lobby_is_not_starting_the_match(table: Table, client_for: ClientFor) -> None:
    match = stored(table, starter=table.ana)
    client = client_for(table.bia)

    assert answer(client.put(result_url(match.pk), SCORE, format="json")) == FORBIDDEN
    assert answer(client.post(cancel_url(match.pk))) == FORBIDDEN
    assert state(match) == OPEN


def test_only_the_owner_corrects_a_recorded_result(table: Table, client_for: ClientFor) -> None:
    neighbor = finished_neighbor(table)
    before = row(neighbor)
    match = stored(table)
    communities.create_community(table.bia, "Da Bia")
    starter, owner = client_for(table.bia), client_for(table.ana)
    assert starter.put(result_url(match.pk), SCORE, format="json").status_code == 200
    ended = Match.objects.get(pk=match.pk).ended_at
    other = {"score1": 9, "score2": 13, "map": "Nuke"}

    assert answer(starter.put(result_url(match.pk), other, format="json")) == FORBIDDEN
    assert state(match) == (True, "Mirage", 13, 9)
    assert owner.put(result_url(match.pk), other, format="json").status_code == 200

    assert state(match) == (True, "Nuke", 9, 13)
    # A hora é a do primeiro registro.
    assert match.ended_at == ended
    assert row(neighbor) == before


def test_who_started_and_left_the_community_loses_the_match(
    table: Table, client_for: ClientFor
) -> None:
    match = stored(table)
    communities.leave(table.bia, table.community.pk)

    response = client_for(table.bia).put(result_url(match.pk), SCORE, format="json")

    assert answer(response) == NOT_FOUND
    assert client_for(table.ana).post(cancel_url(match.pk)).status_code == 204


@pytest.mark.parametrize("how", ["left", "removed", "banned"])
def test_who_started_and_came_back_loses_the_match_again(
    table: Table, client_for: ClientFor, how: str
) -> None:
    match = stored(table)
    original = depart_and_return(table, how)

    bia = client_for(table.bia)
    assert answer(bia.put(result_url(match.pk), SCORE, format="json")) == FORBIDDEN
    assert answer(bia.post(cancel_url(match.pk))) == FORBIDDEN
    assert state(match) == OPEN
    [listed] = history(client_for(table.ana), table)
    assert (listed["started_by"], listed["started_by_active"]) == (str(original), False)
    assert client_for(table.ana).post(cancel_url(match.pk)).status_code == 204


def test_the_owner_recording_the_result_of_a_returned_starter_sees_the_inactive_flag(
    table: Table, client_for: ClientFor
) -> None:
    match = stored(table)
    depart_and_return(table, "removed")

    response = client_for(table.ana).put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    assert response.json()["started_by_active"] is False
    assert state(match) == (True, "Mirage", 13, 9)


def test_who_came_back_manages_a_match_started_after_the_return(
    table: Table, client_for: ClientFor
) -> None:
    depart_and_return(table, "removed")
    match = stored(table)

    response = client_for(table.bia).put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    assert response.json()["started_by_active"] is True
    assert state(match) == (True, "Mirage", 13, 9)
    [listed] = history(client_for(table.bia), table)
    assert listed["started_by_active"] is True


def test_who_came_back_starts_a_match_in_a_new_lobby(table: Table, client_for: ClientFor) -> None:
    lobbies.close(table.ana, table.lobby.pk)
    depart_and_return(table, "removed")
    bia = client_for(table.bia)
    opened = bia.post(f"/api/communities/{table.community.pk}/lobbies/")
    assert opened.status_code == 201
    lobby_id = opened.json()["id"]
    assert client_for(table.caio).post(f"/api/lobbies/{lobby_id}/join/").status_code == 200
    assert bia.post(f"/api/lobbies/{lobby_id}/teams/shuffle/").status_code == 200

    response = bia.post(start_url(lobby_id))

    assert response.status_code == 201
    body = response.json()
    assert body["started_by"] == str(handle(table.community.pk, table.bia))
    assert body["started_by_active"] is True


def test_an_old_membership_in_another_community_does_not_mark_the_history_active(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    match = stored(table)
    outro = make_account("outro")
    other = community_of(outro, table.bia, name="Outra")
    Membership.objects.filter(community=other, account=table.bia).update(
        joined_at=match.started_at - timedelta(minutes=5)
    )
    depart_and_return(table, "removed")

    [listed] = history(client_for(table.ana), table)

    assert listed["started_by_active"] is False


def test_the_starter_is_active_when_the_membership_started_in_the_same_instant(
    table: Table, client_for: ClientFor
) -> None:
    match = stored(table)
    Membership.objects.filter(community=table.community, account=table.bia).update(
        joined_at=match.started_at
    )

    [listed] = history(client_for(table.ana), table)

    assert listed["started_by_active"] is True


# --- cancelar ---


@pytest.mark.parametrize("who", ["bia", "ana"], ids=["quem iniciou", "dona"])
def test_who_started_or_owns_cancels_an_open_match(
    table: Table, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    outro = make_account("outro")
    far_community = communities.create_community(outro, "Do outro").community
    far = Match.objects.create(
        community=far_community, started_by=outro, started_by_member_id=uuid.uuid4()
    )
    other = stored(table, finished=True, age=5)
    match = stored(table)
    client = client_for(getattr(table, who))

    response = client.post(cancel_url(match.pk))

    assert response.status_code == 204
    assert set(Match.objects.values_list("pk", flat=True)) == {other.pk, far.pk}
    assert MatchPlayer.objects.count() == 2
    assert client.post(cancel_url(match.pk)).status_code == 404


@pytest.mark.parametrize("who", ["bia", "ana"], ids=["quem iniciou", "dona"])
def test_a_finished_match_is_not_cancelled(table: Table, client_for: ClientFor, who: str) -> None:
    match = stored(table, finished=True)

    response = client_for(getattr(table, who)).post(cancel_url(match.pk))

    assert answer(response) == FINISHED
    assert Match.objects.filter(pk=match.pk).exists()


# --- apagar ---


def test_the_owner_deletes_a_finished_match(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    outro = make_account("outro")
    far_community = communities.create_community(outro, "Do outro").community
    far = Match.objects.create(
        community=far_community,
        started_by=outro,
        ended_at=timezone.now(),
        score1=1,
        score2=0,
        map_name="Nuke",
        started_by_member_id=uuid.uuid4(),
    )
    neighbor = finished_neighbor(table)
    doomed = stored(table, finished=True)
    # Limpar o histórico não mexe na partida em andamento.
    running = stored(table)

    response = client_for(table.ana).delete(match_url(doomed.pk))

    assert answer(response) == (204, None)
    assert set(Match.objects.values_list("pk", flat=True)) == {neighbor.pk, running.pk, far.pk}
    assert not MatchPlayer.objects.filter(match_id=doomed.pk).exists()
    assert MatchPlayer.objects.count() == 4


def test_deleting_without_the_csrf_token_changes_nothing(table: Table) -> None:
    """A dona e uma partida encerrada: só a falta do token pode recusar."""
    match = stored(table, finished=True)
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(table.ana)

    assert answer(no_token.delete(match_url(match.pk))) == FORBIDDEN
    assert Match.objects.filter(pk=match.pk).exists()


@pytest.mark.parametrize("who", ["bia", "caio"], ids=["quem iniciou", "membro"])
def test_only_the_owner_deletes(table: Table, client_for: ClientFor, who: str) -> None:
    match = stored(table, finished=True)
    account = getattr(table, who)
    # Ser dono de outra comunidade não dá nada nesta.
    communities.create_community(account, "Outra")

    assert answer(client_for(account).delete(match_url(match.pk))) == FORBIDDEN
    assert Match.objects.filter(pk=match.pk).exists()


def test_who_cannot_delete_is_not_told_the_match_is_open(
    table: Table, client_for: ClientFor
) -> None:
    match = stored(table)

    assert answer(client_for(table.bia).delete(match_url(match.pk))) == FORBIDDEN
    assert state(match) == OPEN


@pytest.mark.parametrize("who", ["stranger", "owner of another", "left"])
def test_who_is_not_a_member_deletes_nothing(
    table: Table, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    match = stored(table, finished=True)
    if who == "left":
        account = table.bia
        communities.leave(account, table.community.pk)
    else:
        account = make_account("outro")
    if who == "owner of another":
        communities.create_community(account, "Do outro")
    client = client_for(account)

    assert answer(client.delete(match_url(match.pk))) == NOT_FOUND
    assert answer(client.delete(match_url(uuid.uuid4()))) == NOT_FOUND
    assert Match.objects.filter(pk=match.pk).exists()


def test_an_open_match_is_not_deleted(table: Table, client_for: ClientFor) -> None:
    match = stored(table)

    response = client_for(table.ana).delete(match_url(match.pk))

    assert answer(response) == (409, {"code": "match_not_finished"})
    assert state(match) == OPEN


def test_a_deleted_match_is_gone(table: Table, client_for: ClientFor) -> None:
    match = stored(table, finished=True)
    client = client_for(table.ana)

    assert client.delete(match_url(match.pk)).status_code == 204
    assert answer(client.delete(match_url(match.pk))) == NOT_FOUND


def test_deleting_brings_back_what_had_left_the_history(
    table: Table, client_for: ClientFor
) -> None:
    oldest = stored(table, finished=True, age=1000)
    newer = [stored(table, finished=True, age=999 - n) for n in range(50)]
    client = client_for(table.ana)
    before = client.get(history_url(table.community.pk)).json()
    assert before["next_cursor"] is not None
    assert str(oldest.pk) not in [m["id"] for m in before["matches"]]

    assert client.delete(match_url(newer[-1].pk)).status_code == 204

    after = client.get(history_url(table.community.pk)).json()
    assert after["next_cursor"] is None
    assert after["matches"][-1]["id"] == str(oldest.pk)


def test_the_writes_share_thirty_a_minute(table: Table, client_for: ClientFor) -> None:
    client = client_for(table.bia)
    missing = uuid.uuid4()
    for n in range(30):
        calls = [
            lambda: client.post(start_url(missing)),
            lambda: client.put(result_url(missing), SCORE, format="json"),
            lambda: client.post(cancel_url(missing)),
            lambda: client.delete(match_url(missing)),
        ]
        assert calls[n % 4]().status_code == 404

    refused = [
        client.post(start_url(table.lobby.pk)),
        client.put(result_url(missing), SCORE, format="json"),
        client.post(cancel_url(missing)),
        client.delete(match_url(missing)),
    ]

    assert [answer(r) for r in refused] == [(429, {"code": "throttled"})] * 4
    assert client.get(history_url(table.community.pk)).status_code == 200
    assert not Match.objects.exists()


# --- expiração da partida sem resultado (P-25) ---


def age_match(match: Match, seconds: int) -> None:
    """Envelhece o início da partida direto no banco, sem esperar o relógio."""
    Match.objects.filter(pk=match.pk).update(started_at=timezone.now() - timedelta(seconds=seconds))


def test_a_match_inside_the_open_limit_is_still_listed_and_accepts_result(
    table: Table, client_for: ClientFor
) -> None:
    match = stored(table)
    age_match(match, rules.MATCH_OPEN_SECONDS - 60)
    # A dona registra o resultado: envelhecer `started_at` o coloca antes do `joined_at` do
    # pertencimento da Bia, e o pertencimento contínuo (P-32) é outro assunto.
    client = client_for(table.ana)

    listed = history(client, table)
    response = client.put(result_url(match.pk), SCORE, format="json")

    assert [m["id"] for m in listed] == [str(match.pk)]
    assert response.status_code == 200
    assert response.json()["ended_at"] is not None


def test_the_open_boundary_is_the_same_in_history_and_sweep(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    match = stored(table)
    now = timezone.now()
    monkeypatch.setattr(timezone, "now", lambda: now)
    boundary = now - timedelta(seconds=rules.MATCH_OPEN_SECONDS)
    client = client_for(table.ana)

    Match.objects.filter(pk=match.pk).update(started_at=boundary + timedelta(seconds=1))
    assert [m["id"] for m in history(client, table)] == [str(match.pk)]

    Match.objects.filter(pk=match.pk).update(started_at=boundary)
    assert history(client, table) == []
    assert answer(client.put(result_url(match.pk), SCORE, format="json")) == NOT_FOUND
    assert client.post(start_url(table.lobby.pk)).status_code == 201


def test_an_abandoned_match_is_hidden_and_refuses_result_cancel_and_delete(
    table: Table, client_for: ClientFor
) -> None:
    match = stored(table)
    age_match(match, rules.MATCH_OPEN_SECONDS + 60)
    client = client_for(table.ana)

    listed = history(client, table)
    responses = [
        client.put(result_url(match.pk), SCORE, format="json"),
        client.post(cancel_url(match.pk)),
        client.delete(match_url(match.pk)),
    ]

    assert listed == []
    assert [answer(r) for r in responses] == [(404, {"code": "not_found"})] * 3
    assert Match.objects.filter(pk=match.pk).exists()
    assert state(match) == OPEN


def test_starting_a_match_replaces_an_abandoned_one(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    old = stored(table)
    finished = stored(table, finished=True, age=60 * 24 * 30)
    age_match(old, rules.MATCH_OPEN_SECONDS + 60)
    dani = make_account("dani")
    other = community_of(dani, name="Do Dani")
    elsewhere = Match.objects.create(
        community=other, started_by=dani, started_by_member_id=uuid.uuid4()
    )
    age_match(elsewhere, rules.MATCH_OPEN_SECONDS + 60)

    response = client_for(table.bia).post(start_url(table.lobby.pk))

    assert response.status_code == 201
    new_id = uuid.UUID(response.json()["id"])
    assert new_id != old.pk
    assert not Match.objects.filter(pk=old.pk).exists()
    assert not MatchPlayer.objects.filter(match_id=old.pk).exists()
    assert Match.objects.filter(pk=finished.pk).exists()
    assert MatchPlayer.objects.filter(match_id=finished.pk).count() == 2
    assert Match.objects.filter(pk=elsewhere.pk).exists()
    assert set(Match.objects.filter(community=table.community).values_list("pk", flat=True)) == {
        new_id,
        finished.pk,
    }


def test_a_finished_match_never_expires(table: Table, client_for: ClientFor) -> None:
    old = stored(table, finished=True, age=60 * 24 * 30)
    client = client_for(table.ana)

    listed = history(client, table)
    corrected = client.put(
        result_url(old.pk), {"score1": 16, "score2": 14, "map": "Nuke"}, format="json"
    )

    assert [m["id"] for m in listed] == [str(old.pk)]
    assert corrected.status_code == 200
    assert (corrected.json()["score1"], corrected.json()["score2"]) == (16, 14)


def test_starting_from_an_idle_lobby_is_not_found(table: Table, client_for: ClientFor) -> None:
    Lobby.objects.filter(pk=table.lobby.pk).update(
        last_activity_at=timezone.now() - timedelta(seconds=lobby_rules.LOBBY_IDLE_SECONDS + 60)
    )

    response = client_for(table.bia).post(start_url(table.lobby.pk))

    assert answer(response) == NOT_FOUND
    assert not Match.objects.exists()


@pytest.mark.django_db(transaction=True)
def test_two_starts_with_an_abandoned_match_make_one_new_match(
    make_account: MakeAccount,
) -> None:
    for n in range(10):
        ana, bia, caio = (make_account(f"{name}-{n}") for name in ("ana", "bia", "caio"))
        community = community_of(ana, bia, caio)
        lobby = lobbies.create_lobby(bia, community.pk)
        lobbies.join(ana, lobby.pk)
        lobbies.join(caio, lobby.pk)
        put_in(lobby, bia, 1)
        put_in(lobby, caio, 2)
        old = Match.objects.create(
            community=community, started_by=bia, started_by_member_id=handle(community.pk, bia)
        )
        age_match(old, rules.MATCH_OPEN_SECONDS + 60)

        def starting(account: Account, lobby_id: uuid.UUID = lobby.pk) -> Callable[[], object]:
            return lambda: services.start_match(account, lobby_id)

        outcomes = concurrency.run_together(
            starting(bia), starting(ana), refusals=(services.MatchInProgress,)
        )

        assert outcomes == ["MatchInProgress", "ok"]
        assert Match.objects.filter(community=community).count() == 1
        assert not Match.objects.filter(pk=old.pk).exists()


# --- disputas ---


@pytest.mark.django_db(transaction=True)
def test_two_starts_at_once_make_one_match(make_account: MakeAccount) -> None:
    table = Table(make_account)
    teams_of(table)

    def starting(account: Account) -> Callable[[], object]:
        return lambda: services.start_match(account, table.lobby.pk)

    for _ in range(20):
        Match.objects.all().delete()

        outcomes = concurrency.run_together(
            starting(table.bia), starting(table.ana), refusals=(services.MatchInProgress,)
        )

        assert outcomes == ["MatchInProgress", "ok"]
        assert Match.objects.count() == 1


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("change", "refusal"),
    [
        ("demoted", "NotAllowed"),
        ("removed", "LobbyNotFound"),
        ("closed", "LobbyNotFound"),
        ("team emptied", "TeamsNotReady"),
    ],
)
def test_what_changes_while_starting_waits_is_read_again(
    make_account: MakeAccount, change: str, refusal: str
) -> None:
    table = Table(make_account)
    teams_of(table)
    changes: dict[str, Callable[[], object]] = {
        "demoted": lambda: Membership.objects.filter(account=table.ana).update(role=Role.MEMBER),
        "removed": lambda: Membership.objects.filter(account=table.ana).delete(),
        "closed": lambda: Lobby.objects.all().delete(),
        "team emptied": lambda: LobbySeat.objects.filter(membership__account=table.caio).update(
            team=None
        ),
    }

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.start_match(table.ana, table.lobby.pk),
        changes[change],
    )

    assert (waited, outcomes) == (True, [refusal])


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("action", "change", "refusal"),
    [
        ("record", "demoted", "NotAllowed"),
        ("record", "removed", "MatchNotFound"),
        ("record", "cancelled", "MatchNotFound"),
        ("cancel", "demoted", "NotAllowed"),
        ("cancel", "removed", "MatchNotFound"),
        ("cancel", "recorded", "MatchFinished"),
        ("delete", "demoted", "NotAllowed"),
        ("delete", "removed", "MatchNotFound"),
        ("delete", "cancelled", "MatchNotFound"),
    ],
)
def test_what_changes_while_closing_waits_is_read_again(
    make_account: MakeAccount, action: str, change: str, refusal: str
) -> None:
    table = Table(make_account)
    # No apagar, a própria dona iniciou: só a exigência de ser dona, lida depois da trava, a recusa.
    match = stored(
        table, finished=action == "delete", starter=table.ana if action == "delete" else None
    )
    calls: dict[str, Callable[[], object]] = {
        "record": lambda: services.set_result(table.ana, match.pk, 1, 0, "Nuke"),
        "cancel": lambda: services.cancel_match(table.ana, match.pk),
        "delete": lambda: services.delete_match(table.ana, match.pk),
    }
    changes: dict[str, Callable[[], object]] = {
        "demoted": lambda: Membership.objects.filter(account=table.ana).update(role=Role.MEMBER),
        "removed": lambda: Membership.objects.filter(account=table.ana).delete(),
        "cancelled": lambda: Match.objects.all().delete(),
        "recorded": lambda: Match.objects.update(
            ended_at=timezone.now(), score1=13, score2=9, map_name="Mirage"
        ),
    }

    waited, outcomes = behind_the_community_lock(table.community.pk, calls[action], changes[change])

    assert (waited, outcomes) == (True, [refusal])


@pytest.mark.django_db(transaction=True)
def test_who_started_does_not_overwrite_a_result_recorded_while_waiting(
    make_account: MakeAccount,
) -> None:
    table = Table(make_account)
    match = stored(table)

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.set_result(table.bia, match.pk, 0, 1, "Nuke"),
        lambda: Match.objects.update(
            ended_at=timezone.now(), score1=13, score2=9, map_name="Mirage"
        ),
    )

    assert (waited, outcomes) == (True, ["NotAllowed"])
    assert state(match) == (True, "Mirage", 13, 9)


# --- quem não é membro não espera a trava ---


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("action", ["record", "cancel", "delete"])
def test_a_stranger_does_not_wait_for_the_match_lock(
    make_account: MakeAccount, action: str
) -> None:
    table = Table(make_account)
    stranger = make_account("fora")
    # Membro de outra comunidade não pode passar pela pré-checagem por engano.
    community_of(stranger, name="De fora")
    match = stored(table, finished=action == "delete")
    calls: dict[str, Callable[[], object]] = {
        "record": lambda: services.set_result(stranger, match.pk, 13, 9, "Mirage"),
        "cancel": lambda: services.cancel_match(stranger, match.pk),
        "delete": lambda: services.delete_match(stranger, match.pk),
    }

    waited, outcomes = behind_the_community_lock(table.community.pk, calls[action], lambda: None)

    assert (waited, outcomes) == (False, ["MatchNotFound"])


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("how", ["removed", "banned"])
@pytest.mark.parametrize("action", ["record", "cancel", "delete"])
def test_a_former_member_with_the_match_id_does_not_wait(
    make_account: MakeAccount, how: str, action: str
) -> None:
    table = Table(make_account)
    match = stored(table, starter=table.bia, finished=action == "delete")
    if how == "removed":
        communities.remove_member(
            table.ana, table.community.pk, handle(table.community.pk, table.bia)
        )
    else:
        communities.ban(table.ana, table.community.pk, handle(table.community.pk, table.bia))
    assert not Membership.objects.filter(community=table.community, account=table.bia).exists()
    calls: dict[str, Callable[[], object]] = {
        "record": lambda: services.set_result(table.bia, match.pk, 13, 9, "Mirage"),
        "cancel": lambda: services.cancel_match(table.bia, match.pk),
        "delete": lambda: services.delete_match(table.bia, match.pk),
    }

    waited, outcomes = behind_the_community_lock(table.community.pk, calls[action], lambda: None)

    assert (waited, outcomes) == (False, ["MatchNotFound"])


# --- o que o banco garante ---


def refused_by_the_database(write: Callable[[], object]) -> bool:
    try:
        with transaction.atomic():
            write()
    except IntegrityError:
        return True
    return False


def test_the_database_keeps_one_open_match_per_community(table: Table) -> None:
    stored(table, finished=True, age=5)
    stored(table, finished=True, age=4)
    stored(table)

    with pytest.raises(IntegrityError), transaction.atomic():
        Match.objects.create(
            community=table.community, started_by=table.bia, started_by_member_id=uuid.uuid4()
        )


def test_the_database_keeps_a_result_whole(table: Table) -> None:
    match = stored(table)
    one = Match.objects.filter(pk=match.pk)
    now = timezone.now()
    whole = {"ended_at": now, "score1": 13, "score2": 9, "map_name": "Mirage"}
    wrong: dict[str, dict[str, object]] = {
        "sem hora": whole | {"ended_at": None},
        "sem placar 1": whole | {"score1": None},
        "sem placar 2": whole | {"score2": None},
        "sem mapa": whole | {"map_name": ""},
        "placar 1 alto": whole | {"score1": 100},
        "placar 2 alto": whole | {"score2": 100},
        "placar 1 negativo": whole | {"score1": -1},
        "placar 2 negativo": whole | {"score2": -1},
    }

    accepted = [
        name
        for name, values in wrong.items()
        if not refused_by_the_database(partial(one.update, **values))
    ]

    assert accepted == []
    # O mapa pode vir antes do resultado.
    assert one.update(map_name="Mirage") == 1
    assert one.update(**(whole | {"score1": 99, "score2": 0})) == 1


@pytest.mark.parametrize("held_by", ["started", "played"])
def test_an_account_in_the_history_is_not_deleted(
    table: Table, make_account: MakeAccount, held_by: str
) -> None:
    """Apagar a conta não pode levar partidas do histórico dos outros."""
    loose = make_account("solta")
    if held_by == "started":
        stored(table, starter=loose)
    else:
        stored(table, second=loose)

    with pytest.raises(ProtectedError):
        loose.delete()


def test_the_database_keeps_one_place_and_two_teams(table: Table) -> None:
    match = stored(table)
    player = MatchPlayer.objects.filter(match=match, account=table.bia)

    wrong = {
        "a mesma conta duas vezes": lambda: MatchPlayer.objects.create(
            match=match, account=table.bia, team=2, member_id=uuid.uuid4()
        ),
        "time 0": lambda: player.update(team=0),
        "time 3": lambda: player.update(team=3),
    }

    assert [name for name, write in wrong.items() if not refused_by_the_database(write)] == []


# --- teto do histórico ---


def test_the_history_cap_is_five_hundred_finished_matches(
    table: Table, client_for: ClientFor
) -> None:
    now = timezone.now()
    finished = Match.objects.bulk_create(
        [
            Match(
                community=table.community,
                started_by=table.bia,
                ended_at=now,
                score1=13,
                score2=9,
                map_name="Mirage",
                started_by_member_id=uuid.uuid4(),
            )
            for _ in range(500)
        ]
    )
    for index, match in enumerate(finished):
        match.started_at = now - timedelta(days=index + 1)
    Match.objects.bulk_update(finished, ["started_at"])
    oldest = finished[-1]
    match = stored(table)

    response = client_for(table.ana).put(result_url(match.pk), SCORE, format="json")

    assert rules.HISTORY_MAX == 500
    assert response.status_code == 200
    remaining = Match.objects.filter(community=table.community)
    assert remaining.count() == 500
    assert not remaining.filter(pk=oldest.pk).exists()
    assert remaining.filter(pk__in=[m.pk for m in finished[:-1]]).count() == 499
    assert remaining.filter(pk=match.pk, ended_at__isnull=False).exists()


def test_a_history_at_the_cap_keeps_every_match(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 3)
    stored(table, finished=True, age=30)
    stored(table, finished=True, age=20)
    match = stored(table)
    before = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert len(before) == 3

    response = client_for(table.ana).put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    assert set(Match.objects.filter(community=table.community).values_list("pk", flat=True)) == (
        before
    )


def test_recording_a_result_prunes_the_oldest_finished_matches(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 3)
    oldest = stored(table, finished=True, age=30)
    older = stored(table, finished=True, age=20)
    recent = stored(table, finished=True, age=10)
    match = stored(table)
    client = client_for(table.ana)

    response = client.put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    remaining = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert remaining == {match.pk, older.pk, recent.pk}
    assert not MatchPlayer.objects.filter(match_id=oldest.pk).exists()
    assert MatchPlayer.objects.filter(match_id__in=[match.pk, older.pk, recent.pk]).count() == 6
    page, next_cursor = history_page(client, table.community.pk)
    assert [row["id"] for row in page] == [str(match.pk), str(recent.pk), str(older.pk)]
    assert next_cursor is None


def test_a_tie_in_started_at_is_broken_by_id_when_pruning(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    tie = timezone.now() - timedelta(minutes=5)
    low = uuid.UUID("00000000-0000-0000-0000-000000000001")
    high = uuid.UUID("00000000-0000-0000-0000-000000000002")
    # Os dois empatam em `started_at`; a ordem canônica `(-started_at, -id)` apaga o menor.
    for match_id in (low, high):
        Match.objects.create(
            id=match_id,
            community=table.community,
            started_by=table.bia,
            ended_at=tie,
            score1=13,
            score2=9,
            map_name="Mirage",
            started_by_member_id=uuid.uuid4(),
        )
    Match.objects.filter(pk__in=[low, high]).update(started_at=tie)
    match = stored(table)

    response = client_for(table.ana).put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    kept = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert kept == {match.pk, high}


def test_pruning_does_not_touch_another_community(
    table: Table,
    make_account: MakeAccount,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 1)
    now = timezone.now()
    outro = make_account("outro")
    far_community = communities.create_community(outro, "Do outro").community
    far = []
    for minutes in (50, 40):
        match = Match.objects.create(
            community=far_community,
            started_by=outro,
            ended_at=now - timedelta(minutes=minutes),
            score1=13,
            score2=9,
            map_name="Mirage",
            started_by_member_id=uuid.uuid4(),
        )
        Match.objects.filter(pk=match.pk).update(started_at=now - timedelta(minutes=minutes))
        far.append(match)
    stored(table, finished=True, age=30)
    match = stored(table)

    response = client_for(table.ana).put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    assert set(Match.objects.filter(community=far_community).values_list("pk", flat=True)) == {
        m.pk for m in far
    }
    assert set(Match.objects.filter(community=table.community).values_list("pk", flat=True)) == {
        match.pk
    }


@pytest.mark.parametrize(
    "who", ["caio", "bia"], ids=["não iniciou nem é dono", "iniciou, não é dono"]
)
def test_a_refused_result_does_not_prune_the_history(
    table: Table,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
    who: str,
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    matches = [stored(table, finished=True, age=age) for age in (30, 20, 10)]
    before = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert len(before) == 3

    response = client_for(getattr(table, who)).put(result_url(matches[1].pk), SCORE, format="json")

    assert answer(response) == FORBIDDEN
    assert set(Match.objects.filter(community=table.community).values_list("pk", flat=True)) == (
        before
    )


def test_the_open_match_is_never_pruned(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    older = stored(table, finished=True, age=20)
    recent = stored(table, finished=True, age=10)
    running = stored(table)
    Match.objects.filter(pk=running.pk).update(started_at=timezone.now() - timedelta(minutes=30))
    assert Match.objects.get(pk=running.pk).ended_at is None

    response = client_for(table.ana).put(result_url(recent.pk), SCORE, format="json")

    assert response.status_code == 200
    assert Match.objects.filter(pk=running.pk, ended_at__isnull=True).exists()
    finished = Match.objects.filter(community=table.community, ended_at__isnull=False)
    assert set(finished.values_list("pk", flat=True)) == {older.pk, recent.pk}


def test_more_than_one_excess_is_pruned_at_once(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    matches = [stored(table, finished=True, age=age) for age in (50, 40, 30, 20, 10)]
    match = stored(table)

    response = client_for(table.ana).put(result_url(match.pk), SCORE, format="json")

    assert response.status_code == 200
    kept = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert kept == {match.pk, matches[-1].pk}
    removed = [m.pk for m in matches[:-1]]
    assert not MatchPlayer.objects.filter(match_id__in=removed).exists()
    assert MatchPlayer.objects.filter(match_id__in=[match.pk, matches[-1].pk]).count() == 4


def test_a_failure_while_pruning_undoes_the_result(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    match = stored(table)

    def explode(community_id: uuid.UUID, *, keep_pk: uuid.UUID) -> None:
        raise RuntimeError(f"falha na poda de {community_id}")

    monkeypatch.setattr(services, "_prune_history", explode)

    with pytest.raises(RuntimeError, match="falha na poda"):
        client_for(table.ana).put(result_url(match.pk), SCORE, format="json")

    assert state(match) == OPEN


def test_correcting_a_result_also_applies_the_cap(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    oldest = stored(table, finished=True, age=30)
    middle = stored(table, finished=True, age=20)
    recent = stored(table, finished=True, age=10)
    assert Match.objects.filter(community=table.community).count() == 3

    response = client_for(table.ana).put(
        result_url(middle.pk), {"score1": 16, "score2": 14, "map": "Inferno"}, format="json"
    )

    assert response.status_code == 200
    assert state(middle) == (True, "Inferno", 16, 14)
    kept = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert kept == {middle.pk, recent.pk}
    assert not Match.objects.filter(pk=oldest.pk).exists()


def test_correcting_a_match_in_excess_keeps_it_and_returns_its_players(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    oldest = stored(table, finished=True, age=30)
    middle = stored(table, finished=True, age=20)
    recent = stored(table, finished=True, age=10)
    correction = {"score1": 16, "score2": 14, "map": "Inferno"}

    response = client_for(table.ana).put(result_url(oldest.pk), correction, format="json")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == FIELDS
    assert (body["map"], body["score1"], body["score2"]) == ("Inferno", 16, 14)
    assert lineup(body) == expected_lineup(table)
    assert state(oldest) == (True, "Inferno", 16, 14)
    assert MatchPlayer.objects.filter(match_id=oldest.pk).count() == 2
    kept = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    # A corrigida fica; o teto passa a HISTORY_MAX + 1 até um resultado que não a proteja.
    assert kept == {oldest.pk, middle.pk, recent.pk}


def test_correcting_a_match_in_excess_still_prunes_the_other_excess(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    oldest = stored(table, finished=True, age=40)
    middle = stored(table, finished=True, age=30)
    newer = stored(table, finished=True, age=20)
    recent = stored(table, finished=True, age=10)
    correction = {"score1": 16, "score2": 14, "map": "Inferno"}

    response = client_for(table.ana).put(result_url(middle.pk), correction, format="json")

    assert response.status_code == 200
    body = response.json()
    assert lineup(body) == expected_lineup(table)
    assert state(middle) == (True, "Inferno", 16, 14)
    assert MatchPlayer.objects.filter(match_id=middle.pk).count() == 2
    kept = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert kept == {middle.pk, newer.pk, recent.pk}
    assert not Match.objects.filter(pk=oldest.pk).exists()


def test_correcting_the_oldest_match_of_a_multi_match_excess_keeps_it(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    oldest = stored(table, finished=True, age=40)
    middle = stored(table, finished=True, age=30)
    newer = stored(table, finished=True, age=20)
    recent = stored(table, finished=True, age=10)
    correction = {"score1": 16, "score2": 14, "map": "Inferno"}

    response = client_for(table.ana).put(result_url(oldest.pk), correction, format="json")

    assert response.status_code == 200
    body = response.json()
    assert lineup(body) == expected_lineup(table)
    assert state(oldest) == (True, "Inferno", 16, 14)
    assert MatchPlayer.objects.filter(match_id=oldest.pk).count() == 2
    kept = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert kept == {oldest.pk, newer.pk, recent.pk}
    assert not Match.objects.filter(pk=middle.pk).exists()


def test_the_next_result_prunes_the_corrected_match_kept_past_the_cap(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    oldest = stored(table, finished=True, age=30)
    middle = stored(table, finished=True, age=20)
    recent = stored(table, finished=True, age=10)
    client = client_for(table.ana)
    correction = client.put(result_url(oldest.pk), SCORE | {"map": "Inferno"}, format="json")
    assert correction.status_code == 200
    assert Match.objects.filter(pk=oldest.pk).exists()
    again = client.put(result_url(oldest.pk), SCORE | {"map": "Nuke"}, format="json")
    assert again.status_code == 200
    assert lineup(again.json()) == expected_lineup(table)
    assert state(oldest) == (True, "Nuke", 13, 9)
    assert Match.objects.filter(community=table.community).count() == 3

    running = stored(table)
    response = client.put(result_url(running.pk), SCORE, format="json")

    assert response.status_code == 200
    assert response.json()["ended_at"] is not None
    kept = set(Match.objects.filter(community=table.community).values_list("pk", flat=True))
    assert kept == {running.pk, recent.pk}
    assert not Match.objects.filter(pk__in=[oldest.pk, middle.pk]).exists()


# --- limpar histórico ---


def test_the_owner_clears_the_finished_history_of_the_community(
    table: Table, make_account: MakeAccount, client_for: ClientFor
) -> None:
    outro = make_account("outro")
    outro_b = make_account("outro_b")
    far_community = communities.create_community(outro, "Do outro").community
    far = Match.objects.create(
        community=far_community,
        started_by=outro,
        ended_at=timezone.now(),
        score1=13,
        score2=9,
        map_name="Mirage",
        started_by_member_id=uuid.uuid4(),
    )
    MatchPlayer.objects.create(match=far, account=outro, team=1, member_id=uuid.uuid4())
    MatchPlayer.objects.create(match=far, account=outro_b, team=2, member_id=uuid.uuid4())
    finished = [stored(table, finished=True, age=age) for age in (30, 20, 10)]
    running = stored(table)
    client = client_for(table.ana)

    response = client.post(clear_url(table.community.pk))
    again = client.post(clear_url(table.community.pk))

    assert response.status_code == 200
    assert response.json() == {"deleted": 3}
    assert answer(again) == (200, {"deleted": 0})
    assert set(Match.objects.values_list("pk", flat=True)) == {running.pk, far.pk}
    assert MatchPlayer.objects.filter(match=far).count() == 2
    assert not MatchPlayer.objects.filter(match_id__in=[m.pk for m in finished]).exists()
    assert MatchPlayer.objects.filter(match_id=running.pk).count() == 2
    page, next_cursor = history_page(client, table.community.pk)
    assert [row["id"] for row in page] == [str(running.pk)]
    assert next_cursor is None


def test_clearing_with_no_finished_matches_deletes_nothing_and_keeps_the_open_one(
    table: Table, client_for: ClientFor
) -> None:
    running = stored(table)
    client = client_for(table.ana)

    first = client.post(clear_url(table.community.pk))
    second = client.post(clear_url(table.community.pk))

    assert answer(first) == (200, {"deleted": 0})
    assert answer(second) == (200, {"deleted": 0})
    assert Match.objects.filter(pk=running.pk, ended_at__isnull=True).exists()


@pytest.mark.parametrize("who", ["bia", "caio"], ids=["quem iniciou", "membro"])
def test_only_the_owner_clears_the_history(table: Table, client_for: ClientFor, who: str) -> None:
    finished = [stored(table, finished=True, age=age) for age in (20, 10)]
    before = {m.pk for m in finished}

    response = client_for(getattr(table, who)).post(clear_url(table.community.pk))

    assert answer(response) == FORBIDDEN
    assert set(Match.objects.values_list("pk", flat=True)) == before


@pytest.mark.parametrize("who", ["stranger", "owner of another", "left"])
def test_who_is_not_a_member_does_not_clear_the_history(
    table: Table, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    finished = [stored(table, finished=True, age=age) for age in (20, 10)]
    if who == "left":
        account = table.bia
        communities.leave(account, table.community.pk)
    else:
        account = make_account("outro")
    if who == "owner of another":
        communities.create_community(account, "Do outro")
    client = client_for(account)

    response = client.post(clear_url(table.community.pk))

    assert answer(response) == NOT_FOUND
    assert set(Match.objects.filter(community=table.community).values_list("pk", flat=True)) == {
        m.pk for m in finished
    }


def test_anonymous_cannot_clear_the_history(table: Table) -> None:
    finished = stored(table, finished=True)
    anonymous = APIClient(raise_request_exception=False)

    response = anonymous.post(clear_url(table.community.pk))

    assert response.status_code == 403
    assert response.json() == {"code": "not_authenticated"}
    assert Match.objects.filter(pk=finished.pk).exists()


def test_clearing_without_the_csrf_token_changes_nothing(table: Table) -> None:
    finished = stored(table, finished=True)
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(table.ana)

    response = no_token.post(clear_url(table.community.pk))

    assert answer(response) == FORBIDDEN
    assert Match.objects.filter(pk=finished.pk).exists()


def test_clear_shares_the_thirty_a_minute(table: Table, client_for: ClientFor) -> None:
    finished = stored(table, finished=True)
    client = client_for(table.ana)
    for _ in range(29):
        response = client.delete(match_url(uuid.uuid4()))
        assert answer(response) == NOT_FOUND

    cleared = client.post(clear_url(table.community.pk))

    assert answer(cleared) == (200, {"deleted": 1})
    assert not Match.objects.filter(pk=finished.pk).exists()
    assert answer(client.delete(match_url(uuid.uuid4()))) == (429, {"code": "throttled"})
    assert answer(client.post(clear_url(table.community.pk))) == (429, {"code": "throttled"})


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("change", "refusal"),
    [("demoted", "NotAllowed"), ("removed", "MatchNotFound")],
)
def test_what_changes_while_clearing_waits_is_read_again(
    make_account: MakeAccount, change: str, refusal: str
) -> None:
    table = Table(make_account)
    finished = stored(table, finished=True)
    changes: dict[str, Callable[[], object]] = {
        "demoted": lambda: Membership.objects.filter(
            account=table.ana, community_id=table.community.pk
        ).update(role=Role.MEMBER),
        "removed": lambda: Membership.objects.filter(
            account=table.ana, community_id=table.community.pk
        ).delete(),
    }

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.clear_history(table.ana, table.community.pk),
        changes[change],
    )

    assert (waited, outcomes) == (True, [refusal])
    assert Match.objects.filter(pk=finished.pk).exists()


def test_clearing_deletes_more_than_one_page_and_past_the_cap(
    table: Table, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rules, "HISTORY_SIZE", 2)
    monkeypatch.setattr(rules, "HISTORY_MAX", 2)
    finished = [stored(table, finished=True, age=age) for age in (50, 40, 30, 20, 10)]
    running = stored(table)

    response = client_for(table.ana).post(clear_url(table.community.pk))

    assert answer(response) == (200, {"deleted": 5})
    assert set(Match.objects.values_list("pk", flat=True)) == {running.pk}
    assert not MatchPlayer.objects.filter(match_id__in=[m.pk for m in finished]).exists()
    assert MatchPlayer.objects.filter(match_id=running.pk).count() == 2


def test_the_clear_route_only_accepts_post(table: Table, client_for: ClientFor) -> None:
    finished = stored(table, finished=True)
    client = client_for(table.ana)

    get = client.get(clear_url(table.community.pk))
    delete = client.delete(clear_url(table.community.pk))

    assert answer(get) == (405, {"code": "method_not_allowed"})
    assert answer(delete) == (405, {"code": "method_not_allowed"})
    assert Match.objects.filter(pk=finished.pk).exists()


def test_clearing_an_unknown_community_is_not_found(table: Table, client_for: ClientFor) -> None:
    finished = stored(table, finished=True)

    response = client_for(table.ana).post(clear_url(uuid.uuid4()))

    assert answer(response) == NOT_FOUND
    assert Match.objects.filter(pk=finished.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_a_stranger_does_not_wait_to_clear_the_history(make_account: MakeAccount) -> None:
    table = Table(make_account)
    stranger = make_account("fora")
    community_of(stranger, name="De fora")
    stored(table, finished=True)

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.clear_history(stranger, table.community.pk),
        lambda: None,
    )

    assert (waited, outcomes) == (False, ["MatchNotFound"])


@pytest.mark.django_db(transaction=True)
def test_a_result_recorded_while_clearing_waits_is_cleared_after_it(
    make_account: MakeAccount,
) -> None:
    table = Table(make_account)
    running = stored(table)
    now = timezone.now()

    def record() -> None:
        Match.objects.filter(pk=running.pk).update(
            ended_at=now, score1=13, score2=9, map_name="Mirage"
        )

    waited, outcomes = behind_the_community_lock(
        table.community.pk,
        lambda: services.clear_history(table.ana, table.community.pk),
        record,
    )

    assert (waited, outcomes) == (True, ["ok"])
    assert not Match.objects.filter(pk=running.pk).exists()

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, cast

import pytest
from asgiref.sync import sync_to_async
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.http import HttpResponseBase, StreamingHttpResponse
from django.test import AsyncClient

from apps.accounts.models import Account
from apps.communities import services as communities
from apps.communities.models import Community, Membership, Role
from apps.lobbies import realtime, services
from apps.lobbies.models import Lobby
from config.settings import base as base_settings

CSRF_TOKEN = "a" * 32
CSRF_HEADERS = {"X-CSRFToken": CSRF_TOKEN}


def action_url(lobby_id: object, action: str) -> str:
    return f"/api/lobbies/{lobby_id}/{action}/"


def events_url(lobby_id: object) -> str:
    return f"/api/lobbies/{lobby_id}/events/"


@dataclass
class Table:
    ana: Account
    bia: Account
    caio: Account
    community: Community
    lobby: Lobby


def make_table(make_account: Callable[[str], Account]) -> Table:
    ana, bia, caio = (make_account(n) for n in ("ana", "bia", "caio"))
    community = communities.create_community(ana, "Mix de Quinta").community
    for member in (bia, caio):
        Membership.objects.create(community=community, account=member, role=Role.MEMBER)
    lobby = services.create_lobby(bia, community.pk)
    return Table(ana=ana, bia=bia, caio=caio, community=community, lobby=lobby)


@pytest.fixture
def table(make_account: Callable[[str], Account]) -> Table:
    return make_table(make_account)


def run(scenario: Callable[[], Awaitable[None]]) -> None:
    """Roda o cenário async e encerra o hub global antes de o loop fechar."""

    async def wrapped() -> None:
        try:
            await scenario()
        finally:
            await realtime.hub.shutdown()

    asyncio.run(wrapped())


async def logged_in(account: Account) -> AsyncClient:
    client = AsyncClient(enforce_csrf_checks=True)
    await client.aforce_login(account)
    client.cookies["csrftoken"] = CSRF_TOKEN
    return client


async def next_event(response: StreamingHttpResponse) -> dict[str, Any]:
    stream = cast(AsyncIterator[bytes], response.streaming_content)
    while True:
        chunk = await asyncio.wait_for(anext(stream), 5.0)
        text = chunk.decode()
        if text.startswith(":"):
            continue
        assert text.startswith("data: ") and text.endswith("\n\n")
        data = json.loads(text[len("data: ") : -2])
        assert isinstance(data, dict)
        return data


async def read_until(
    response: StreamingHttpResponse,
    predicate: Callable[[dict[str, Any]], bool],
) -> dict[str, Any]:
    async def wait() -> dict[str, Any]:
        while True:
            event = await next_event(response)
            if predicate(event):
                return event

    return await asyncio.wait_for(wait(), 5.0)


async def close_stream(response: StreamingHttpResponse) -> None:
    stream = cast(AsyncIterator[bytes], response.streaming_content)
    aclose = getattr(stream, "aclose", None)
    if aclose is not None:
        await cast(Awaitable[object], aclose())


def streaming(response: HttpResponseBase) -> StreamingHttpResponse:
    assert isinstance(response, StreamingHttpResponse)
    return response


# --- rota SSE, com Postgres e LISTEN/NOTIFY reais ---


@pytest.mark.django_db(transaction=True)
def test_member_receives_the_current_lobby_as_the_first_event(table: Table) -> None:
    async def scenario() -> None:
        client = await logged_in(table.caio)
        response = streaming(await client.get(events_url(table.lobby.pk)))

        assert response.status_code == 200
        assert response["Content-Type"] == "text/event-stream"
        assert response["Cache-Control"] == "no-store"
        event = await next_event(response)
        lobby = event["lobby"]
        assert lobby["id"] == str(table.lobby.pk)
        assert [s["account_id"] for s in lobby["seats"]] == [str(table.bia.pk)]
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_a_change_from_another_member_reaches_the_open_stream(table: Table) -> None:
    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        first = await next_event(response)
        assert first["lobby"]["seats"][0]["ready"] is False

        actor = await logged_in(table.bia)
        answer = await actor.put(
            action_url(table.lobby.pk, "ready"),
            data=json.dumps({"ready": True}),
            content_type="application/json",
            headers=CSRF_HEADERS,
        )
        assert answer.status_code == 200

        event = await read_until(
            response,
            lambda e: e["lobby"] is not None and e["lobby"]["seats"][0]["ready"] is True,
        )
        assert [s["account_id"] for s in event["lobby"]["seats"]] == [str(table.bia.pk)]
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_the_last_two_changes_end_with_the_final_state(table: Table) -> None:
    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        await next_event(response)

        actor = await logged_in(table.bia)
        for ready in (True, False):
            answer = await actor.put(
                action_url(table.lobby.pk, "ready"),
                data=json.dumps({"ready": ready}),
                content_type="application/json",
                headers=CSRF_HEADERS,
            )
            assert answer.status_code == 200

        # Pode haver um snapshot intermediário (true); o último tem de ser o estado final.
        final = await read_until(
            response,
            lambda e: e["lobby"] is not None and e["lobby"]["seats"][0]["ready"] is False,
        )
        assert final["lobby"]["seats"][0]["ready"] is False
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_closing_the_lobby_sends_null_and_ends_the_stream(table: Table) -> None:
    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        await next_event(response)

        owner = await logged_in(table.ana)
        answer = await owner.post(
            action_url(table.lobby.pk, "close"),
            data=json.dumps({}),
            content_type="application/json",
            headers=CSRF_HEADERS,
        )
        assert answer.status_code == 204

        assert await next_event(response) == {"lobby": None}
        with pytest.raises(StopAsyncIteration):
            await next_event(response)
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_the_last_one_leaving_sends_null_and_ends_the_stream(table: Table) -> None:
    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        await next_event(response)

        leaver = await logged_in(table.bia)
        answer = await leaver.post(
            action_url(table.lobby.pk, "leave"),
            data=json.dumps({}),
            content_type="application/json",
            headers=CSRF_HEADERS,
        )
        assert answer.status_code == 204

        assert await next_event(response) == {"lobby": None}
        with pytest.raises(StopAsyncIteration):
            await next_event(response)
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_join_ready_shuffle_team_and_leave_notify(table: Table) -> None:
    async def call(function: Callable[..., Any], *args: Any) -> Any:
        return await sync_to_async(function, thread_sensitive=True)(*args)

    def seats_of(event: dict[str, Any]) -> dict[str, dict[str, Any]]:
        return {s["account_id"]: s for s in event["lobby"]["seats"]}

    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        first = await next_event(response)
        assert set(seats_of(first)) == {str(table.bia.pk)}

        await call(services.join, table.caio, table.lobby.pk)
        joined = await read_until(
            response, lambda e: e["lobby"] is not None and len(e["lobby"]["seats"]) == 2
        )
        assert set(seats_of(joined)) == {str(table.bia.pk), str(table.caio.pk)}

        await call(services.set_ready, table.bia, table.lobby.pk, True)
        ready = await read_until(
            response,
            lambda e: (
                e["lobby"] is not None
                and seats_of(e).get(str(table.bia.pk), {}).get("ready") is True
            ),
        )
        assert seats_of(ready)[str(table.bia.pk)]["ready"] is True

        await call(services.shuffle_teams, table.bia, table.lobby.pk)
        shuffled = await read_until(
            response,
            lambda e: e["lobby"] is not None and {s["team"] for s in e["lobby"]["seats"]} == {1, 2},
        )
        assert {s["team"] for s in shuffled["lobby"]["seats"]} == {1, 2}

        await call(services.set_team, table.bia, table.lobby.pk, table.bia.pk, None)
        moved = await read_until(
            response,
            lambda e: (
                e["lobby"] is not None
                and seats_of(e).get(str(table.bia.pk), {}).get("team") is None
            ),
        )
        assert seats_of(moved)[str(table.bia.pk)]["team"] is None

        await call(services.leave, table.bia, table.lobby.pk)
        left = await read_until(
            response,
            lambda e: e["lobby"] is not None and set(seats_of(e)) == {str(table.caio.pk)},
        )
        assert set(seats_of(left)) == {str(table.caio.pk)}

        await call(services.close, table.ana, table.lobby.pk)
        assert await read_until(response, lambda e: e["lobby"] is None) == {"lobby": None}
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_removing_a_member_closes_their_stream_and_updates_the_others(table: Table) -> None:
    services.join(table.caio, table.lobby.pk)

    async def scenario() -> None:
        removed = await logged_in(table.bia)
        removed_stream = streaming(await removed.get(events_url(table.lobby.pk)))
        await next_event(removed_stream)

        kept = await logged_in(table.caio)
        kept_stream = streaming(await kept.get(events_url(table.lobby.pk)))
        await next_event(kept_stream)

        await sync_to_async(communities.remove_member, thread_sensitive=True)(
            table.ana, table.community.pk, table.bia.pk
        )

        assert await read_until(removed_stream, lambda e: e["lobby"] is None) == {"lobby": None}
        with pytest.raises(StopAsyncIteration):
            await next_event(removed_stream)
        event = await read_until(
            kept_stream,
            lambda e: (
                e["lobby"] is not None
                and [s["account_id"] for s in e["lobby"]["seats"]] == [str(table.caio.pk)]
            ),
        )
        assert event["lobby"]["seats"][0]["ready"] is False
        await close_stream(kept_stream)
        await close_stream(removed_stream)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_a_refused_write_does_not_notify(table: Table) -> None:
    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        await next_event(response)

        actor = await logged_in(table.caio)
        refused = await actor.put(
            action_url(table.lobby.pk, "ready"),
            data=json.dumps({"ready": True}),
            content_type="application/json",
            headers=CSRF_HEADERS,
        )
        assert refused.status_code == 409
        assert refused.json() == {"code": "not_in_lobby"}

        with pytest.raises(TimeoutError):
            await asyncio.wait_for(
                anext(cast(AsyncIterator[bytes], response.streaming_content)), 0.4
            )
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_authentication_membership_and_method_errors(
    table: Table, make_account: Callable[[str], Account]
) -> None:
    outsider = make_account("outro")

    async def scenario() -> None:
        anonymous = await AsyncClient().get(events_url(table.lobby.pk))
        assert (anonymous.status_code, anonymous.json()) == (
            403,
            {"code": "not_authenticated"},
        )

        member = await logged_in(table.ana)
        missing = await member.get(events_url(uuid.uuid4()))
        assert (missing.status_code, missing.json()) == (404, {"code": "not_found"})

        method = await member.post(
            events_url(table.lobby.pk),
            data=json.dumps({}),
            content_type="application/json",
            headers=CSRF_HEADERS,
        )
        assert (method.status_code, method.json()) == (405, {"code": "method_not_allowed"})

        denied_client = await logged_in(outsider)
        denied = await denied_client.get(events_url(table.lobby.pk))
        assert (denied.status_code, denied.json()) == (404, {"code": "not_found"})

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_sse_returns_503_when_the_listener_is_unavailable(
    table: Table, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def fail() -> Any:
        raise OSError("banco fora")

    async def sleep(delay: float) -> None:
        await asyncio.sleep(0.01)

    monkeypatch.setattr(realtime.hub, "_connect", fail)
    monkeypatch.setattr(realtime.hub, "_sleep", sleep)
    monkeypatch.setattr(realtime, "READY_TIMEOUT_SECONDS", 0.05)
    caplog.set_level(logging.ERROR, logger="apps.lobbies.realtime")

    async def scenario() -> None:
        try:
            client = await logged_in(table.ana)
            response = await client.get(events_url(table.lobby.pk))
            assert (response.status_code, response.json()) == (
                503,
                {"code": "realtime_unavailable"},
            )
        finally:
            await realtime.hub.shutdown()

    asyncio.run(scenario())
    assert "escuta do barramento falhou" in caplog.text


@pytest.mark.django_db(transaction=True)
def test_opening_more_streams_than_the_pool_limit_keeps_all_connected(
    table: Table,
) -> None:
    limit = cast(dict[str, Any], settings.DATABASES["default"])["OPTIONS"]["pool"]["max_size"]

    async def scenario() -> None:
        client = await logged_in(table.ana)
        responses: list[StreamingHttpResponse] = []
        for _ in range(limit + 2):
            response = streaming(await client.get(events_url(table.lobby.pk)))
            assert response.status_code == 200
            await next_event(response)
            responses.append(response)
        for response in responses:
            await close_stream(response)

    run(scenario)


# --- configuração do pool (P-37) ---


def test_pool_defaults_and_env_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DB_POOL_MAX", raising=False)
    assert base_settings.db_pool_max() == 20
    assert cast(dict[str, Any], settings.DATABASES["default"])["OPTIONS"]["pool"] == {
        "min_size": 4,
        "max_size": 20,
    }

    monkeypatch.setenv("DB_POOL_MAX", "8")
    assert base_settings.db_pool_max() == 8

    for bad in ("0", "3", "abc", ""):
        monkeypatch.setenv("DB_POOL_MAX", bad)
        with pytest.raises(ImproperlyConfigured):
            base_settings.db_pool_max()


# --- barramento isolado, com escuta e leitura falsas (P-38 e P-39) ---


class FakeListener:
    def __init__(self) -> None:
        self._queue: asyncio.Queue[str | BaseException | None] = asyncio.Queue()
        self.executed: list[str] = []
        self.closed = False

    async def execute(self, query: str) -> None:
        self.executed.append(query)

    async def notifies(self) -> AsyncIterator[Any]:
        while True:
            item = await self._queue.get()
            if item is None:
                return
            if isinstance(item, BaseException):
                raise item
            yield SimpleNamespace(payload=item)

    async def close(self) -> None:
        self.closed = True

    def push(self, payload: str | BaseException) -> None:
        self._queue.put_nowait(payload)


class Connector:
    def __init__(self, *responses: FakeListener | BaseException) -> None:
        self._responses = list(responses)
        self.calls = 0

    async def __call__(self) -> Any:
        self.calls += 1
        if not self._responses:
            raise AssertionError("conexão pedida além das respostas falsas")
        item = self._responses.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item


async def no_sleep(delay: float) -> None:
    await asyncio.sleep(0)


def test_listener_retries_with_backoff_and_logs_the_cause(
    caplog: pytest.LogCaptureFixture,
) -> None:
    delays: list[float] = []

    async def record_sleep(delay: float) -> None:
        delays.append(delay)
        await asyncio.sleep(0)

    listener = FakeListener()
    connector = Connector(OSError("banco fora"), listener)

    async def scenario() -> None:
        hub = realtime.Hub(connect=connector, load=_returning(None), sleep=record_sleep)
        caplog.set_level(logging.ERROR, logger="apps.lobbies.realtime")
        await hub.ensure_ready()
        assert connector.calls == 2
        assert listener.executed == [f"LISTEN {realtime.CHANNEL}"]
        assert delays and delays[0] >= realtime.RETRY_INITIAL_SECONDS
        records = [r for r in caplog.records if "escuta do barramento falhou" in r.getMessage()]
        assert records and records[0].exc_info is not None
        await hub.shutdown()
        assert listener.closed

    asyncio.run(scenario())


def _returning(
    value: dict[str, Any] | None,
) -> Callable[[uuid.UUID], Awaitable[dict[str, Any] | None]]:
    async def load(lobby_id: uuid.UUID) -> dict[str, Any] | None:
        return value

    return load


def test_listener_reconnect_resyncs_subscribed_lobbies(
    caplog: pytest.LogCaptureFixture,
) -> None:
    first, second = FakeListener(), FakeListener()
    connector = Connector(first, second)
    state: dict[str, Any] = {"lobby": {"id": "antes"}}
    lobby_id = uuid.uuid4()

    async def load(lobby_id: uuid.UUID) -> dict[str, Any] | None:
        return state["lobby"]

    async def scenario() -> None:
        hub = realtime.Hub(connect=connector, load=load, sleep=no_sleep)
        caplog.set_level(logging.ERROR, logger="apps.lobbies.realtime")
        await hub.ensure_ready()
        subscriber = hub.subscribe(lobby_id, uuid.uuid4(), uuid.uuid4())
        stream = hub.messages(subscriber)
        try:
            first_frame = await asyncio.wait_for(anext(stream), 2.0)
            assert json.loads(first_frame.decode()[len("data: ") :]) == {"lobby": {"id": "antes"}}
            state["lobby"] = {"id": "depois"}
            first.push(RuntimeError("conexão caiu"))
            frame = await asyncio.wait_for(anext(stream), 2.0)
            assert json.loads(frame.decode()[len("data: ") :]) == {"lobby": {"id": "depois"}}
            assert connector.calls == 2
            assert second.executed == [f"LISTEN {realtime.CHANNEL}"]
            assert any("escuta do barramento falhou" in r.getMessage() for r in caplog.records)
        finally:
            await cast(Any, stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


def test_snapshot_failure_is_logged_and_retried(
    caplog: pytest.LogCaptureFixture,
) -> None:
    listener = FakeListener()
    attempts = 0
    lobby_id = uuid.uuid4()

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("leitura falhou")
        return {"id": str(requested)}

    async def scenario() -> None:
        hub = realtime.Hub(connect=Connector(listener), load=load, sleep=no_sleep)
        caplog.set_level(logging.ERROR, logger="apps.lobbies.realtime")
        await hub.ensure_ready()
        subscriber = hub.subscribe(lobby_id, uuid.uuid4(), uuid.uuid4())
        stream = hub.messages(subscriber)
        try:
            frame = await asyncio.wait_for(anext(stream), 2.0)
            assert json.loads(frame.decode()[len("data: ") :]) == {"lobby": {"id": str(lobby_id)}}
            assert attempts == 2
            assert any("falha ao montar o snapshot" in r.getMessage() for r in caplog.records)
        finally:
            await cast(Any, stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


def test_removed_notification_closes_only_that_member() -> None:
    listener = FakeListener()
    lobby_id = uuid.uuid4()
    community_id = uuid.uuid4()
    removed_id, kept_id = uuid.uuid4(), uuid.uuid4()
    state = [{"id": "lobby"}]

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        return state[0]

    async def scenario() -> None:
        hub = realtime.Hub(connect=Connector(listener), load=load, sleep=no_sleep)
        await hub.ensure_ready()
        removed_stream = hub.messages(hub.subscribe(lobby_id, community_id, removed_id))
        kept_stream = hub.messages(hub.subscribe(lobby_id, community_id, kept_id))
        try:
            await asyncio.wait_for(anext(removed_stream), 2.0)
            await asyncio.wait_for(anext(kept_stream), 2.0)

            listener.push(
                json.dumps(
                    {
                        "kind": "removed",
                        "community": str(community_id),
                        "account": str(removed_id),
                    }
                )
            )
            assert await asyncio.wait_for(anext(removed_stream), 2.0) == (
                b'data: {"lobby":null}\n\n'
            )
            with pytest.raises(StopAsyncIteration):
                await anext(removed_stream)

            state[0] = {"id": "depois"}
            listener.push(json.dumps({"kind": "lobby", "lobby": str(lobby_id)}))
            frame = await asyncio.wait_for(anext(kept_stream), 2.0)
            assert json.loads(frame.decode()[len("data: ") :]) == {"lobby": {"id": "depois"}}
        finally:
            await cast(Any, removed_stream).aclose()
            await cast(Any, kept_stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


def test_invalid_notification_is_logged_and_the_listener_continues(
    caplog: pytest.LogCaptureFixture,
) -> None:
    listener = FakeListener()
    lobby_id = uuid.uuid4()
    state = [{"id": "depois"}]

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        return state[0]

    async def scenario() -> None:
        hub = realtime.Hub(connect=Connector(listener), load=load, sleep=no_sleep)
        caplog.set_level(logging.WARNING, logger="apps.lobbies.realtime")
        await hub.ensure_ready()
        stream = hub.messages(hub.subscribe(lobby_id, uuid.uuid4(), uuid.uuid4()))
        try:
            await asyncio.wait_for(anext(stream), 2.0)
            listener.push("não é json")
            listener.push(json.dumps({"kind": "lobby", "lobby": str(lobby_id)}))
            frame = await asyncio.wait_for(anext(stream), 2.0)
            assert json.loads(frame.decode()[len("data: ") :]) == {"lobby": {"id": "depois"}}
            assert any(
                "notificação de barramento inválida" in r.getMessage() for r in caplog.records
            )
        finally:
            await cast(Any, stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())

import asyncio
import json
import logging
import os
import subprocess
import sys
import threading
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from asgiref.sync import sync_to_async
from django.conf import settings
from django.contrib.auth.models import AnonymousUser
from django.core.exceptions import ImproperlyConfigured
from django.db import connection
from django.http import HttpRequest, HttpResponseBase, StreamingHttpResponse
from django.test import AsyncClient
from django.utils import timezone
from rest_framework.settings import api_settings

from apps.accounts.models import Account
from apps.communities import services as communities
from apps.communities.models import Community, Membership, Role
from apps.lobbies import realtime, rules, services, views
from apps.lobbies.models import Lobby
from apps.throttling.models import ThrottleHistory
from apps.throttling.throttle import ScopedRateThrottle
from config.settings import base as base_settings

CSRF_TOKEN = "a" * 32
CSRF_HEADERS = {"X-CSRFToken": CSRF_TOKEN}


def action_url(lobby_id: object, action: str) -> str:
    return f"/api/lobbies/{lobby_id}/{action}/"


def events_url(lobby_id: object) -> str:
    return f"/api/lobbies/{lobby_id}/events/"


def handle(community: Community, account: Account) -> uuid.UUID:
    """O `member_id` público desta conta nesta comunidade (ADR 0009)."""
    return Membership.objects.get(community=community, account=account).member_id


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
        Membership.objects.create(
            community=community, account=member, role=Role.MEMBER, member_id=uuid.uuid4()
        )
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


class FakeClock:
    """Relógio controlado pelo teste para `ScopedRateThrottle.timer`."""

    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def limit_events_per_minute(monkeypatch: pytest.MonkeyPatch, rate: str) -> FakeClock:
    clock = FakeClock(1_800_000_000.0)
    monkeypatch.setattr(ScopedRateThrottle, "timer", clock)
    monkeypatch.setitem(api_settings.DEFAULT_THROTTLE_RATES, "lobby_events", rate)
    return clock


async def attempt(client: AsyncClient, lobby_id: object) -> int:
    """GET no SSE; fecha o stream se ele abriu."""
    response = await client.get(events_url(lobby_id))
    if response.status_code == 200:
        streaming(response).close()
    return int(response.status_code)


# --- rota SSE, com Postgres e LISTEN/NOTIFY reais ---


@pytest.mark.django_db(transaction=True)
def test_the_snapshot_keeps_its_seats_when_the_lobby_is_closed_during_the_read(
    table: Table,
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
            snapshot = realtime._snapshot_sync(table.lobby.pk)
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert errors == []
    assert snapshot is not None
    assert [seat["member_id"] for seat in snapshot["seats"]] == [bia]
    assert set(snapshot["seats"][0]) == {"member_id", "ready", "team", "joined_at"}
    assert not Lobby.objects.filter(pk=table.lobby.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_the_snapshot_keeps_created_by_active_when_the_creator_leaves_during_the_read(
    table: Table,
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
            snapshot = realtime._snapshot_sync(table.lobby.pk)
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert errors == []
    assert left is True
    assert not Membership.objects.filter(community=table.community, account=table.bia).exists()
    assert snapshot is not None
    assert [seat["member_id"] for seat in snapshot["seats"]] == [bia, caio]
    assert snapshot["created_by"] == bia
    assert snapshot["created_by_active"] is True


@pytest.mark.django_db(transaction=True)
def test_member_receives_the_current_lobby_as_the_first_event(table: Table) -> None:
    bia = str(handle(table.community, table.bia))

    async def scenario() -> None:
        client = await logged_in(table.caio)
        response = streaming(await client.get(events_url(table.lobby.pk)))

        assert response.status_code == 200
        assert response["Content-Type"] == "text/event-stream"
        assert response["Cache-Control"] == "no-store"
        event = await next_event(response)
        lobby = event["lobby"]
        assert lobby["id"] == str(table.lobby.pk)
        assert [s["member_id"] for s in lobby["seats"]] == [bia]
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_a_change_from_another_member_reaches_the_open_stream(table: Table) -> None:
    bia = str(handle(table.community, table.bia))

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
        assert [s["member_id"] for s in event["lobby"]["seats"]] == [bia]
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
def test_an_idle_lobby_sends_null_to_a_new_stream(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = timezone.now()
    monkeypatch.setattr(timezone, "now", lambda: now)
    Lobby.objects.filter(pk=table.lobby.pk).update(
        last_activity_at=now - timedelta(seconds=rules.LOBBY_IDLE_SECONDS)
    )

    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))

        assert await next_event(response) == {"lobby": None}
        with pytest.raises(StopAsyncIteration):
            await next_event(response)
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_replacing_an_idle_lobby_closes_the_old_stream(table: Table) -> None:
    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        first = await next_event(response)
        assert first["lobby"]["id"] == str(table.lobby.pk)

        def age() -> None:
            Lobby.objects.filter(pk=table.lobby.pk).update(
                last_activity_at=timezone.now() - timedelta(seconds=rules.LOBBY_IDLE_SECONDS + 60)
            )

        await sync_to_async(age, thread_sensitive=True)()
        created = await sync_to_async(services.create_lobby, thread_sensitive=True)(
            table.caio, table.community.pk
        )

        assert await next_event(response) == {"lobby": None}
        assert created.pk != table.lobby.pk
        with pytest.raises(StopAsyncIteration):
            await next_event(response)
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_join_ready_shuffle_team_and_leave_notify(table: Table) -> None:
    bia_id = handle(table.community, table.bia)
    bia = str(bia_id)
    caio_id = handle(table.community, table.caio)
    caio = str(caio_id)

    async def call(function: Callable[..., Any], *args: Any) -> Any:
        return await sync_to_async(function, thread_sensitive=True)(*args)

    def seats_of(event: dict[str, Any]) -> dict[str, dict[str, Any]]:
        return {s["member_id"]: s for s in event["lobby"]["seats"]}

    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        first = await next_event(response)
        assert set(seats_of(first)) == {bia}

        await call(services.join, table.caio, table.lobby.pk)
        joined = await read_until(
            response, lambda e: e["lobby"] is not None and len(e["lobby"]["seats"]) == 2
        )
        assert set(seats_of(joined)) == {bia, caio}

        await call(services.set_ready, table.bia, table.lobby.pk, True)
        ready = await read_until(
            response,
            lambda e: e["lobby"] is not None and seats_of(e).get(bia, {}).get("ready") is True,
        )
        assert seats_of(ready)[bia]["ready"] is True

        await call(services.shuffle_teams, table.bia, table.lobby.pk)
        shuffled = await read_until(
            response,
            lambda e: e["lobby"] is not None and {s["team"] for s in e["lobby"]["seats"]} == {1, 2},
        )
        assert {s["team"] for s in shuffled["lobby"]["seats"]} == {1, 2}

        before_swap = {s["member_id"]: s["team"] for s in shuffled["lobby"]["seats"]}
        await call(services.swap_seats, table.bia, table.lobby.pk, bia_id, caio_id)
        swapped = await read_until(
            response,
            lambda e: (
                e["lobby"] is not None
                and seats_of(e).get(bia, {}).get("team") == before_swap[caio]
                and seats_of(e).get(caio, {}).get("team") == before_swap[bia]
            ),
        )
        assert (seats_of(swapped)[bia]["team"], seats_of(swapped)[caio]["team"]) == (
            before_swap[caio],
            before_swap[bia],
        )

        await call(services.set_team, table.bia, table.lobby.pk, bia_id, None)
        moved = await read_until(
            response,
            lambda e: e["lobby"] is not None and seats_of(e).get(bia, {}).get("team") is None,
        )
        assert seats_of(moved)[bia]["team"] is None

        await call(services.leave, table.bia, table.lobby.pk)
        left = await read_until(
            response,
            lambda e: e["lobby"] is not None and set(seats_of(e)) == {caio},
        )
        assert set(seats_of(left)) == {caio}

        await call(services.close, table.ana, table.lobby.pk)
        assert await read_until(response, lambda e: e["lobby"] is None) == {"lobby": None}
        await close_stream(response)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_removing_a_member_closes_their_stream_and_updates_the_others(table: Table) -> None:
    services.join(table.caio, table.lobby.pk)
    bia_id = handle(table.community, table.bia)
    caio_id = handle(table.community, table.caio)

    async def scenario() -> None:
        removed = await logged_in(table.bia)
        removed_stream = streaming(await removed.get(events_url(table.lobby.pk)))
        await next_event(removed_stream)

        kept = await logged_in(table.caio)
        kept_stream = streaming(await kept.get(events_url(table.lobby.pk)))
        await next_event(kept_stream)

        await sync_to_async(communities.remove_member, thread_sensitive=True)(
            table.ana, table.community.pk, bia_id
        )
        await _wait_until(lambda: (table.community.pk, table.bia.pk) not in realtime.hub._by_member)

        assert await next_event(removed_stream) == {"lobby": None}
        with pytest.raises(StopAsyncIteration):
            await next_event(removed_stream)
        event = await read_until(
            kept_stream,
            lambda e: (
                e["lobby"] is not None
                and [s["member_id"] for s in e["lobby"]["seats"]] == [str(caio_id)]
            ),
        )
        assert event["lobby"]["seats"][0]["ready"] is False
        await close_stream(kept_stream)
        await close_stream(removed_stream)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_deleting_the_community_closes_its_streams_and_keeps_other_communities(
    table: Table, make_account: Callable[[str], Account]
) -> None:
    dani = make_account("dani")
    other_community = communities.create_community(dani, "Outra").community
    other_lobby = services.create_lobby(dani, other_community.pk)

    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        deleted_stream = streaming(await watcher.get(events_url(table.lobby.pk)))
        await next_event(deleted_stream)

        outsider = await logged_in(dani)
        kept_stream = streaming(await outsider.get(events_url(other_lobby.pk)))
        await next_event(kept_stream)

        await sync_to_async(communities.delete_community, thread_sensitive=True)(
            table.ana, table.community.pk
        )

        assert await next_event(deleted_stream) == {"lobby": None}
        with pytest.raises(StopAsyncIteration):
            await next_event(deleted_stream)
        await _wait_until(lambda: table.lobby.pk not in realtime.hub._subscribers)
        assert other_lobby.pk in realtime.hub._subscribers

        await sync_to_async(services.set_ready, thread_sensitive=True)(dani, other_lobby.pk, True)
        event = await read_until(
            kept_stream,
            lambda e: e["lobby"] is not None and e["lobby"]["seats"][0]["ready"] is True,
        )
        assert event["lobby"]["id"] == str(other_lobby.pk)
        await close_stream(kept_stream)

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
        assert method["Allow"] == "GET"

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

    unavailable = realtime.Hub(connect=fail, sleep=sleep)
    monkeypatch.setattr(realtime, "hub", unavailable)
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
            await unavailable.shutdown()

    asyncio.run(scenario())
    assert "escuta do barramento falhou" in caplog.text


@pytest.mark.django_db(transaction=True)
def test_opening_more_streams_than_the_pool_limit_keeps_all_connected(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit = cast(dict[str, Any], settings.DATABASES["default"])["OPTIONS"]["pool"]["max_size"]
    # O alvo deste teste é o pool: os tetos de conexão (P-42) e o throttle de tentativas
    # (P-42 d) ficam acima do que ele abre.
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS", limit + 2, raising=False)
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS_PER_ACCOUNT", limit + 2, raising=False)
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS_PER_LOBBY", limit + 2, raising=False)
    limit_events_per_minute(monkeypatch, f"{limit + 2}/min")

    async def scenario() -> None:
        client = await logged_in(table.ana)

        async def open_stream() -> StreamingHttpResponse:
            response = streaming(await client.get(events_url(table.lobby.pk)))
            assert response.status_code == 200
            await next_event(response)
            return response

        responses = list(await asyncio.gather(*(open_stream() for _ in range(limit + 2))))
        for response in responses:
            await close_stream(response)

    run(scenario)


# --- limites de conexão e prazo do stream (P-42) ---


@pytest.mark.django_db(transaction=True)
def test_sixth_stream_of_the_same_account_is_refused_and_closing_frees_the_slot(
    table: Table,
) -> None:
    async def scenario() -> None:
        client = await logged_in(table.caio)
        responses: list[StreamingHttpResponse] = []
        for _ in range(5):
            response = streaming(await client.get(events_url(table.lobby.pk)))
            assert response.status_code == 200
            await next_event(response)
            responses.append(response)

        refused = await client.get(events_url(table.lobby.pk))
        assert refused.status_code == 429
        assert refused.json() == {"code": "too_many_streams"}
        assert len(realtime.hub._subscribers[table.lobby.pk]) == 5

        responses.pop(0).close()
        reopened = streaming(await client.get(events_url(table.lobby.pk)))
        assert reopened.status_code == 200
        assert (await next_event(reopened))["lobby"]["id"] == str(table.lobby.pk)

        for response in [*responses, reopened]:
            response.close()

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_account_cap_counts_streams_in_different_lobbies(table: Table) -> None:
    other_community = communities.create_community(table.ana, "Outra").community
    other_lobby = services.create_lobby(table.ana, other_community.pk)

    async def scenario() -> None:
        client = await logged_in(table.ana)
        responses: list[StreamingHttpResponse] = []
        for lobby, count in ((table.lobby, 3), (other_lobby, 2)):
            for _ in range(count):
                response = streaming(await client.get(events_url(lobby.pk)))
                assert response.status_code == 200
                await next_event(response)
                responses.append(response)

        refused = await client.get(events_url(table.lobby.pk))
        assert refused.status_code == 429
        assert refused.json() == {"code": "too_many_streams"}

        for response in responses:
            response.close()

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_lobby_cap_refuses_the_third_stream_and_other_lobby_still_opens(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS_PER_LOBBY", 2, raising=False)
    other_community = communities.create_community(table.ana, "Outra").community
    other_lobby = services.create_lobby(table.ana, other_community.pk)

    async def scenario() -> None:
        ana = await logged_in(table.ana)
        bia = await logged_in(table.bia)
        responses: list[StreamingHttpResponse] = []
        for client in (ana, bia):
            response = streaming(await client.get(events_url(table.lobby.pk)))
            assert response.status_code == 200
            await next_event(response)
            responses.append(response)

        caio = await logged_in(table.caio)
        refused = await caio.get(events_url(table.lobby.pk))
        assert refused.status_code == 429
        assert refused.json() == {"code": "too_many_streams"}

        elsewhere = streaming(await ana.get(events_url(other_lobby.pk)))
        assert elsewhere.status_code == 200
        assert (await next_event(elsewhere))["lobby"]["id"] == str(other_lobby.pk)

        for response in [*responses, elsewhere]:
            response.close()

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_process_cap_refuses_members_after_authorization_and_frees_a_slot(
    table: Table, monkeypatch: pytest.MonkeyPatch, make_account: Callable[[str], Account]
) -> None:
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS", 1, raising=False)
    outsider = make_account("outro")
    other_community = communities.create_community(table.bia, "Outra").community
    other_lobby = services.create_lobby(table.bia, other_community.pk)

    async def scenario() -> None:
        ana = await logged_in(table.ana)
        opened = streaming(await ana.get(events_url(table.lobby.pk)))
        assert opened.status_code == 200
        await next_event(opened)

        outsider_client = await logged_in(outsider)
        denied = await outsider_client.get(events_url(table.lobby.pk))
        assert (denied.status_code, denied.json()) == (404, {"code": "not_found"})

        bia = await logged_in(table.bia)
        refused = await bia.get(events_url(other_lobby.pk))
        assert refused.status_code == 429
        assert refused.json() == {"code": "too_many_streams"}

        opened.close()
        reopened = streaming(await bia.get(events_url(other_lobby.pk)))
        assert reopened.status_code == 200
        assert (await next_event(reopened))["lobby"]["id"] == str(other_lobby.pk)
        reopened.close()

    run(scenario)


def test_closed_stream_keeps_slot_counted_until_response_releases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS", 1, raising=False)
    lobby_id, community_id = uuid.uuid4(), uuid.uuid4()
    account_id = uuid.uuid4()

    async def scenario() -> None:
        hub = realtime.Hub(load=_returning({"id": "lobby"}), members=_all_members, sleep=no_sleep)
        subscriber = hub.subscribe(lobby_id, community_id, account_id)
        try:
            hub._close_member(community_id, account_id)
            with pytest.raises(realtime.TooManyStreams):
                hub.subscribe(lobby_id, community_id, uuid.uuid4())
            hub.unsubscribe(subscriber)
            replacement = hub.subscribe(lobby_id, community_id, uuid.uuid4())
            assert replacement is not subscriber
        finally:
            await hub.shutdown()

    asyncio.run(scenario())


def test_lobby_closed_keeps_slot_counted_until_the_stream_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS", 1, raising=False)
    lobby_id, community_id, account_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    async def scenario() -> None:
        hub = realtime.Hub(load=_returning({"id": "lobby"}), members=_all_members, sleep=no_sleep)
        subscriber = hub.subscribe(lobby_id, community_id, account_id)
        stream = hub.messages(subscriber)
        try:
            await asyncio.wait_for(anext(stream), 2.0)
            hub._close_lobby(lobby_id)
            with pytest.raises(realtime.TooManyStreams):
                hub.subscribe(lobby_id, community_id, uuid.uuid4())
            assert await asyncio.wait_for(anext(stream), 2.0) == b'data: {"lobby":null}\n\n'
            with pytest.raises(StopAsyncIteration):
                await anext(stream)
            replacement = hub.subscribe(lobby_id, community_id, uuid.uuid4())
            assert replacement is not subscriber
        finally:
            await cast(Any, stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


def test_deadline_counts_from_subscribe_not_first_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "SSE_STREAM_MAX_SECONDS", 1, raising=False)
    lobby_id, community_id, account_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    async def scenario() -> None:
        hub = realtime.Hub(load=_returning({"id": "lobby"}), members=_all_members, sleep=no_sleep)
        try:
            subscriber = hub.subscribe(lobby_id, community_id, account_id)
            await asyncio.sleep(1.1)
            stream = hub.messages(subscriber)
            with pytest.raises(StopAsyncIteration):
                await asyncio.wait_for(anext(stream), 0.5)
        finally:
            await hub.shutdown()

    asyncio.run(scenario())


@pytest.mark.django_db(transaction=True)
def test_deadline_ends_stream_without_null_and_frees_the_slot(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "SSE_MAX_STREAMS", 1, raising=False)
    monkeypatch.setattr(settings, "SSE_STREAM_MAX_SECONDS", 1, raising=False)

    async def scenario() -> None:
        client = await logged_in(table.caio)
        started = asyncio.get_running_loop().time()
        response = streaming(await client.get(events_url(table.lobby.pk)))
        assert response.status_code == 200
        assert (await next_event(response))["lobby"]["id"] == str(table.lobby.pk)
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(next_event(response), 3.0)
        elapsed = asyncio.get_running_loop().time() - started
        assert 1.0 <= elapsed < 3.0
        await close_stream(response)

        reopened = streaming(await client.get(events_url(table.lobby.pk)))
        assert reopened.status_code == 200
        assert (await next_event(reopened))["lobby"]["id"] == str(table.lobby.pk)
        await close_stream(reopened)

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_deadline_is_total_and_keeps_events_and_pings_before_it(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "SSE_STREAM_MAX_SECONDS", 4, raising=False)
    monkeypatch.setattr(realtime, "PING_SECONDS", 0.1)

    async def scenario() -> None:
        watcher = await logged_in(table.caio)
        started = asyncio.get_running_loop().time()
        response = streaming(await watcher.get(events_url(table.lobby.pk)))
        assert response.status_code == 200
        stream = cast(AsyncIterator[bytes], response.streaming_content)
        chunks: list[bytes] = []

        async def consume() -> None:
            async for chunk in stream:
                chunks.append(chunk)

        consumer = asyncio.create_task(consume())
        await _wait_until(lambda: bool(chunks) and chunks[0].startswith(b"data: "))
        await asyncio.sleep(2.0)

        actor = await logged_in(table.bia)
        answer = await actor.put(
            action_url(table.lobby.pk, "ready"),
            data=json.dumps({"ready": True}),
            content_type="application/json",
            headers=CSRF_HEADERS,
        )
        assert answer.status_code == 200
        await asyncio.wait_for(consumer, 8.0)
        elapsed = asyncio.get_running_loop().time() - started
        assert 4.0 <= elapsed < 5.6

        assert b": ping\n\n" in chunks
        events = [
            json.loads(chunk.decode()[len("data: ") :])
            for chunk in chunks
            if chunk.startswith(b"data: ")
        ]
        assert events[0]["lobby"]["id"] == str(table.lobby.pk)
        assert events[0]["lobby"]["seats"][0]["ready"] is False
        assert all(event["lobby"] is not None for event in events)
        assert any(
            event["lobby"]["seats"][0]["ready"] is True
            for event in events
            if event["lobby"] is not None
        )

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_reconnect_after_deadline_reauthorizes(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "SSE_STREAM_MAX_SECONDS", 1, raising=False)
    services.join(table.caio, table.lobby.pk)
    bia_id = handle(table.community, table.bia)

    async def scenario() -> None:
        bia = await logged_in(table.bia)
        first = streaming(await bia.get(events_url(table.lobby.pk)))
        assert (await next_event(first))["lobby"]["id"] == str(table.lobby.pk)
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(next_event(first), 3.0)
        first.close()

        await sync_to_async(communities.remove_member, thread_sensitive=True)(
            table.ana, table.community.pk, bia_id
        )
        denied = await bia.get(events_url(table.lobby.pk))
        assert (denied.status_code, denied.json()) == (404, {"code": "not_found"})

        caio = await logged_in(table.caio)
        allowed = streaming(await caio.get(events_url(table.lobby.pk)))
        assert allowed.status_code == 200
        assert (await next_event(allowed))["lobby"]["id"] == str(table.lobby.pk)
        allowed.close()

    run(scenario)


def test_sse_limit_defaults_and_env_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    cases: list[tuple[str, Callable[[], int], int]] = [
        ("SSE_MAX_STREAMS", base_settings.sse_max_streams, 10_000),
        ("SSE_MAX_STREAMS_PER_ACCOUNT", base_settings.sse_max_streams_per_account, 10_000),
        ("SSE_MAX_STREAMS_PER_LOBBY", base_settings.sse_max_streams_per_lobby, 10_000),
        ("SSE_STREAM_MAX_SECONDS", base_settings.sse_stream_max_seconds, 86_400),
    ]
    for name, _, _ in cases:
        monkeypatch.delenv(name, raising=False)
    assert [read() for _, read, _ in cases] == [250, 5, 50, 600]

    for name, read, maximum in cases:
        for good in ("1", str(maximum)):
            monkeypatch.setenv(name, good)
            assert read() == int(good)
        for bad in ("0", "-1", str(maximum + 1), "abc", ""):
            monkeypatch.setenv(name, bad)
            with pytest.raises(ImproperlyConfigured):
                read()
        monkeypatch.delenv(name, raising=False)


def test_settings_load_sse_limits_from_env() -> None:
    backend = Path(__file__).resolve().parent.parent
    env = os.environ.copy()
    env.update(
        {
            "SSE_MAX_STREAMS": "7",
            "SSE_MAX_STREAMS_PER_ACCOUNT": "3",
            "SSE_MAX_STREAMS_PER_LOBBY": "9",
            "SSE_STREAM_MAX_SECONDS": "11",
        }
    )
    code = (
        "from config.settings import base; "
        "print(base.SSE_MAX_STREAMS, base.SSE_MAX_STREAMS_PER_ACCOUNT, "
        "base.SSE_MAX_STREAMS_PER_LOBBY, base.SSE_STREAM_MAX_SECONDS)"
    )
    loaded = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        cwd=backend,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert loaded.returncode == 0, loaded.stderr
    assert loaded.stdout.strip() == "7 3 9 11"

    env["SSE_STREAM_MAX_SECONDS"] = "0"
    refused = subprocess.run(
        [sys.executable, "-c", "from config.settings import base"],
        cwd=backend,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert refused.returncode != 0
    assert "ImproperlyConfigured" in refused.stderr
    assert "SSE_STREAM_MAX_SECONDS" in refused.stderr


# --- configuração do pool (P-37) ---


def test_pool_defaults_and_env_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    env_max = os.environ.get("DB_POOL_MAX")
    monkeypatch.delenv("DB_POOL_MAX", raising=False)
    assert base_settings.db_pool_max() == 20
    pool = cast(dict[str, Any], settings.DATABASES["default"])["OPTIONS"]["pool"]
    assert pool["min_size"] == 4
    assert pool["max_size"] == (20 if env_max is None else int(env_max))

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


async def _all_members(community_id: uuid.UUID, account_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    return set(account_ids)


def test_listener_params_use_database_options_without_pool() -> None:
    db = cast(dict[str, Any], settings.DATABASES["default"])
    options = cast(dict[str, Any], db["OPTIONS"])
    original_options = dict(options)
    original_fields = {key: db[key] for key in ("USER", "PASSWORD", "HOST", "PORT")}
    try:
        db.update({"USER": "u-topo", "PASSWORD": "p-topo", "HOST": "h-topo", "PORT": "5555"})
        options.update(
            {
                "sslmode": "require",
                "assume_role": "x",
                "isolation_level": "read committed",
                "server_side_binding": True,
                "autocommit": False,
                "host": "ignorado",
                "user": "ignorado",
                "password": "ignorado",
                "port": "1",
            }
        )
        params = realtime._listener_params()
        assert params["sslmode"] == "require"
        assert params["connect_timeout"] == 5
        assert (params["host"], params["user"], params["password"], params["port"]) == (
            "h-topo",
            "u-topo",
            "p-topo",
            "5555",
        )
        for key in ("pool", "assume_role", "isolation_level", "server_side_binding", "autocommit"):
            assert key not in params

        options["connect_timeout"] = 9
        assert realtime._listener_params()["connect_timeout"] == 9

        options.clear()
        options["pool"] = original_options["pool"]
        for key in ("USER", "PASSWORD", "HOST", "PORT"):
            db[key] = ""
        empty = realtime._listener_params()
        assert empty["dbname"] == db["NAME"]
        for key in ("user", "password", "host", "port"):
            assert key not in empty
    finally:
        options.clear()
        options.update(original_options)
        db.update(original_fields)


def test_backoff_resets_after_a_stable_connection(monkeypatch: pytest.MonkeyPatch) -> None:
    """Limiar zerado isola o ramo "reconectou e ficou estável" (sem medir os 5 s reais)."""
    monkeypatch.setattr(realtime, "RETRY_STABLE_SECONDS", 0.0)
    delays: list[float] = []
    second_wait = asyncio.Event()

    async def record_sleep(delay: float) -> None:
        delays.append(delay)
        if len(delays) >= 2:
            second_wait.set()
        await asyncio.sleep(0)

    first, second = FakeListener(), FakeListener()
    connector = Connector(OSError("primeira falha"), first, second)

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=connector,
            load=_returning(None),
            members=_all_members,
            sleep=record_sleep,
        )
        try:
            await hub.ensure_ready()
            first.push(RuntimeError("queda depois de estável"))
            await asyncio.wait_for(second_wait.wait(), 2.0)
            assert delays[0] >= realtime.RETRY_INITIAL_SECONDS
            assert delays[1] < 2 * realtime.RETRY_INITIAL_SECONDS
        finally:
            await hub.shutdown()

    asyncio.run(scenario())


def test_asgi_refuses_to_start_without_settings_module() -> None:
    backend = Path(__file__).resolve().parent.parent
    for value in (None, ""):
        env = os.environ.copy()
        if value is None:
            env.pop("DJANGO_SETTINGS_MODULE", None)
        else:
            env["DJANGO_SETTINGS_MODULE"] = value
        result = subprocess.run(
            [sys.executable, "-c", "import config.asgi"],
            cwd=backend,
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        assert result.returncode != 0
        assert "ImproperlyConfigured" in result.stderr
        assert "Defina DJANGO_SETTINGS_MODULE" in result.stderr

    env = os.environ.copy()
    env["DJANGO_SETTINGS_MODULE"] = "config.settings.test"
    ok = subprocess.run(
        [sys.executable, "-c", "import config.asgi"],
        cwd=backend,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert ok.returncode == 0, ok.stderr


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
        hub = realtime.Hub(
            connect=connector,
            load=_returning(None),
            members=_all_members,
            sleep=record_sleep,
        )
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
        hub = realtime.Hub(connect=connector, load=load, members=_all_members, sleep=no_sleep)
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
        hub = realtime.Hub(
            connect=Connector(listener), load=load, members=_all_members, sleep=no_sleep
        )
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
        hub = realtime.Hub(
            connect=Connector(listener), load=load, members=_all_members, sleep=no_sleep
        )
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


def test_subscriber_joining_during_refresh_gets_initial_snapshot() -> None:
    listener = FakeListener()
    lobby_id, community_id = uuid.uuid4(), uuid.uuid4()
    first_id, second_id = uuid.uuid4(), uuid.uuid4()
    members_started = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        return {"id": "lobby"}

    async def members(community: uuid.UUID, accounts: set[uuid.UUID]) -> set[uuid.UUID]:
        nonlocal calls
        calls += 1
        if calls == 1:
            members_started.set()
            await release.wait()
        return set(accounts)

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=Connector(listener),
            load=load,
            members=members,
            sleep=no_sleep,
        )
        try:
            await hub.ensure_ready()
            first_stream = hub.messages(hub.subscribe(lobby_id, community_id, first_id))
            await asyncio.wait_for(members_started.wait(), 2.0)
            second_stream = hub.messages(hub.subscribe(lobby_id, community_id, second_id))
            release.set()
            first_frame = await asyncio.wait_for(anext(first_stream), 2.0)
            second_frame = await asyncio.wait_for(anext(second_stream), 2.0)
            assert json.loads(first_frame.decode()[len("data: ") :]) == {"lobby": {"id": "lobby"}}
            assert json.loads(second_frame.decode()[len("data: ") :]) == {"lobby": {"id": "lobby"}}
        finally:
            await cast(Any, first_stream).aclose()
            await cast(Any, second_stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


async def _wait_until(predicate: Callable[[], bool]) -> None:
    for _ in range(200):
        if predicate():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("condição não alcançada")


def test_listener_backoff_grows_and_keeps_after_immediate_drop() -> None:
    delays: list[float] = []
    third_wait = asyncio.Event()

    async def record_sleep(delay: float) -> None:
        delays.append(delay)
        if len(delays) >= 3:
            third_wait.set()
        await asyncio.sleep(0)

    first, second = FakeListener(), FakeListener()
    connector = Connector(OSError("1"), OSError("2"), first, second)

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=connector,
            load=_returning(None),
            members=_all_members,
            sleep=record_sleep,
        )
        try:
            await hub.ensure_ready()
            first.push(RuntimeError("caiu logo depois de abrir"))
            await asyncio.wait_for(third_wait.wait(), 2.0)
            await _wait_until(lambda: connector.calls >= 4)
            assert delays[0] >= realtime.RETRY_INITIAL_SECONDS
            assert delays[1] >= 2 * realtime.RETRY_INITIAL_SECONDS
            assert delays[2] >= 4 * realtime.RETRY_INITIAL_SECONDS
            assert delays[2] <= 6 * realtime.RETRY_INITIAL_SECONDS
        finally:
            await hub.shutdown()

    asyncio.run(scenario())


def test_listener_reconnect_closes_member_removed_during_gap() -> None:
    first, second = FakeListener(), FakeListener()
    lobby_id, community_id = uuid.uuid4(), uuid.uuid4()
    kept_id, removed_id = uuid.uuid4(), uuid.uuid4()
    active = {kept_id, removed_id}
    state = {"lobby": {"id": "antes"}}

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        return state["lobby"]

    async def members(community: uuid.UUID, accounts: set[uuid.UUID]) -> set[uuid.UUID]:
        return active & accounts

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=Connector(first, second),
            load=load,
            members=members,
            sleep=no_sleep,
        )
        try:
            await hub.ensure_ready()
            removed_stream = hub.messages(hub.subscribe(lobby_id, community_id, removed_id))
            kept_stream = hub.messages(hub.subscribe(lobby_id, community_id, kept_id))
            await asyncio.wait_for(anext(removed_stream), 2.0)
            await asyncio.wait_for(anext(kept_stream), 2.0)

            active.remove(removed_id)
            state["lobby"] = {"id": "depois"}
            first.push(RuntimeError("escuta caiu durante a remoção"))
            assert await asyncio.wait_for(anext(removed_stream), 2.0) == (
                b'data: {"lobby":null}\n\n'
            )
            frame = await asyncio.wait_for(anext(kept_stream), 2.0)
            assert json.loads(frame.decode()[len("data: ") :]) == {"lobby": {"id": "depois"}}
        finally:
            await cast(Any, removed_stream).aclose()
            await cast(Any, kept_stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


def test_slow_subscriber_keeps_only_the_latest_snapshot() -> None:
    listener = FakeListener()
    lobby_id, community_id, account_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    state = {"n": 0}
    loads = 0

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        nonlocal loads
        loads += 1
        return {"n": state["n"]}

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=Connector(listener),
            load=load,
            members=_all_members,
            sleep=no_sleep,
        )
        try:
            await hub.ensure_ready()
            subscriber = hub.subscribe(lobby_id, community_id, account_id)
            stream = hub.messages(subscriber)
            assert json.loads((await anext(stream)).decode()[len("data: ") :]) == {
                "lobby": {"n": 0}
            }

            for n in (1, 2, 3):
                state["n"] = n
                listener.push(json.dumps({"kind": "lobby", "lobby": str(lobby_id)}))

                def reached(expected: int = n) -> bool:
                    return loads == expected + 1

                await _wait_until(reached)
                await _wait_until(subscriber.queue.full)
                await asyncio.sleep(0.01)

            frame = await asyncio.wait_for(anext(stream), 2.0)
            assert json.loads(frame.decode()[len("data: ") :]) == {"lobby": {"n": 3}}
        finally:
            await cast(Any, stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


def test_removed_closes_with_pending_snapshot_drained() -> None:
    listener = FakeListener()
    lobby_id, community_id, account_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        return {"id": "lobby"}

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=Connector(listener),
            load=load,
            members=_all_members,
            sleep=no_sleep,
        )
        try:
            await hub.ensure_ready()
            subscriber = hub.subscribe(lobby_id, community_id, account_id)
            stream = hub.messages(subscriber)
            await anext(stream)
            listener.push(json.dumps({"kind": "lobby", "lobby": str(lobby_id)}))
            await _wait_until(subscriber.queue.full)
            listener.push(
                json.dumps(
                    {
                        "kind": "removed",
                        "community": str(community_id),
                        "account": str(account_id),
                    }
                )
            )
            await _wait_until(lambda: (community_id, account_id) not in hub._by_member)
            assert await asyncio.wait_for(anext(stream), 2.0) == (b'data: {"lobby":null}\n\n')
        finally:
            await cast(Any, stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


def test_delivery_is_serial_per_lobby_even_with_overlapping_notifications() -> None:
    listener = FakeListener()
    lobby_id, community_id, account_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    calls = 0
    first_started = asyncio.Event()
    release = asyncio.Event()
    second_allowed = asyncio.Event()

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        nonlocal calls
        calls += 1
        if calls == 1:
            first_started.set()
            await release.wait()
            return {"id": "velho"}
        await second_allowed.wait()
        return {"id": "novo"}

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=Connector(listener),
            load=load,
            members=_all_members,
            sleep=no_sleep,
        )
        try:
            await hub.ensure_ready()
            subscriber = hub.subscribe(lobby_id, community_id, account_id)
            stream = hub.messages(subscriber)
            await asyncio.wait_for(first_started.wait(), 2.0)
            listener.push(json.dumps({"kind": "lobby", "lobby": str(lobby_id)}))
            await asyncio.sleep(0.02)
            assert calls == 1

            async def next_frame() -> bytes:
                return await anext(stream)

            pending = asyncio.create_task(next_frame())
            release.set()
            first = await asyncio.wait_for(pending, 2.0)
            second_allowed.set()
            second = await asyncio.wait_for(anext(stream), 2.0)
            assert json.loads(first.decode()[len("data: ") :]) == {"lobby": {"id": "velho"}}
            assert json.loads(second.decode()[len("data: ") :]) == {"lobby": {"id": "novo"}}
            assert calls == 2
        finally:
            await cast(Any, stream).aclose()
            await hub.shutdown()

    asyncio.run(scenario())


@pytest.mark.django_db(transaction=True)
def test_member_removed_while_listener_is_being_awaited_gets_404(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    services.join(table.caio, table.lobby.pk)
    bia_id = handle(table.community, table.bia)

    async def remove_during_wait() -> None:
        await sync_to_async(communities.remove_member, thread_sensitive=True)(
            table.ana, table.community.pk, bia_id
        )

    monkeypatch.setattr(realtime.hub, "ensure_ready", remove_during_wait)

    async def scenario() -> None:
        client = await logged_in(table.bia)
        response = await client.get(events_url(table.lobby.pk))
        assert (response.status_code, response.json()) == (404, {"code": "not_found"})
        assert not realtime.hub._subscribers
        assert not realtime.hub._by_member

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_error_after_subscribe_does_not_leak_subscriber(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = 0

    async def fake_auth(account: Account, lobby_id: uuid.UUID) -> uuid.UUID | None:
        nonlocal calls
        calls += 1
        if calls == 1:
            return table.community.pk
        raise RuntimeError("falha na releitura")

    async def already_ready() -> None:
        return None

    monkeypatch.setattr(views, "_authorized_community", fake_auth)
    monkeypatch.setattr(realtime.hub, "ensure_ready", already_ready)

    async def scenario() -> None:
        client = await logged_in(table.bia)
        try:
            await client.get(events_url(table.lobby.pk))
        except RuntimeError:
            pass
        assert calls == 2
        assert not realtime.hub._subscribers
        assert not realtime.hub._by_member

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_response_closed_without_iteration_unsubscribes(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    main_thread = threading.get_ident()
    unsubscribe_threads: list[int] = []
    original_unsubscribe = realtime.hub.unsubscribe

    def spy(subscriber: realtime.Subscriber) -> None:
        unsubscribe_threads.append(threading.get_ident())
        original_unsubscribe(subscriber)

    monkeypatch.setattr(realtime.hub, "unsubscribe", spy)

    async def scenario() -> None:
        client = await logged_in(table.caio)
        response = streaming(await client.get(events_url(table.lobby.pk)))
        assert realtime.hub._subscribers
        response.close()
        assert response.closed is True
        assert not realtime.hub._subscribers
        assert not realtime.hub._by_member

        second = streaming(await client.get(events_url(table.lobby.pk)))
        assert realtime.hub._subscribers
        await asyncio.to_thread(second.close)
        await _wait_until(lambda: not realtime.hub._subscribers)
        assert second.closed is True
        assert not realtime.hub._by_member
        second.close()
        assert unsubscribe_threads and all(thread == main_thread for thread in unsubscribe_threads)

    run(scenario)


def test_membership_ended_notifies_member_before_lobby(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, uuid.UUID, uuid.UUID | None]] = []
    community_id, account_id = uuid.uuid4(), uuid.uuid4()

    def fake_removed(community: uuid.UUID, account: uuid.UUID) -> None:
        calls.append(("removed", community, account))

    def fake_lobby(community: uuid.UUID, account: uuid.UUID | None = None) -> None:
        calls.append(("lobby", community, account))

    monkeypatch.setattr(realtime, "notify_removed", fake_removed)
    monkeypatch.setattr(services, "drop_empty_lobby", fake_lobby)
    services.membership_ended(community_id, account_id)
    assert calls == [("removed", community_id, account_id), ("lobby", community_id, None)]


@pytest.mark.django_db(transaction=True)
def test_subscribe_happens_before_final_authorization(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    subscribed_before_check: list[bool] = []

    async def fake_auth(account: Account, lobby_id: uuid.UUID) -> uuid.UUID | None:
        subscribed_before_check.append(bool(realtime.hub._subscribers))
        return table.community.pk

    async def already_ready() -> None:
        return None

    monkeypatch.setattr(views, "_authorized_community", fake_auth)
    monkeypatch.setattr(realtime.hub, "ensure_ready", already_ready)

    async def scenario() -> None:
        client = await logged_in(table.bia)
        response = streaming(await client.get(events_url(table.lobby.pk)))
        try:
            assert subscribed_before_check == [False, True]
        finally:
            response.close()

    run(scenario)


def test_invalid_notification_is_logged_and_the_listener_continues(
    caplog: pytest.LogCaptureFixture,
) -> None:
    listener = FakeListener()
    lobby_id = uuid.uuid4()
    state = [{"id": "depois"}]

    async def load(requested: uuid.UUID) -> dict[str, Any] | None:
        return state[0]

    async def scenario() -> None:
        hub = realtime.Hub(
            connect=Connector(listener), load=load, members=_all_members, sleep=no_sleep
        )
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


# --- throttle de tentativas SSE (P-42 d) ---


@pytest.mark.django_db(transaction=True)
def test_events_attempts_are_limited_and_refused_with_retry_after(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit_events_per_minute(monkeypatch, "3/min")

    async def scenario() -> None:
        client = await logged_in(table.ana)
        assert [await attempt(client, table.lobby.pk) for _ in range(3)] == [200] * 3

        refused = await client.get(events_url(table.lobby.pk))

        assert refused.status_code == 429
        assert refused.json() == {"code": "throttled"}
        assert refused.headers["Retry-After"] == "60"
        assert realtime.hub._subscribers == {}
        assert realtime.hub._open_streams == set()

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_events_throttle_window_expires_after_its_duration(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = limit_events_per_minute(monkeypatch, "3/min")

    async def scenario() -> None:
        client = await logged_in(table.ana)
        assert [await attempt(client, table.lobby.pk) for _ in range(3)] == [200] * 3
        assert await attempt(client, table.lobby.pk) == 429

        clock.now += 59
        assert await attempt(client, table.lobby.pk) == 429

        clock.now += 1
        assert await attempt(client, table.lobby.pk) == 200

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_events_throttle_refusal_does_not_count(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = limit_events_per_minute(monkeypatch, "3/min")

    async def scenario() -> None:
        client = await logged_in(table.ana)
        assert [await attempt(client, table.lobby.pk) for _ in range(3)] == [200] * 3

        clock.now += 30
        assert [await attempt(client, table.lobby.pk) for _ in range(5)] == [429] * 5

        clock.now += 31
        assert await attempt(client, table.lobby.pk) == 200

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_events_retry_after_counts_from_the_oldest_attempt(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = limit_events_per_minute(monkeypatch, "3/min")

    async def scenario() -> None:
        client = await logged_in(table.ana)
        assert [await attempt(client, table.lobby.pk) for _ in range(2)] == [200] * 2
        clock.now += 10
        assert await attempt(client, table.lobby.pk) == 200

        clock.now += 10
        refused = await client.get(events_url(table.lobby.pk))

        assert refused.status_code == 429
        assert refused.json() == {"code": "throttled"}
        assert refused.headers["Retry-After"] == "40"

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_events_retry_after_rounds_the_fraction_up(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = limit_events_per_minute(monkeypatch, "3/min")

    async def scenario() -> None:
        client = await logged_in(table.ana)
        assert [await attempt(client, table.lobby.pk) for _ in range(3)] == [200] * 3

        clock.now += 20.9
        refused = await client.get(events_url(table.lobby.pk))

        assert refused.status_code == 429
        assert refused.json() == {"code": "throttled"}
        assert refused.headers["Retry-After"] == "40"

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_events_throttle_is_per_account(table: Table, monkeypatch: pytest.MonkeyPatch) -> None:
    limit_events_per_minute(monkeypatch, "3/min")

    async def scenario() -> None:
        ana = await logged_in(table.ana)
        assert [await attempt(ana, table.lobby.pk) for _ in range(3)] == [200] * 3
        assert await attempt(ana, table.lobby.pk) == 429

        bia = await logged_in(table.bia)
        accepted = await bia.get(events_url(table.lobby.pk))
        assert accepted.status_code == 200
        assert "Retry-After" not in accepted.headers
        streaming(accepted).close()

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_unknown_lobby_attempts_are_counted_before_authorization(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit_events_per_minute(monkeypatch, "3/min")
    missing = uuid.uuid4()

    async def scenario() -> None:
        client = await logged_in(table.ana)
        for _ in range(3):
            response = await client.get(events_url(missing))
            assert (response.status_code, response.json()) == (404, {"code": "not_found"})

        refused = await client.get(events_url(table.lobby.pk))

        assert refused.status_code == 429
        assert refused.json() == {"code": "throttled"}
        assert refused.headers["Retry-After"] == "60"

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_non_members_attempts_are_throttled_before_the_404(
    table: Table, monkeypatch: pytest.MonkeyPatch, make_account: Callable[[str], Account]
) -> None:
    limit_events_per_minute(monkeypatch, "3/min")
    outsider = make_account("outro")

    async def scenario() -> None:
        client = await logged_in(outsider)
        for _ in range(3):
            response = await client.get(events_url(table.lobby.pk))
            assert (response.status_code, response.json()) == (404, {"code": "not_found"})

        refused = await client.get(events_url(table.lobby.pk))

        assert refused.status_code == 429
        assert refused.json() == {"code": "throttled"}
        assert refused.headers["Retry-After"] == "60"

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_attempts_refused_by_the_stream_cap_are_counted(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit_events_per_minute(monkeypatch, "6/min")

    async def scenario() -> None:
        client = await logged_in(table.caio)
        opened: list[StreamingHttpResponse] = []
        try:
            for _ in range(5):
                response = streaming(await client.get(events_url(table.lobby.pk)))
                assert response.status_code == 200
                await next_event(response)
                opened.append(response)

            capped = await client.get(events_url(table.lobby.pk))
            assert capped.status_code == 429
            assert capped.json() == {"code": "too_many_streams"}

            refused = await client.get(events_url(table.lobby.pk))
            assert refused.status_code == 429
            assert refused.json() == {"code": "throttled"}
            assert refused.headers["Retry-After"] == "60"
        finally:
            for response in opened:
                response.close()

    run(scenario)


@pytest.mark.django_db(transaction=True)
def test_attempts_refused_by_the_listener_are_counted(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit_events_per_minute(monkeypatch, "1/min")

    async def fail() -> Any:
        raise OSError("banco fora")

    async def sleep(delay: float) -> None:
        await asyncio.sleep(0.01)

    unavailable = realtime.Hub(connect=fail, sleep=sleep)
    monkeypatch.setattr(realtime, "hub", unavailable)
    monkeypatch.setattr(realtime, "READY_TIMEOUT_SECONDS", 0.05)

    async def scenario() -> None:
        try:
            client = await logged_in(table.ana)
            first = await client.get(events_url(table.lobby.pk))
            assert (first.status_code, first.json()) == (
                503,
                {"code": "realtime_unavailable"},
            )

            refused = await client.get(events_url(table.lobby.pk))

            assert refused.status_code == 429
            assert refused.json() == {"code": "throttled"}
            assert refused.headers["Retry-After"] == "60"
        finally:
            await unavailable.shutdown()

    asyncio.run(scenario())


@pytest.mark.django_db(transaction=True)
def test_anonymous_attempts_are_not_counted(table: Table, monkeypatch: pytest.MonkeyPatch) -> None:
    limit_events_per_minute(monkeypatch, "2/min")

    async def scenario() -> None:
        client = AsyncClient()
        for _ in range(3):
            response = await client.get(events_url(table.lobby.pk))
            assert (response.status_code, response.json()) == (403, {"code": "not_authenticated"})

    run(scenario)
    assert not ThrottleHistory.objects.filter(key__startswith="throttle_lobby_events_").exists()


@pytest.mark.django_db(transaction=True)
def test_default_events_rate_is_30_per_minute(
    table: Table, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = FakeClock(1_800_000_000.0)
    monkeypatch.setattr(ScopedRateThrottle, "timer", clock)
    missing = uuid.uuid4()

    async def scenario() -> None:
        client = await logged_in(table.ana)
        for _ in range(30):
            response = await client.get(events_url(missing))
            assert response.status_code == 404

        refused = await client.get(events_url(missing))

        assert refused.status_code == 429
        assert refused.json() == {"code": "throttled"}
        assert refused.headers["Retry-After"] == "60"

    run(scenario)


@pytest.mark.django_db
def test_a_rate_without_attempts_is_a_configuration_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(api_settings.DEFAULT_THROTTLE_RATES, "lobby_events", "0/min")
    request = HttpRequest()
    request.user = AnonymousUser()

    with pytest.raises(ImproperlyConfigured):
        ScopedRateThrottle().allow_for(request, "lobby_events")

    assert not ThrottleHistory.objects.filter(key__startswith="throttle_lobby_events_").exists()

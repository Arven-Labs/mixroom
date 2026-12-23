"""Tempo real do lobby: inscritos, escuta `LISTEN/NOTIFY` e snapshots completos.

A escuta abre uma conexão própria fora do pool do Django e se refaz com backoff. O aviso é
enviado por `pg_notify` dentro da transação da escrita: só chega se ela confirmar. Cada lobby
tem uma única tarefa de leitura por vez, para um snapshot velho nunca chegar depois do novo.
Quem não estava ouvindo recebe um snapshot novo quando a escuta reconecta ou ao conectar o SSE.
"""

import asyncio
import json
import logging
import secrets
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, cast

import psycopg
from asgiref.sync import sync_to_async
from django.conf import settings
from django.db import connection

from .models import Lobby
from .serializers import LobbySerializer

logger = logging.getLogger(__name__)

CHANNEL = "mixroom_lobby"
PING_SECONDS = 15.0
READY_TIMEOUT_SECONDS = 5.0
RETRY_INITIAL_SECONDS = 1.0
RETRY_MAX_SECONDS = 30.0
SNAPSHOT_RETRY_SECONDS = 1.0

_CLOSED_FRAME = b'data: {"lobby":null}\n\n'
_PING_FRAME = b": ping\n\n"

Connect = Callable[[], Awaitable[Any]]
Load = Callable[[uuid.UUID], Awaitable[dict[str, Any] | None]]
Sleep = Callable[[float], Awaitable[None]]


class RealtimeUnavailable(Exception):
    """A escuta deste processo ainda não está pronta para atender o SSE."""


@dataclass(eq=False)
class Subscriber:
    lobby_id: uuid.UUID
    community_id: uuid.UUID
    account_id: uuid.UUID
    queue: asyncio.Queue[bytes | None] = field(default_factory=asyncio.Queue)


def _notify(payload: dict[str, str]) -> None:
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT pg_notify(%s, %s)",
            [CHANNEL, json.dumps(payload, separators=(",", ":"))],
        )


def notify_lobby(lobby_id: uuid.UUID) -> None:
    """Dentro da transação da escrita: o Postgres só entrega o aviso depois do commit."""
    _notify({"kind": "lobby", "lobby": str(lobby_id)})


def notify_removed(community_id: uuid.UUID, account_id: uuid.UUID) -> None:
    """Fecha os streams de quem deixou de ser membro, em todas as réplicas."""
    _notify({"kind": "removed", "community": str(community_id), "account": str(account_id)})


def _snapshot_sync(lobby_id: uuid.UUID) -> dict[str, Any] | None:
    try:
        lobby = Lobby.objects.filter(pk=lobby_id).first()
        if lobby is None:
            return None
        return dict(LobbySerializer(lobby).data)
    finally:
        # Com o pool, fecha devolve a conexão para ele (`putconn` no backend do Django 5.2.20).
        connection.close()


async def _load_snapshot(lobby_id: uuid.UUID) -> dict[str, Any] | None:
    # Fora da thread única do ORM async: cada lobby lê em paralelo, e `_snapshot_sync` fecha a
    # conexão no fim (devolve ao pool), como na medição do ADR 0002.
    return await sync_to_async(_snapshot_sync, thread_sensitive=False)(lobby_id)


async def _connect_listener() -> Any:
    db = cast(dict[str, Any], settings.DATABASES["default"])
    listener = await psycopg.AsyncConnection.connect(
        host=db["HOST"],
        port=db["PORT"],
        dbname=db["NAME"],
        user=db["USER"],
        password=db["PASSWORD"],
        autocommit=True,
        connect_timeout=5,
    )
    try:
        await listener.execute(f"LISTEN {CHANNEL}")
    except BaseException:
        await listener.close()
        raise
    return listener


def _frame(lobby: dict[str, Any] | None) -> bytes:
    payload = json.dumps({"lobby": lobby}, separators=(",", ":"), ensure_ascii=False)
    return f"data: {payload}\n\n".encode()


class Hub:
    """Um por processo. Os testes injetam `connect`, `load` e `sleep` para simular falhas."""

    def __init__(
        self,
        *,
        connect: Connect | None = None,
        load: Load | None = None,
        sleep: Sleep | None = None,
    ) -> None:
        self._connect: Connect = connect or _connect_listener
        self._load: Load = load or _load_snapshot
        self._sleep: Sleep = sleep or asyncio.sleep
        self._subscribers: dict[uuid.UUID, set[Subscriber]] = {}
        self._by_member: dict[tuple[uuid.UUID, uuid.UUID], set[Subscriber]] = {}
        self._listener_task: asyncio.Task[None] | None = None
        self._ready: asyncio.Event | None = None
        self._dirty: set[uuid.UUID] = set()
        self._refreshers: dict[uuid.UUID, asyncio.Task[None]] = {}

    async def ensure_ready(self) -> None:
        if self._listener_task is None or self._listener_task.done():
            self._ready = asyncio.Event()
            self._listener_task = asyncio.create_task(self._listen_forever())
        ready = self._ready
        if ready is None:
            raise RealtimeUnavailable
        try:
            await asyncio.wait_for(ready.wait(), READY_TIMEOUT_SECONDS)
        except TimeoutError as error:
            raise RealtimeUnavailable from error

    def subscribe(
        self, lobby_id: uuid.UUID, community_id: uuid.UUID, account_id: uuid.UUID
    ) -> Subscriber:
        subscriber = Subscriber(lobby_id=lobby_id, community_id=community_id, account_id=account_id)
        self._subscribers.setdefault(lobby_id, set()).add(subscriber)
        self._by_member.setdefault((community_id, account_id), set()).add(subscriber)
        if lobby_id not in self._refreshers:
            self._schedule_refresh(lobby_id)
        return subscriber

    async def messages(self, subscriber: Subscriber) -> AsyncIterator[bytes]:
        try:
            while True:
                try:
                    frame = await asyncio.wait_for(subscriber.queue.get(), PING_SECONDS)
                except TimeoutError:
                    yield _PING_FRAME
                    continue
                if frame is None:
                    yield _CLOSED_FRAME
                    return
                yield frame
        finally:
            self._drop(subscriber)

    def _drop(self, subscriber: Subscriber) -> None:
        group = self._subscribers.get(subscriber.lobby_id)
        if group is not None:
            group.discard(subscriber)
            if not group:
                self._subscribers.pop(subscriber.lobby_id, None)
        key = (subscriber.community_id, subscriber.account_id)
        members = self._by_member.get(key)
        if members is not None:
            members.discard(subscriber)
            if not members:
                self._by_member.pop(key, None)

    def _close(self, subscriber: Subscriber) -> None:
        """Descarta snapshots ainda na fila e encerra: nada novo chega depois do fechamento."""
        self._drop(subscriber)
        while not subscriber.queue.empty():
            subscriber.queue.get_nowait()
        subscriber.queue.put_nowait(None)

    def _close_lobby(self, lobby_id: uuid.UUID) -> None:
        for subscriber in list(self._subscribers.get(lobby_id, ())):
            self._close(subscriber)

    def _close_member(self, community_id: uuid.UUID, account_id: uuid.UUID) -> None:
        key = (community_id, account_id)
        for subscriber in list(self._by_member.get(key, ())):
            self._close(subscriber)

    def _schedule_refresh(self, lobby_id: uuid.UUID) -> None:
        self._dirty.add(lobby_id)
        if lobby_id in self._refreshers:
            return
        self._refreshers[lobby_id] = asyncio.create_task(self._refresh_loop(lobby_id))

    async def _refresh_loop(self, lobby_id: uuid.UUID) -> None:
        try:
            while lobby_id in self._dirty:
                self._dirty.discard(lobby_id)
                if not self._subscribers.get(lobby_id):
                    break
                try:
                    state = await self._load(lobby_id)
                except Exception:
                    logger.exception(
                        "falha ao montar o snapshot do lobby %s; nova tentativa em %.1f s",
                        lobby_id,
                        SNAPSHOT_RETRY_SECONDS,
                    )
                    self._dirty.add(lobby_id)
                    await self._sleep(SNAPSHOT_RETRY_SECONDS)
                    continue
                if not self._subscribers.get(lobby_id):
                    break
                if state is None:
                    self._close_lobby(lobby_id)
                    break
                frame = _frame(state)
                for subscriber in list(self._subscribers.get(lobby_id, ())):
                    subscriber.queue.put_nowait(frame)
        finally:
            self._refreshers.pop(lobby_id, None)

    def _resync_subscribed(self) -> None:
        for lobby_id in list(self._subscribers):
            self._schedule_refresh(lobby_id)

    def _handle_notification(self, payload: str) -> None:
        try:
            data = json.loads(payload)
            if not isinstance(data, dict):
                raise ValueError("payload não é um objeto")
            kind = data.get("kind")
            if kind == "lobby":
                lobby_id = data.get("lobby")
                if not isinstance(lobby_id, str):
                    raise ValueError("lobby ausente")
                self._schedule_refresh(uuid.UUID(lobby_id))
            elif kind == "removed":
                community_id = data.get("community")
                account_id = data.get("account")
                if not isinstance(community_id, str) or not isinstance(account_id, str):
                    raise ValueError("membro ausente")
                self._close_member(uuid.UUID(community_id), uuid.UUID(account_id))
            else:
                logger.warning("notificação de barramento desconhecida: %r", kind)
        except (ValueError, TypeError):
            logger.warning("notificação de barramento inválida; ignorada", exc_info=True)

    async def _listen_forever(self) -> None:
        delay = RETRY_INITIAL_SECONDS
        while True:
            listener: Any = None
            wait = delay + secrets.SystemRandom().uniform(0, delay / 2)
            try:
                listener = await self._connect()
                await listener.execute(f"LISTEN {CHANNEL}")
                if self._ready is not None:
                    self._ready.set()
                delay = RETRY_INITIAL_SECONDS
                wait = delay + secrets.SystemRandom().uniform(0, delay / 2)
                self._resync_subscribed()
                async for notification in listener.notifies():
                    self._handle_notification(str(notification.payload))
                logger.error("escuta do barramento terminou sem erro; reconectando")
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("escuta do barramento falhou; nova tentativa em %.1f s", wait)
            finally:
                if self._ready is not None:
                    self._ready.clear()
                if listener is not None:
                    try:
                        await listener.close()
                    except Exception:
                        logger.exception("falha ao fechar a conexão da escuta")
            await self._sleep(wait)
            delay = min(delay * 2, RETRY_MAX_SECONDS)

    async def shutdown(self) -> None:
        """Só para os testes fecharem as tarefas do processo antes de o loop terminar."""
        listener = self._listener_task
        self._listener_task = None
        if listener is not None:
            listener.cancel()
            try:
                await listener
            except asyncio.CancelledError:
                pass
        for task in list(self._refreshers.values()):
            task.cancel()
        if self._refreshers:
            await asyncio.gather(*self._refreshers.values(), return_exceptions=True)
        self._refreshers.clear()
        self._dirty.clear()
        self._ready = None
        for lobby_id in list(self._subscribers):
            for subscriber in list(self._subscribers[lobby_id]):
                self._close(subscriber)
        self._subscribers.clear()
        self._by_member.clear()


hub = Hub()

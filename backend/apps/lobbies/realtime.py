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
from django.utils import timezone

from apps.communities.selectors import member_account_ids

from . import rules, selectors
from .serializers import LobbySerializer

logger = logging.getLogger(__name__)

CHANNEL = "mixroom_lobby"
PING_SECONDS = 15.0
READY_TIMEOUT_SECONDS = 5.0
RETRY_INITIAL_SECONDS = 1.0
RETRY_MAX_SECONDS = 30.0
RETRY_STABLE_SECONDS = 5.0
SNAPSHOT_RETRY_SECONDS = 1.0

_CLOSED_FRAME = b'data: {"lobby":null}\n\n'
_PING_FRAME = b": ping\n\n"

Connect = Callable[[], Awaitable[Any]]
Load = Callable[[uuid.UUID], Awaitable[dict[str, Any] | None]]
LoadMembers = Callable[[uuid.UUID, set[uuid.UUID]], Awaitable[set[uuid.UUID]]]
Sleep = Callable[[float], Awaitable[None]]


class RealtimeUnavailable(Exception):
    """A escuta deste processo ainda não está pronta para atender o SSE."""


class TooManyStreams(Exception):
    """Teto de conexões SSE do processo, da conta ou do lobby atingido (P-42)."""


def _limit(name: str) -> int:
    return cast(int, getattr(settings, name))


def _new_queue() -> asyncio.Queue[bytes | None]:
    # Um snapshot pendente basta: o mais novo substitui o antigo no broadcast.
    return asyncio.Queue(maxsize=1)


@dataclass(eq=False)
class Subscriber:
    lobby_id: uuid.UUID
    community_id: uuid.UUID
    account_id: uuid.UUID
    deadline: float
    queue: asyncio.Queue[bytes | None] = field(default_factory=_new_queue)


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


def notify_community_deleted(community_id: uuid.UUID) -> None:
    """Fecha os streams de todos os lobbies da comunidade apagada, em todas as réplicas."""
    _notify({"kind": "community_deleted", "community": str(community_id)})


def _snapshot_sync(lobby_id: uuid.UUID) -> dict[str, Any] | None:
    try:
        # Lobby e vagas numa consulta só: encerrado entre duas leituras, sairia com `seats: []`
        # de um lobby que já não existe (P-26).
        lobby = selectors.lobby_with_seats(lobby_id)
        if lobby is None or rules.is_idle(lobby.last_activity_at, timezone.now()):
            return None
        return dict(LobbySerializer(lobby).data)
    finally:
        # Com o pool, fecha devolve a conexão para ele (`putconn` no backend do Django 5.2.20).
        connection.close()


async def _load_snapshot(lobby_id: uuid.UUID) -> dict[str, Any] | None:
    # Fora da thread única do ORM async: cada lobby lê em paralelo, e `_snapshot_sync` fecha a
    # conexão no fim (devolve ao pool), como na medição do ADR 0002.
    return await sync_to_async(_snapshot_sync, thread_sensitive=False)(lobby_id)


def _members_sync(community_id: uuid.UUID, account_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    try:
        return member_account_ids(community_id, account_ids)
    finally:
        connection.close()


async def _load_members(community_id: uuid.UUID, account_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    return await sync_to_async(_members_sync, thread_sensitive=False)(community_id, account_ids)


def _listener_params() -> dict[str, Any]:
    """Usa os mesmos parâmetros de banco do pool, menos o que é só do Django."""
    db = cast(dict[str, Any], settings.DATABASES["default"])
    options = dict(cast(dict[str, Any], db.get("OPTIONS") or {}))
    for django_only in (
        "pool",
        "assume_role",
        "isolation_level",
        "server_side_binding",
        "autocommit",
    ):
        options.pop(django_only, None)
    params: dict[str, Any] = {"dbname": db["NAME"], **options}
    for field_name, key in (
        ("USER", "user"),
        ("PASSWORD", "password"),
        ("HOST", "host"),
        ("PORT", "port"),
    ):
        if db[field_name]:
            params[key] = db[field_name]
    params.setdefault("connect_timeout", 5)
    return params


async def _connect_listener() -> Any:
    return await psycopg.AsyncConnection.connect(
        autocommit=True,
        **_listener_params(),
    )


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
        members: LoadMembers | None = None,
        sleep: Sleep | None = None,
    ) -> None:
        self._connect: Connect = connect or _connect_listener
        self._load: Load = load or _load_snapshot
        self._members: LoadMembers = members or _load_members
        self._sleep: Sleep = sleep or asyncio.sleep
        self._subscribers: dict[uuid.UUID, set[Subscriber]] = {}
        self._by_member: dict[tuple[uuid.UUID, uuid.UUID], set[Subscriber]] = {}
        # Vaga do teto: só sai quando a resposta encerra (close ou fim do gerador), não quando o
        # inscrito deixa o broadcast; resposta presa em `send` continua contada.
        self._open_streams: set[Subscriber] = set()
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
        open_count = len(self._open_streams)
        account_count = sum(
            1 for subscriber in self._open_streams if subscriber.account_id == account_id
        )
        if (
            open_count >= _limit("SSE_MAX_STREAMS")
            or account_count >= _limit("SSE_MAX_STREAMS_PER_ACCOUNT")
            or sum(1 for s in self._open_streams if s.lobby_id == lobby_id)
            >= _limit("SSE_MAX_STREAMS_PER_LOBBY")
        ):
            raise TooManyStreams
        subscriber = Subscriber(
            lobby_id=lobby_id,
            community_id=community_id,
            account_id=account_id,
            deadline=asyncio.get_running_loop().time() + _limit("SSE_STREAM_MAX_SECONDS"),
        )
        self._open_streams.add(subscriber)
        self._subscribers.setdefault(lobby_id, set()).add(subscriber)
        self._by_member.setdefault((community_id, account_id), set()).add(subscriber)
        # Sempre marca dirty: um inscrito que chega durante um refresh em andamento precisa de
        # uma nova passada para entrar em `group`/`members` e receber o snapshot inicial.
        self._schedule_refresh(lobby_id)
        return subscriber

    async def messages(self, subscriber: Subscriber) -> AsyncIterator[bytes]:
        loop = asyncio.get_running_loop()
        deadline = subscriber.deadline
        try:
            while True:
                remaining = deadline - loop.time()
                if remaining <= 0:
                    return
                try:
                    frame = await asyncio.wait_for(
                        subscriber.queue.get(), min(PING_SECONDS, remaining)
                    )
                except TimeoutError:
                    if loop.time() >= deadline:
                        return
                    yield _PING_FRAME
                    continue
                if frame is None:
                    yield _CLOSED_FRAME
                    return
                yield frame
        finally:
            self._release(subscriber)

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

    def _release(self, subscriber: Subscriber) -> None:
        """Termina o stream: devolve a vaga do teto e tira do broadcast."""
        self._open_streams.discard(subscriber)
        self._drop(subscriber)

    def _send(self, subscriber: Subscriber, frame: bytes) -> None:
        if subscriber.queue.full():
            subscriber.queue.get_nowait()
        subscriber.queue.put_nowait(frame)

    def _close(self, subscriber: Subscriber) -> None:
        """Descarta snapshots ainda na fila e encerra: nada novo chega depois do fechamento."""
        self._drop(subscriber)
        while not subscriber.queue.empty():
            subscriber.queue.get_nowait()
        subscriber.queue.put_nowait(None)

    def unsubscribe(self, subscriber: Subscriber) -> None:
        """Desinscreve e encerra (null) se houver quem leia; usado no close da resposta e no 404."""
        self._open_streams.discard(subscriber)
        self._close(subscriber)

    def _close_lobby(self, lobby_id: uuid.UUID) -> None:
        for subscriber in list(self._subscribers.get(lobby_id, ())):
            self._close(subscriber)

    def _close_member(self, community_id: uuid.UUID, account_id: uuid.UUID) -> None:
        key = (community_id, account_id)
        for subscriber in list(self._by_member.get(key, ())):
            self._close(subscriber)

    def _close_community(self, community_id: uuid.UUID) -> None:
        for group in list(self._subscribers.values()):
            for subscriber in list(group):
                if subscriber.community_id == community_id:
                    self._close(subscriber)

    def _schedule_refresh(self, lobby_id: uuid.UUID) -> None:
        self._dirty.add(lobby_id)
        if lobby_id in self._refreshers:
            return
        self._refreshers[lobby_id] = asyncio.create_task(self._refresh_loop(lobby_id))

    async def _refresh_loop(self, lobby_id: uuid.UUID) -> None:
        retry = SNAPSHOT_RETRY_SECONDS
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
                        retry,
                    )
                    self._dirty.add(lobby_id)
                    await self._sleep(retry)
                    retry = min(retry * 2, RETRY_MAX_SECONDS)
                    continue
                if not self._subscribers.get(lobby_id):
                    break
                if state is None:
                    self._close_lobby(lobby_id)
                    break
                group = list(self._subscribers.get(lobby_id, ()))
                try:
                    # Todos os inscritos de um lobby vêm da mesma comunidade (a view lê do lobby).
                    active = await self._members(
                        group[0].community_id, {s.account_id for s in group}
                    )
                except Exception:
                    logger.exception(
                        "falha ao conferir pertencimento do lobby %s; nova tentativa em %.1f s",
                        lobby_id,
                        retry,
                    )
                    self._dirty.add(lobby_id)
                    await self._sleep(retry)
                    retry = min(retry * 2, RETRY_MAX_SECONDS)
                    continue
                retry = SNAPSHOT_RETRY_SECONDS
                for subscriber in group:
                    if subscriber.account_id not in active:
                        self._close(subscriber)
                frame = _frame(state)
                for subscriber in self._subscribers.get(lobby_id, ()):
                    if subscriber.account_id in active:
                        self._send(subscriber, frame)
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
            elif kind == "community_deleted":
                community_id = data.get("community")
                if not isinstance(community_id, str):
                    raise ValueError("comunidade ausente")
                self._close_community(uuid.UUID(community_id))
            else:
                logger.warning("notificação de barramento desconhecida: %r", kind)
        except (ValueError, TypeError):
            logger.warning("notificação de barramento inválida; ignorada", exc_info=True)

    async def _listen_forever(self) -> None:
        delay = RETRY_INITIAL_SECONDS
        while True:
            listener: Any = None
            started: float | None = None
            try:
                listener = await self._connect()
                await listener.execute(f"LISTEN {CHANNEL}")
                if self._ready is not None:
                    self._ready.set()
                started = asyncio.get_running_loop().time()
                self._resync_subscribed()
                async for notification in listener.notifies():
                    self._handle_notification(str(notification.payload))
                logger.error("escuta do barramento terminou sem erro; reconectando")
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("escuta do barramento falhou")
            finally:
                if self._ready is not None:
                    self._ready.clear()
                if listener is not None:
                    try:
                        await listener.close()
                    except Exception:
                        logger.exception("falha ao fechar a conexão da escuta")
            if (
                started is not None
                and asyncio.get_running_loop().time() - started >= RETRY_STABLE_SECONDS
            ):
                delay = RETRY_INITIAL_SECONDS
            wait = delay + secrets.SystemRandom().uniform(0, delay / 2)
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
        self._open_streams.clear()


hub = Hub()

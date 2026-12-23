"""Barramento: uma conexão `LISTEN` por processo e a distribuição em memória.

Quem não está ouvindo perde o evento: não há reenvio nem reconexão (fora do que se mede).
"""

import asyncio
import contextvars
import json
import uuid
from typing import Any

import psycopg
from asgiref.sync import sync_to_async
from django.conf import settings
from django.db import connection
from rest_framework.renderers import JSONRenderer

from apps.lobbies.models import Lobby
from apps.lobbies.serializers import LobbySerializer

subscribers: dict[str, set[asyncio.Queue[str]]] = {}
_listener: "asyncio.Task[None] | None" = None
_listening = asyncio.Event()
_deliveries: "set[asyncio.Task[None]]" = set()


async def ensure_listening() -> None:
    global _listener
    if _listener is None:
        # Contexto limpo: o ouvinte vive mais que o pedido que o criou.
        _listener = asyncio.create_task(_listen(), context=contextvars.Context())
    await asyncio.wait_for(_listening.wait(), 10)


async def _listen() -> None:
    db = settings.DATABASES["default"]
    conn = await psycopg.AsyncConnection.connect(
        host=db["HOST"],
        port=db["PORT"],
        dbname=db["NAME"],
        user=db["USER"],
        password=db["PASSWORD"],
        autocommit=True,
    )
    await conn.execute("LISTEN lobby")
    _listening.set()
    async for notification in conn.notifies():
        data = json.loads(notification.payload)
        if subscribers.get(data["lobby"]):
            task = asyncio.create_task(_deliver(data))
            _deliveries.add(task)
            task.add_done_callback(_deliveries.discard)


async def _deliver(data: dict[str, Any]) -> None:
    """Lê o lobby uma vez e manda o mesmo conteúdo a todos deste processo."""
    state = await sync_to_async(_snapshot, thread_sensitive=False)(data["lobby"])
    message = f'data: {{"id": {json.dumps(data["id"])}, "lobby": {state}}}\n\n'
    for queue in list(subscribers.get(data["lobby"], ())):
        queue.put_nowait(message)


def _snapshot(lobby_id: str) -> str:
    try:
        lobby = Lobby.objects.get(pk=lobby_id)
        return JSONRenderer().render(LobbySerializer(lobby).data).decode()
    finally:
        connection.close()


def notify(lobby_id: uuid.UUID, bench_id: str) -> None:
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT pg_notify('lobby', %s)", [json.dumps({"lobby": str(lobby_id), "id": bench_id})]
        )

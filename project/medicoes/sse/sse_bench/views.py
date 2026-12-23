"""A rota SSE, com a sessão e a checagem de membro reais, e o "pronto" que avisa o barramento."""

import asyncio
import uuid
from collections.abc import AsyncIterator

from asgiref.sync import sync_to_async
from django.conf import settings
from django.db import connection
from django.http import HttpRequest, HttpResponse, HttpResponseBase, StreamingHttpResponse
from rest_framework.request import Request
from rest_framework.response import Response

from apps.communities.selectors import membership_in
from apps.lobbies.models import Lobby
from apps.lobbies.views import ReadyView

from . import hub

PING_SECONDS = 15


def _close_connection() -> None:
    # A conexão é por thread: `connection` só pode ser resolvida dentro da thread que a abriu.
    connection.close()


async def events(request: HttpRequest, lobby_id: uuid.UUID) -> HttpResponseBase:
    user = await request.auser()
    if not user.is_authenticated:
        return HttpResponse(status=403)
    community_id = (
        await Lobby.objects.filter(pk=lobby_id).values_list("community_id", flat=True).afirst()
    )
    if community_id is None or await sync_to_async(membership_in)(user, community_id) is None:
        return HttpResponse(status=404)
    if settings.BENCH_CLOSE_DB:
        await sync_to_async(_close_connection)()

    await hub.ensure_listening()
    key = str(lobby_id)
    queue: asyncio.Queue[str] = asyncio.Queue()
    hub.subscribers.setdefault(key, set()).add(queue)

    async def stream() -> AsyncIterator[str]:
        try:
            yield ": ok\n\n"
            while True:
                try:
                    yield await asyncio.wait_for(queue.get(), PING_SECONDS)
                except TimeoutError:
                    yield ": ping\n\n"
        finally:
            hub.subscribers[key].discard(queue)

    return StreamingHttpResponse(stream(), content_type="text/event-stream")


class BenchReadyView(ReadyView):
    """O `PUT` do produto, e o aviso depois que a transação dele fechou."""

    def put(self, request: Request, lobby_id: uuid.UUID) -> Response:
        response = super().put(request, lobby_id)
        if response.status_code == 200:
            hub.notify(lobby_id, request.headers.get("X-Bench-Id", ""))
        return response

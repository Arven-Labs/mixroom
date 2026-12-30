"""Lobby. A sessão e o CSRF vêm dos padrões do `REST_FRAMEWORK`."""

import asyncio
import math
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import cast

from asgiref.sync import sync_to_async
from django.db import connection, transaction
from django.http import (
    HttpRequest,
    HttpResponseBase,
    JsonResponse,
    StreamingHttpResponse,
)
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import Account
from apps.communities.selectors import membership_in
from apps.throttling.throttle import ScopedRateThrottle
from config.api import PostThrottledView
from config.exceptions import Conflict

from . import realtime, selectors, services
from .serializers import LobbySerializer, ReadySerializer, SwapSerializer, TeamSerializer


@contextmanager
def _refusals() -> Iterator[None]:
    """Cada recusa do serviço vira a sua resposta."""
    try:
        yield
    except (services.LobbyNotFound, services.SeatNotFound) as error:
        raise NotFound from error
    except services.NotAllowed as error:
        raise PermissionDenied from error
    except services.LobbyError as error:
        raise Conflict(code=error.code) from error


def _require_member(request: Request, community_id: uuid.UUID) -> None:
    """Antes de qualquer trava: quem não é membro não encontra a comunidade."""
    if membership_in(cast(Account, request.user), community_id) is None:
        raise NotFound


class CommunityLobbiesView(PostThrottledView):
    throttle_scope = "lobby_create"

    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        _require_member(request, community_id)
        lobbies = selectors.lobbies_of(community_id)
        return Response(LobbySerializer(lobbies, many=True).data)

    def post(self, request: Request, community_id: uuid.UUID) -> Response:
        _require_member(request, community_id)
        # Serializa dentro da transação: a leitura de `seats` fica com a trava da comunidade presa.
        with _refusals(), transaction.atomic():
            lobby = services.create_lobby(cast(Account, request.user), community_id)
            body = LobbySerializer(lobby).data
        return Response(body, status=status.HTTP_201_CREATED)


class LobbyActionView(APIView):
    """Todas as ações dividem um só limite, qualquer que seja o método."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "lobby_action"


class JoinView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals(), transaction.atomic():
            lobby = services.join(cast(Account, request.user), lobby_id)
            body = LobbySerializer(lobby).data
        return Response(body)


class LeaveView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals():
            services.leave(cast(Account, request.user), lobby_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReadyView(LobbyActionView):
    def put(self, request: Request, lobby_id: uuid.UUID) -> Response:
        serializer = ReadySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with _refusals(), transaction.atomic():
            lobby = services.set_ready(
                cast(Account, request.user), lobby_id, serializer.validated_data["ready"]
            )
            body = LobbySerializer(lobby).data
        return Response(body)


class ShuffleView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals(), transaction.atomic():
            lobby = services.shuffle_teams(cast(Account, request.user), lobby_id)
            body = LobbySerializer(lobby).data
        return Response(body)


class TeamView(LobbyActionView):
    def put(self, request: Request, lobby_id: uuid.UUID, member_id: uuid.UUID) -> Response:
        serializer = TeamSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with _refusals(), transaction.atomic():
            lobby = services.set_team(
                cast(Account, request.user),
                lobby_id,
                member_id,
                serializer.validated_data["team"],
            )
            body = LobbySerializer(lobby).data
        return Response(body)


class SwapView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        serializer = SwapSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with _refusals(), transaction.atomic():
            lobby = services.swap_seats(
                cast(Account, request.user),
                lobby_id,
                serializer.validated_data["a"],
                serializer.validated_data["b"],
            )
            body = LobbySerializer(lobby).data
        return Response(body)


class CloseView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals():
            services.close(cast(Account, request.user), lobby_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


def _throttle_events(request: HttpRequest) -> float | None:
    """Segundos até a próxima vaga se a tentativa SSE for recusada; None se aceita."""
    try:
        throttle = ScopedRateThrottle()
        if throttle.allow_for(request, "lobby_events"):
            return None
        return throttle.wait()
    finally:
        # O SSE é longo: fecha a conexão da tentativa para devolvê-la ao pool.
        connection.close()


def _authorize_events(account: Account, lobby_id: uuid.UUID) -> uuid.UUID | None:
    try:
        community_id = selectors.community_of_lobby(lobby_id)
        if community_id is None or membership_in(account, community_id) is None:
            return None
        return community_id
    finally:
        # O SSE é longo: fecha a conexão da autorização para devolvê-la ao pool.
        connection.close()


class _EventsResponse(StreamingHttpResponse):
    """SSE do lobby: remove o inscrito também se a resposta fechar sem ser iterada."""

    def __init__(self, hub: realtime.Hub, subscriber: realtime.Subscriber) -> None:
        self._hub = hub
        self._subscriber = subscriber
        self._loop = asyncio.get_running_loop()
        super().__init__(hub.messages(subscriber), content_type="text/event-stream")

    def close(self) -> None:
        # O ASGI do Django chama response.close() via sync_to_async, fora do event loop.
        try:
            if self._loop.is_closed():
                return
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if running is self._loop:
                self._hub.unsubscribe(self._subscriber)
            else:
                self._loop.call_soon_threadsafe(self._hub.unsubscribe, self._subscriber)
        except RuntimeError:
            pass
        finally:
            super().close()


async def _authorized_community(account: Account, lobby_id: uuid.UUID) -> uuid.UUID | None:
    return await sync_to_async(_authorize_events, thread_sensitive=True)(account, lobby_id)


async def events(request: HttpRequest, lobby_id: uuid.UUID) -> HttpResponseBase:
    """SSE do lobby: snapshots completos; ver `realtime.py` para o barramento."""
    if request.method != "GET":
        not_allowed = JsonResponse({"code": "method_not_allowed"}, status=405)
        not_allowed["Allow"] = "GET"
        return not_allowed
    user = await request.auser()
    if not user.is_authenticated:
        return JsonResponse({"code": "not_authenticated"}, status=403)
    account = user
    # O throttle lê `request.user` no thread síncrono: aponta para a conta que `auser()` já
    # resolveu, sem recarregar a sessão pelo lazy do middleware.
    request.user = account
    wait = await sync_to_async(_throttle_events, thread_sensitive=True)(request)
    if wait is not None:
        refused = JsonResponse({"code": "throttled"}, status=status.HTTP_429_TOO_MANY_REQUESTS)
        refused["Retry-After"] = f"{math.ceil(wait)}"
        return refused
    community_id = await _authorized_community(account, lobby_id)
    if community_id is None:
        return JsonResponse({"code": "not_found"}, status=404)
    try:
        await realtime.hub.ensure_ready()
    except realtime.RealtimeUnavailable:
        return JsonResponse({"code": "realtime_unavailable"}, status=503)
    # Assina antes da última conferência: ou a remoção posterior acha o inscrito para fechar,
    # ou a leitura já a vê e a resposta é 404 sem stream. `finally` cobre cancelamento/erro.
    try:
        subscriber = realtime.hub.subscribe(lobby_id, community_id, account.pk)
    except realtime.TooManyStreams:
        return JsonResponse(
            {"code": "too_many_streams"},
            status=status.HTTP_429_TOO_MANY_REQUESTS,
        )
    handed_over = False
    try:
        if await _authorized_community(account, lobby_id) is None:
            return JsonResponse({"code": "not_found"}, status=404)
        stream_response = _EventsResponse(realtime.hub, subscriber)
        handed_over = True
        return stream_response
    finally:
        if not handed_over:
            realtime.hub.unsubscribe(subscriber)

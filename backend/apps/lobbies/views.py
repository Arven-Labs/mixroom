"""Lobby. A sessão e o CSRF vêm dos padrões do `REST_FRAMEWORK`."""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import cast

from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.accounts.models import Account
from apps.communities.selectors import membership_in
from config.api import PostThrottledView
from config.exceptions import Conflict

from . import selectors, services
from .serializers import LobbySerializer, ReadySerializer, TeamSerializer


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
        with _refusals():
            lobby = services.create_lobby(cast(Account, request.user), community_id)
        return Response(LobbySerializer(lobby).data, status=status.HTTP_201_CREATED)


class LobbyActionView(APIView):
    """As quatro ações dividem um só limite, qualquer que seja o método."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "lobby_action"


class JoinView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals():
            lobby = services.join(cast(Account, request.user), lobby_id)
        return Response(LobbySerializer(lobby).data)


class LeaveView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals():
            services.leave(cast(Account, request.user), lobby_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReadyView(LobbyActionView):
    def put(self, request: Request, lobby_id: uuid.UUID) -> Response:
        serializer = ReadySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with _refusals():
            lobby = services.set_ready(
                cast(Account, request.user), lobby_id, serializer.validated_data["ready"]
            )
        return Response(LobbySerializer(lobby).data)


class ShuffleView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals():
            lobby = services.shuffle_teams(cast(Account, request.user), lobby_id)
        return Response(LobbySerializer(lobby).data)


class TeamView(LobbyActionView):
    def put(self, request: Request, lobby_id: uuid.UUID, account_id: uuid.UUID) -> Response:
        serializer = TeamSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with _refusals():
            lobby = services.set_team(
                cast(Account, request.user),
                lobby_id,
                account_id,
                serializer.validated_data["team"],
            )
        return Response(LobbySerializer(lobby).data)


class CloseView(LobbyActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        with _refusals():
            services.close(cast(Account, request.user), lobby_id)
        return Response(status=status.HTTP_204_NO_CONTENT)

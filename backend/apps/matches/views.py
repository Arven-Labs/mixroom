"""Partidas. A sessão e o CSRF vêm dos padrões do `REST_FRAMEWORK`."""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import cast

from django.db import transaction
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import Account
from apps.communities.selectors import membership_in
from apps.lobbies import services as lobbies
from apps.throttling.throttle import ScopedRateThrottle
from config.exceptions import Conflict

from . import selectors, services
from .serializers import MatchSerializer, ResultSerializer


@contextmanager
def _refusals() -> Iterator[None]:
    """Cada recusa vira a sua resposta, inclusive as do lobby, que iniciar consulta."""
    try:
        yield
    except (services.MatchNotFound, lobbies.LobbyNotFound) as error:
        raise NotFound from error
    except (services.NotAllowed, lobbies.NotAllowed) as error:
        raise PermissionDenied from error
    except services.MatchError as error:
        raise Conflict(code=error.code) from error


class MatchActionView(APIView):
    """As escritas dividem um só limite, qualquer que seja o método."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "match_action"


class LobbyMatchesView(MatchActionView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        # Serializa na transação: a leitura de `players` fica com a trava da comunidade presa.
        with _refusals(), transaction.atomic():
            match = services.start_match(cast(Account, request.user), lobby_id)
            body = MatchSerializer(match).data
        return Response(body, status=status.HTTP_201_CREATED)


class CommunityMatchesView(APIView):
    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        if membership_in(cast(Account, request.user), community_id) is None:
            raise NotFound
        token = request.query_params.get("cursor")
        try:
            cursor = selectors.decode_cursor(token) if token is not None else None
        except selectors.InvalidCursor as error:
            raise ValidationError("cursor") from error
        matches, next_cursor = selectors.history_of(community_id, cursor)
        return Response(
            {
                "matches": MatchSerializer(matches, many=True).data,
                "next_cursor": next_cursor,
            }
        )


class ResultView(MatchActionView):
    def put(self, request: Request, match_id: uuid.UUID) -> Response:
        serializer = ResultSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = serializer.validated_data
        # Serializa na transação: a leitura de `players` fica com a trava da comunidade presa.
        with _refusals():
            match = services.set_result(
                cast(Account, request.user),
                match_id,
                result["score1"],
                result["score2"],
                result["map"],
            )
        with transaction.atomic():
            body = MatchSerializer(match).data
        return Response(body)


class CommunityMatchesClearView(MatchActionView):
    def post(self, request: Request, community_id: uuid.UUID) -> Response:
        with _refusals():
            deleted = services.clear_history(cast(Account, request.user), community_id)
        return Response({"deleted": deleted})


class MatchView(MatchActionView):
    def delete(self, request: Request, match_id: uuid.UUID) -> Response:
        with _refusals():
            services.delete_match(cast(Account, request.user), match_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class CancelView(MatchActionView):
    def post(self, request: Request, match_id: uuid.UUID) -> Response:
        with _refusals():
            services.cancel_match(cast(Account, request.user), match_id)
        return Response(status=status.HTTP_204_NO_CONTENT)

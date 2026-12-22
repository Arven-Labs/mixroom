"""Partidas. A sessão e o CSRF vêm dos padrões do `REST_FRAMEWORK`."""

import uuid

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView


class LobbyMatchesView(APIView):
    def post(self, request: Request, lobby_id: uuid.UUID) -> Response:
        return Response({})


class CommunityMatchesView(APIView):
    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        return Response({"matches": [], "truncated": False})


class ResultView(APIView):
    def put(self, request: Request, match_id: uuid.UUID) -> Response:
        return Response({})


class CancelView(APIView):
    def post(self, request: Request, match_id: uuid.UUID) -> Response:
        return Response({})

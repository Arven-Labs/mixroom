"""Comunidades. A sessão e o CSRF vêm dos padrões do `REST_FRAMEWORK`."""

import uuid
from typing import cast

from rest_framework import status
from rest_framework.exceptions import APIException, NotFound
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import BaseThrottle, ScopedRateThrottle
from rest_framework.views import APIView

from apps.accounts.models import Account

from . import selectors, services
from .serializers import CommunitySerializer, MemberSerializer, NewCommunitySerializer


class CommunityLimit(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_code = "community_limit_reached"


class CommunityListView(APIView):
    throttle_scope = "community_create"

    def get_throttles(self) -> list[BaseThrottle]:
        return [ScopedRateThrottle()] if self.request.method == "POST" else []

    def get(self, request: Request) -> Response:
        memberships = selectors.memberships_of(cast(Account, request.user))
        return Response(CommunitySerializer(memberships, many=True).data)

    def post(self, request: Request) -> Response:
        account = cast(Account, request.user)
        serializer = NewCommunitySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            community = services.create_community(account, serializer.validated_data["name"])
        except services.CommunityLimitReached as error:
            raise CommunityLimit from error
        membership = selectors.membership_in(account, community.pk)
        return Response(CommunitySerializer(membership).data, status=status.HTTP_201_CREATED)


class CommunityDetailView(APIView):
    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        membership = selectors.membership_in(cast(Account, request.user), community_id)
        if membership is None:
            raise NotFound
        members = MemberSerializer(selectors.members_of(community_id), many=True)
        return Response({**CommunitySerializer(membership).data, "members": members.data})

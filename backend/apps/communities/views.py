"""Comunidades e convites. A sessão e o CSRF vêm dos padrões do `REST_FRAMEWORK`."""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import cast

from django.db import transaction
from rest_framework import status
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import BaseThrottle
from rest_framework.views import APIView

from apps.accounts.models import Account
from apps.throttling.throttle import ScopedRateThrottle
from config.api import PostThrottledView
from config.exceptions import Conflict

from . import selectors, services
from .models import Membership, Role
from .serializers import (
    BanSerializer,
    CommunitySerializer,
    FormerMemberSerializer,
    InviteSerializer,
    MemberSerializer,
    NewCommunitySerializer,
    NewInviteSerializer,
    RedeemSerializer,
)


def _membership(request: Request, community_id: uuid.UUID) -> Membership:
    """Quem não é membro recebe 404: a comunidade não existe para ele."""
    membership = selectors.membership_in(cast(Account, request.user), community_id)
    if membership is None:
        raise NotFound
    return membership


def _owner(request: Request, community_id: uuid.UUID) -> Membership:
    # Criar convite relê o papel dentro da trava; listar e revogar confiam nesta leitura, porque o
    # papel de dono ainda não muda (não há transferência).
    membership = _membership(request, community_id)
    if membership.role != Role.OWNER:
        raise PermissionDenied
    return membership


@contextmanager
def _refusals() -> Iterator[None]:
    """Cada recusa de uma mudança de pertencimento vira a sua resposta."""
    try:
        yield
    except services.MemberNotFound as error:
        raise NotFound from error
    except services.NotOwner as error:
        raise PermissionDenied from error
    except services.CommunityError as error:
        raise Conflict(code=error.code) from error


class CommunityListView(PostThrottledView):
    throttle_scope = "community_create"

    def get(self, request: Request) -> Response:
        token = request.query_params.get("cursor")
        try:
            cursor = selectors.decode_cursor(token) if token is not None else None
        except selectors.InvalidCursor as error:
            raise ValidationError("cursor") from error
        memberships, next_cursor = selectors.memberships_of(cast(Account, request.user), cursor)
        return Response(
            {
                "communities": CommunitySerializer(memberships, many=True).data,
                "next_cursor": next_cursor,
            }
        )

    def post(self, request: Request) -> Response:
        serializer = NewCommunitySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            # Serializa na transação: a resposta sai antes do commit e das travas soltas.
            with transaction.atomic():
                membership = services.create_community(
                    cast(Account, request.user), serializer.validated_data["name"]
                )
                body = CommunitySerializer(membership).data
        except services.CommunityError as error:
            raise Conflict(code=error.code) from error
        return Response(body, status=status.HTTP_201_CREATED)


class CommunityDetailView(APIView):
    throttle_scope = "community_change"

    def get_throttles(self) -> list[BaseThrottle]:
        if self.request.method in ("PATCH", "DELETE"):
            return [ScopedRateThrottle()]
        return []

    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        membership = _membership(request, community_id)
        members = MemberSerializer(selectors.members_of(membership), many=True)
        return Response({**CommunitySerializer(membership).data, "members": members.data})

    def patch(self, request: Request, community_id: uuid.UUID) -> Response:
        serializer = NewCommunitySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        # Serializa na transação: a resposta sai antes do commit e das travas soltas.
        with _refusals(), transaction.atomic():
            membership = services.rename_community(
                cast(Account, request.user),
                community_id,
                serializer.validated_data["name"],
            )
            body = CommunitySerializer(membership).data
        return Response(body)

    def delete(self, request: Request, community_id: uuid.UUID) -> Response:
        with _refusals():
            services.delete_community(cast(Account, request.user), community_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class InviteListView(PostThrottledView):
    throttle_scope = "invite_create"

    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        membership = _owner(request, community_id)
        invites = selectors.usable_invites(membership.community_id)
        return Response(InviteSerializer(invites, many=True).data)

    def post(self, request: Request, community_id: uuid.UUID) -> Response:
        membership = _owner(request, community_id)
        serializer = NewInviteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        # Serializa na transação: a resposta sai antes do commit e das travas soltas.
        with _refusals(), transaction.atomic():
            invite, code = services.create_invite(membership, **serializer.validated_data)
            body = {**InviteSerializer(invite).data, "invite_code": code}
        return Response(body, status=status.HTTP_201_CREATED)


class InviteDetailView(APIView):
    def delete(self, request: Request, community_id: uuid.UUID, invite_id: uuid.UUID) -> Response:
        try:
            services.revoke_invite(_owner(request, community_id), invite_id)
        except services.InviteNotFound as error:
            raise NotFound from error
        return Response(status=status.HTTP_204_NO_CONTENT)


class MembershipChangeView(APIView):
    """Sair, remover, banir e desbanir dividem um só limite, qualquer que seja o método.

    Cada método começa por `_membership`, para quem não é membro não chegar a travar nada; o
    serviço relê dentro da trava.
    """

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "membership_change"


class LeaveView(MembershipChangeView):
    def post(self, request: Request, community_id: uuid.UUID) -> Response:
        _membership(request, community_id)
        with _refusals():
            services.leave(cast(Account, request.user), community_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class MemberDetailView(MembershipChangeView):
    def delete(self, request: Request, community_id: uuid.UUID, member_id: uuid.UUID) -> Response:
        _membership(request, community_id)
        with _refusals():
            services.remove_member(cast(Account, request.user), community_id, member_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class BanListView(APIView):
    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        membership = _owner(request, community_id)
        bans = selectors.bans_of(membership.community_id)
        return Response(BanSerializer(bans, many=True).data)


class FormerMemberListView(APIView):
    def get(self, request: Request, community_id: uuid.UUID) -> Response:
        membership = _owner(request, community_id)
        former = selectors.former_members_of(membership.community_id)
        return Response(FormerMemberSerializer(former, many=True).data)


class BanDetailView(MembershipChangeView):
    def put(self, request: Request, community_id: uuid.UUID, member_id: uuid.UUID) -> Response:
        _membership(request, community_id)
        with _refusals():
            services.ban(cast(Account, request.user), community_id, member_id)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def delete(self, request: Request, community_id: uuid.UUID, member_id: uuid.UUID) -> Response:
        _membership(request, community_id)
        with _refusals():
            services.unban(cast(Account, request.user), community_id, member_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class RedeemView(PostThrottledView):
    throttle_scope = "invite_redeem"

    def post(self, request: Request) -> Response:
        serializer = RedeemSerializer(data=request.data)
        # Um código fora do formato não existe: mesma resposta de um desconhecido.
        if not serializer.is_valid():
            raise NotFound
        try:
            # Serializa na transação: a resposta sai antes do commit e das travas soltas.
            with transaction.atomic():
                membership = services.redeem_invite(
                    cast(Account, request.user), serializer.validated_data["invite_code"]
                )
                body = CommunitySerializer(membership).data
        except services.InviteNotFound as error:
            raise NotFound from error
        except services.CommunityError as error:
            raise Conflict(code=error.code) from error
        return Response(body)

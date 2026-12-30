"""Leitura. Tudo parte do pertencimento: quem não é membro não encontra a comunidade."""

import uuid
from datetime import datetime

from django.db.models import F, Q, QuerySet
from django.utils import timezone

from apps.accounts.models import Account
from config.cursors import InvalidCursor, decode, encode

from . import rules
from .models import FormerMember, Invite, Membership


def bans_of(community_id: uuid.UUID) -> QuerySet[FormerMember]:
    return FormerMember.objects.filter(community_id=community_id, banned_at__isnull=False).order_by(
        "banned_at", "pk"
    )


def former_members_of(community_id: uuid.UUID) -> QuerySet[FormerMember]:
    """Quem saiu e não está de volta nem banido: quem a dona ainda pode banir."""
    members = Membership.objects.filter(community_id=community_id).values("account_id")
    return (
        FormerMember.objects.filter(community_id=community_id, banned_at__isnull=True)
        .exclude(account_id__in=members)
        .order_by("left_at", "pk")
    )


def usable_invites(community_id: uuid.UUID) -> QuerySet[Invite]:
    """Os que ainda dão entrada: nem revogados, nem vencidos, nem esgotados."""
    return Invite.objects.filter(
        community_id=community_id,
        revoked_at__isnull=True,
        expires_at__gt=timezone.now(),
        uses__lt=F("max_uses"),
    ).order_by("created_at", "pk")


# Maior inteiro positivo que cabe na coluna `bigint` (pk de Membership).
MAX_BIGINT = 2**63 - 1


def encode_cursor(membership: Membership) -> str:
    return encode(membership.joined_at, str(membership.pk))


def decode_cursor(token: str) -> tuple[datetime, int]:
    """Lê o token que `encode_cursor` emitiu; só a forma canônica vale.

    O cursor não é assinado: é só a posição de uma linha na lista da própria conta.
    """
    joined_at, pk_text = decode(token, rules.COMMUNITY_CURSOR_MAX_LENGTH)
    try:
        pk = int(pk_text)
    except ValueError as error:
        raise InvalidCursor from error
    if str(pk) != pk_text or pk < 1 or pk > MAX_BIGINT:
        raise InvalidCursor
    return joined_at, pk


def memberships_of(
    account: Account, cursor: tuple[datetime, int] | None = None
) -> tuple[list[Membership], str | None]:
    """Uma página das comunidades da conta, da mais antiga para a mais nova.

    O corte por `(joined_at, pk)` não desloca com quem entra ou sai entre páginas.
    """
    query = Membership.objects.filter(account=account).select_related("community")
    if cursor is not None:
        joined_at, membership_id = cursor
        query = query.filter(
            Q(joined_at__gt=joined_at) | Q(joined_at=joined_at, pk__gt=membership_id)
        )
    found = list(query.order_by("joined_at", "pk")[: rules.COMMUNITY_PAGE_SIZE + 1])
    page = found[: rules.COMMUNITY_PAGE_SIZE]
    next_cursor = encode_cursor(page[-1]) if len(found) > rules.COMMUNITY_PAGE_SIZE else None
    return page, next_cursor


def member_account_ids(community_id: uuid.UUID, account_ids: set[uuid.UUID]) -> set[uuid.UUID]:
    """Dos ids pedidos, os que ainda pertencem à comunidade (para o tempo real)."""
    if not account_ids:
        return set()
    return set(
        Membership.objects.filter(
            community_id=community_id, account_id__in=account_ids
        ).values_list("account_id", flat=True)
    )


def membership_in(account: Account, community_id: uuid.UUID) -> Membership | None:
    return (
        Membership.objects.filter(account=account, community_id=community_id)
        .select_related("community")
        .first()
    )


def member_since(account_id: uuid.UUID, community_id: uuid.UUID, since: datetime) -> bool:
    """Se o pertencimento atual dessa conta na comunidade já valia em `since` (P-32)."""
    return Membership.objects.filter(
        account_id=account_id, community_id=community_id, joined_at__lte=since
    ).exists()


def members_of(membership: Membership) -> QuerySet[Membership]:
    """Os membros da comunidade de um pertencimento: só quem tem um chega aqui."""
    return Membership.objects.filter(community_id=membership.community_id).order_by(
        "joined_at", "pk"
    )

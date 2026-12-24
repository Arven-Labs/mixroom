"""Leitura. Tudo parte do pertencimento: quem não é membro não encontra a comunidade."""

import uuid

from django.db.models import F, QuerySet
from django.utils import timezone

from apps.accounts.models import Account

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
        .exclude(account_id__in=members.none())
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


def memberships_of(account: Account) -> QuerySet[Membership]:
    return (
        Membership.objects.filter(account=account)
        .select_related("community")
        .order_by("joined_at", "pk")
    )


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
    return memberships_of(account).filter(community_id=community_id).first()


def members_of(membership: Membership) -> QuerySet[Membership]:
    """Os membros da comunidade de um pertencimento: só quem tem um chega aqui."""
    return Membership.objects.filter(community_id=membership.community_id).order_by(
        "joined_at", "pk"
    )

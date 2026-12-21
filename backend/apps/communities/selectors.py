"""Leitura. Tudo parte do pertencimento: quem não é membro não encontra a comunidade."""

import uuid

from django.db.models import QuerySet

from apps.accounts.models import Account

from .models import Membership


def memberships_of(account: Account) -> QuerySet[Membership]:
    return (
        Membership.objects.filter(account=account)
        .select_related("community")
        .order_by("-joined_at", "pk")
    )


def membership_in(account: Account, community_id: uuid.UUID) -> Membership | None:
    return memberships_of(account).filter(community_id=community_id).first()


def members_of(membership: Membership) -> QuerySet[Membership]:
    """Os membros da comunidade de um pertencimento: só quem tem um chega aqui."""
    return Membership.objects.filter(community_id=membership.community_id).order_by(
        "joined_at", "pk"
    )

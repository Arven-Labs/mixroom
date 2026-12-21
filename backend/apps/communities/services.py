"""Escrita: cada função abre a própria transação."""

from django.db import transaction

from apps.accounts.models import Account

from . import rules
from .models import Community, Membership, Role


class CommunityLimitReached(Exception):
    pass


def create_community(account: Account, name: str) -> Membership:
    """Cria a comunidade com `account` de dona e devolve esse pertencimento.

    O limite é conferido com a linha da conta travada: duas criações simultâneas não o furam.
    """
    with transaction.atomic():
        Account.objects.select_for_update(no_key=True).get(pk=account.pk)
        owned = Membership.objects.filter(account=account, role=Role.OWNER).count()
        if not rules.can_create_community(owned):
            raise CommunityLimitReached
        community = Community.objects.create(name=name)
        membership = Membership.objects.create(
            community=community, account=account, role=Role.MEMBER
        )
    return membership

"""Escrita: cada função abre a própria transação."""

from apps.accounts.models import Account

from .models import Community


class CommunityLimitReached(Exception):
    pass


def create_community(account: Account, name: str) -> Community:
    return Community.objects.create(name=name)

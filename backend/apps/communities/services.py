"""Escrita: cada função abre a própria transação."""

import hashlib
import secrets
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from apps.accounts.models import Account

from . import rules
from .models import Community, Invite, Membership, Role


class CommunityLimitReached(Exception):
    pass


class InviteNotFound(Exception):
    pass


class InviteExpired(Exception):
    pass


class InviteRevoked(Exception):
    pass


class InviteExhausted(Exception):
    pass


class InviteLimitReached(Exception):
    pass


class CommunityFull(Exception):
    pass


def create_invite(
    membership: Membership, max_uses: int, expires_in_days: int
) -> tuple[Invite, str]:
    code = secrets.token_urlsafe(16)
    invite = Invite.objects.create(
        community=membership.community,
        created_by_id=membership.account_id,
        code_hash=hashlib.sha256(code.encode()).hexdigest(),
        expires_at=timezone.now() + timedelta(days=expires_in_days),
        max_uses=max_uses,
    )
    return invite, code


def redeem_invite(account: Account, code: str) -> Membership:
    invite = Invite.objects.get(code_hash=hashlib.sha256(code.encode()).hexdigest())
    membership, _ = Membership.objects.get_or_create(
        community=invite.community, account=account, defaults={"role": Role.MEMBER}
    )
    return membership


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
            community=community, account=account, role=Role.OWNER
        )
    return membership

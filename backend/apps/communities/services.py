"""Escrita: cada função abre a própria transação.

Ordem das travas, para não haver impasse: conta; e convite antes de comunidade.
"""

import hashlib
import secrets
import uuid
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from apps.accounts.models import Account

from . import rules, selectors
from .models import Community, Invite, Membership, Role


class CommunityError(Exception):
    """Recusa de uma regra. `code` é estável e vai na resposta."""

    code = "community_error"


class CommunityLimitReached(CommunityError):
    code = "community_limit_reached"


class InviteLimitReached(CommunityError):
    code = "invite_limit_reached"


class InviteExpired(CommunityError):
    code = "invite_expired"


class InviteRevoked(CommunityError):
    code = "invite_revoked"


class InviteExhausted(CommunityError):
    code = "invite_exhausted"


class CommunityFull(CommunityError):
    code = "community_full"


class OwnerCannotLeave(CommunityError):
    code = "owner_cannot_leave"


class Banned(CommunityError):
    code = "banned"


class NotOwner(Exception):
    pass


class MemberNotFound(Exception):
    """Sem código próprio: responde como qualquer coisa que não existe."""


class InviteNotFound(Exception):
    """Sem código próprio: responde como qualquer coisa que não existe."""


def _hash(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def lock_community(community_id: uuid.UUID) -> Community:
    """Só dentro de uma transação. Quem muda um pertencimento pega esta trava antes."""
    return Community.objects.select_for_update(no_key=True).get(pk=community_id)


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


def create_invite(
    membership: Membership, max_uses: int, expires_in_days: int
) -> tuple[Invite, str]:
    """Devolve o convite e o código, que não fica guardado em claro.

    O papel é relido com a comunidade travada: o objeto de quem chama pode estar velho.
    """
    code = secrets.token_urlsafe(16)
    with transaction.atomic():
        community = lock_community(membership.community_id)
        if not Membership.objects.filter(pk=membership.pk, role=Role.OWNER).exists():
            raise NotOwner
        if not rules.can_create_invite(selectors.usable_invites(community.pk).count()):
            raise InviteLimitReached
        invite = Invite.objects.create(
            community=community,
            created_by_id=membership.account_id,
            code_hash=_hash(code),
            expires_at=timezone.now() + timedelta(days=expires_in_days),
            max_uses=max_uses,
        )
    return invite, code


def revoke_invite(membership: Membership, invite_id: uuid.UUID) -> None:
    """Revogar de novo não muda nada. Só o convite é travado (pelo `UPDATE`)."""
    invite = Invite.objects.filter(pk=invite_id, community_id=membership.community_id)
    if not invite.exists():
        raise InviteNotFound
    invite.filter(revoked_at__isnull=True).update(revoked_at=timezone.now())


def leave(account: Account, community_id: uuid.UUID) -> None:
    return None


def remove_member(actor: Account, community_id: uuid.UUID, account_id: uuid.UUID) -> None:
    return None


def ban(actor: Account, community_id: uuid.UUID, account_id: uuid.UUID) -> None:
    return None


def unban(actor: Account, community_id: uuid.UUID, account_id: uuid.UUID) -> None:
    return None


def redeem_invite(account: Account, code: str) -> Membership:
    """Entra na comunidade do convite. Quem já é membro não gasta uso, com o convite vivo ou não."""
    with transaction.atomic():
        invite = Invite.objects.select_for_update(no_key=True).filter(code_hash=_hash(code)).first()
        if invite is None:
            raise InviteNotFound
        community = lock_community(invite.community_id)
        membership = selectors.membership_in(account, community.pk)
        if membership is not None:
            return membership
        if rules.is_revoked(invite.revoked_at):
            raise InviteRevoked
        if rules.is_expired(invite.expires_at, timezone.now()):
            raise InviteExpired
        if rules.is_used_up(invite.uses, invite.max_uses):
            raise InviteExhausted
        if not rules.has_room(Membership.objects.filter(community=community).count()):
            raise CommunityFull
        membership = Membership.objects.create(
            community=community, account=account, role=Role.MEMBER
        )
        invite.uses += 1
        invite.save(update_fields=["uses"])
    return membership

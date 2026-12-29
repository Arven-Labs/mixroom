"""Escrita: cada função abre a própria transação, menos `locked_member`, que usa a de quem chama.

Ordem das travas, para não haver impasse: conta; depois comunidade; depois convite. Quem cria
comunidade ou resgata convite trava a conta primeiro, então o teto por conta não é furado por
escritas simultâneas. Quem resgata descobre a comunidade sem trava, trava a comunidade e só então
trava o convite (com `no_key=True`), na mesma ordem da exclusão e da saída.

A saída de um membro grava o convite de origem com a comunidade travada, e o Postgres pede
`KEY SHARE` nesse convite; quem trava convite usa `no_key=True`, compatível com `KEY SHARE`:
não tire isso.

Reler depois da trava conta com `READ COMMITTED`, o padrão: a linha travada nunca muda, então em
`REPEATABLE READ` não haveria conflito e se leria o estado de antes (um banido entraria).
"""

import hashlib
import secrets
import uuid
from datetime import timedelta

from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from apps.accounts.models import Account

from . import rules, selectors
from .models import Community, FormerMember, Invite, Membership, Role
from .signals import community_deleted, membership_removed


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
        total = Membership.objects.filter(account=account).count()
        if not rules.can_create_community(owned) or not rules.can_be_in_community(total):
            raise CommunityLimitReached
        community = Community.objects.create(name=name)
        membership = Membership.objects.create(
            community=community, account=account, role=Role.OWNER, member_id=uuid.uuid4()
        )
    return membership


def rename_community(account: Account, community_id: uuid.UUID, name: str) -> Membership:
    """Só a dona renomeia, e o papel é relido com a comunidade travada."""
    with transaction.atomic():
        membership = locked_member(account, community_id)
        if membership.role != Role.OWNER:
            raise NotOwner
        membership.community.name = name
        membership.community.save(update_fields=["name"])
    return membership


def delete_community(account: Account, community_id: uuid.UUID) -> None:
    """Só a dona exclui; a cascata leva membros, convites, lobby e partidas.

    A comunidade é travada antes da cascata (que apaga os convites), na mesma ordem do resgate.
    O aviso sai na mesma transação: só chega ao barramento depois do commit, e quem recebe falha
    desfaz a exclusão inteira.
    """
    with transaction.atomic():
        membership = locked_member(account, community_id)
        if membership.role != Role.OWNER:
            raise NotOwner
        community = membership.community
        community.delete()
        community_deleted.send(sender=Community, community_id=community_id)


def create_invite(
    membership: Membership, max_uses: int, expires_in_days: int
) -> tuple[Invite, str]:
    """Devolve o convite e o código, que não fica guardado em claro.

    O papel é relido com a comunidade travada: o objeto de quem chama pode estar velho.
    """
    code = secrets.token_urlsafe(16)
    with transaction.atomic():
        try:
            community = lock_community(membership.community_id)
        except Community.DoesNotExist as error:
            raise MemberNotFound from error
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
        _prune_dead_invites(community.pk)
    return invite, code


def _prune_dead_invites(community_id: uuid.UUID) -> None:
    """Mantém os `MAX_DEAD_INVITES` convites mortos mais recentes da comunidade (P-23).

    Roda na transação e na trava da comunidade de `create_invite`. Morto é o complemento de
    `usable_invites`: revogado, vencido ou esgotado; o corte é pela criação (`created_at`, `pk`).
    O expurgo vai em lotes para um legado grande não virar um `IN` gigante.
    """
    now = timezone.now()
    dead = Invite.objects.filter(community_id=community_id).filter(
        Q(revoked_at__isnull=False) | Q(expires_at__lte=now) | Q(uses__gte=F("max_uses"))
    )
    ordered = dead.order_by("-created_at", "-pk").values_list("pk", flat=True)
    while batch := list(
        ordered[rules.MAX_DEAD_INVITES : rules.MAX_DEAD_INVITES + rules.DEAD_INVITE_PRUNE_BATCH]
    ):
        Invite.objects.filter(pk__in=batch).delete()


def revoke_invite(membership: Membership, invite_id: uuid.UUID) -> None:
    """Revogar de novo não muda nada. Só o convite é travado (pelo `UPDATE`)."""
    invite = Invite.objects.filter(pk=invite_id, community_id=membership.community_id)
    if not invite.exists():
        raise InviteNotFound
    invite.filter(revoked_at__isnull=True).update(revoked_at=timezone.now())


def locked_member(account: Account, community_id: uuid.UUID) -> Membership:
    """Trava a comunidade e só então lê o pertencimento de quem age.

    A trava dura a transação de quem chama, que pode ser de outro app. Quem não é membro cai antes
    da trava, sem esperar; a leitura de depois decide para quem era membro.
    """
    if selectors.membership_in(account, community_id) is None:
        raise MemberNotFound
    try:
        lock_community(community_id)
    except Community.DoesNotExist as error:
        raise MemberNotFound from error
    membership = selectors.membership_in(account, community_id)
    if membership is None:
        raise MemberNotFound
    return membership


def _locked_owner(actor: Account, community_id: uuid.UUID) -> None:
    if locked_member(actor, community_id).role != Role.OWNER:
        raise NotOwner


def _end_membership(membership: Membership) -> None:
    """A única saída de uma comunidade. Só com a comunidade travada."""
    if membership.role == Role.OWNER:
        raise OwnerCannotLeave
    community_id = membership.community_id
    account_id = membership.account_id
    FormerMember.objects.update_or_create(
        community_id=community_id,
        account_id=account_id,
        defaults={
            "member_id": membership.member_id,
            "invite_id": membership.invite_id,
            "left_at": timezone.now(),
        },
    )
    membership.delete()
    membership_removed.send(sender=Membership, community_id=community_id, account_id=account_id)


def leave(account: Account, community_id: uuid.UUID) -> None:
    with transaction.atomic():
        _end_membership(locked_member(account, community_id))


def remove_member(actor: Account, community_id: uuid.UUID, member_id: uuid.UUID) -> None:
    with transaction.atomic():
        _locked_owner(actor, community_id)
        target = Membership.objects.filter(community_id=community_id, member_id=member_id).first()
        if target is None:
            raise MemberNotFound
        _end_membership(target)


def ban(actor: Account, community_id: uuid.UUID, member_id: uuid.UUID) -> None:
    """Quem ainda é membro sai junto. Banir de novo mantém a data do primeiro banimento."""
    with transaction.atomic():
        _locked_owner(actor, community_id)
        target = Membership.objects.filter(community_id=community_id, member_id=member_id).first()
        if target is not None:
            _end_membership(target)
        former = FormerMember.objects.filter(community_id=community_id, member_id=member_id)
        if not former.exists():
            raise MemberNotFound
        former.filter(banned_at__isnull=True).update(banned_at=timezone.now())


def unban(actor: Account, community_id: uuid.UUID, member_id: uuid.UUID) -> None:
    """Desfazer o que não existe não é erro. A pessoa só volta com um convite."""
    with transaction.atomic():
        _locked_owner(actor, community_id)
        FormerMember.objects.filter(community_id=community_id, member_id=member_id).update(
            banned_at=None
        )


def redeem_invite(account: Account, code: str) -> Membership:
    """Entra na comunidade do convite. Quem já é membro não gasta uso, enquanto o convite existir
    (vivo ou morto).

    Quem já saiu e volta também não gasta, mas precisa de um convite vivo. O `member_id` é o
    mesmo de quando saiu (ADR 0009). Um convite morto podado (P-23) já não é encontrado: 404.
    """
    with transaction.atomic():
        Account.objects.select_for_update(no_key=True).get(pk=account.pk)
        code_hash = _hash(code)
        # A comunidade vem antes do convite, como em toda escrita: um convite criado enquanto a
        # exclusão espera a trava não pode ficar fora do bloqueio e gerar impasse no resgate.
        community_id = (
            Invite.objects.filter(code_hash=code_hash)
            .values_list("community_id", flat=True)
            .first()
        )
        if community_id is None:
            raise InviteNotFound
        try:
            community = lock_community(community_id)
        except Community.DoesNotExist as error:
            raise InviteNotFound from error
        invite = (
            Invite.objects.select_for_update(no_key=True)
            .filter(code_hash=code_hash, community_id=community.pk)
            .first()
        )
        if invite is None:
            raise InviteNotFound
        membership = selectors.membership_in(account, community.pk)
        if membership is not None:
            return membership
        former = FormerMember.objects.filter(community=community, account=account).first()
        if former is not None and former.banned_at is not None:
            raise Banned
        if rules.is_revoked(invite.revoked_at):
            raise InviteRevoked
        if rules.is_expired(invite.expires_at, timezone.now()):
            raise InviteExpired
        if rules.is_used_up(invite.uses, invite.max_uses):
            raise InviteExhausted
        if not rules.can_be_in_community(Membership.objects.filter(account=account).count()):
            raise CommunityLimitReached
        if not rules.has_room(Membership.objects.filter(community=community).count()):
            raise CommunityFull
        membership = Membership.objects.create(
            community=community,
            account=account,
            role=Role.MEMBER,
            invite=invite,
            member_id=former.member_id if former is not None else uuid.uuid4(),
        )
        # O uso conta pessoas: quem já passou por aqui não gasta de novo.
        if former is None:
            invite.uses += 1
            invite.save(update_fields=["uses"])
    return membership

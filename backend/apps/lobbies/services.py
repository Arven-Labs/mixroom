"""Escrita: cada função abre a própria transação.

Criar trava a comunidade; as outras ações travam o lobby. Nenhuma pega as duas; quem um dia
pegar trava a comunidade primeiro. O pertencimento é lido depois da trava, em consulta própria.
"""

import uuid

from django.db import transaction

from apps.accounts.models import Account
from apps.communities.models import Community, Membership, Role
from apps.communities.selectors import membership_in
from apps.communities.services import lock_community

from . import rules
from .models import Lobby, LobbySeat


class LobbyError(Exception):
    """Recusa de uma regra. `code` é estável e vai na resposta."""

    code = "lobby_error"


class LobbyAlreadyOpen(LobbyError):
    code = "lobby_already_open"


class LobbyFull(LobbyError):
    code = "lobby_full"


class NotInLobby(LobbyError):
    code = "not_in_lobby"


class LobbyNotFound(Exception):
    """Sem código próprio: responde como qualquer coisa que não existe."""


class NotAllowed(Exception):
    pass


def _member(account: Account, community_id: uuid.UUID) -> Membership:
    membership = membership_in(account, community_id)
    if membership is None:
        raise LobbyNotFound
    return membership


def _locked(account: Account, lobby_id: uuid.UUID) -> tuple[Lobby, Membership]:
    """O ponto por onde toda ação passa: lobby travado e pertencimento de agora.

    Lobby apagado enquanto se esperava a trava não volta na consulta.
    """
    lobby = Lobby.objects.select_for_update(no_key=True).filter(pk=lobby_id).first()
    if lobby is None:
        raise LobbyNotFound
    return lobby, _member(account, lobby.community_id)


def create_lobby(account: Account, community_id: uuid.UUID) -> Lobby:
    """Quem abre já ocupa a primeira vaga."""
    with transaction.atomic():
        try:
            community = lock_community(community_id)
        except Community.DoesNotExist as error:
            raise LobbyNotFound from error
        membership = _member(account, community.pk)
        if Lobby.objects.filter(community=community).exists():
            raise LobbyAlreadyOpen
        lobby = Lobby.objects.create(community=community, created_by=account)
        LobbySeat.objects.create(lobby=lobby, membership=membership)
    return lobby


def join(account: Account, lobby_id: uuid.UUID) -> Lobby:
    """Quem já tem vaga continua como está."""
    with transaction.atomic():
        lobby, membership = _locked(account, lobby_id)
        seats = LobbySeat.objects.filter(lobby=lobby)
        if not seats.filter(membership=membership).exists():
            if not rules.has_free_seat(seats.count()):
                raise LobbyFull
            LobbySeat.objects.create(lobby=lobby, membership=membership)
    return lobby


def leave(account: Account, lobby_id: uuid.UUID) -> None:
    """Quem não tem vaga sai sem erro. O último a sair apaga o lobby."""
    with transaction.atomic():
        lobby, membership = _locked(account, lobby_id)
        seats = LobbySeat.objects.filter(lobby=lobby)
        seats.filter(membership=membership).delete()
        if not seats.exists():
            lobby.delete()


def set_ready(account: Account, lobby_id: uuid.UUID, ready: bool) -> Lobby:
    with transaction.atomic():
        lobby, membership = _locked(account, lobby_id)
        if not LobbySeat.objects.filter(lobby=lobby, membership=membership).update(ready=ready):
            raise NotInLobby
    return lobby


def close(account: Account, lobby_id: uuid.UUID) -> None:
    """Quem abriu, mesmo já fora, ou o dono da comunidade."""
    with transaction.atomic():
        lobby, membership = _locked(account, lobby_id)
        if lobby.created_by_id != account.pk and membership.role != Role.OWNER:
            raise NotAllowed
        lobby.delete()

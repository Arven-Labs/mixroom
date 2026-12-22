"""Escrita: cada função abre a própria transação."""

import uuid

from apps.accounts.models import Account

from .models import Lobby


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


def create_lobby(account: Account, community_id: uuid.UUID) -> Lobby:
    return Lobby.objects.create(community_id=community_id, created_by=account)


def join(account: Account, lobby_id: uuid.UUID) -> Lobby:
    return Lobby.objects.get(pk=lobby_id)


def leave(account: Account, lobby_id: uuid.UUID) -> None:
    return None


def set_ready(account: Account, lobby_id: uuid.UUID, ready: bool) -> Lobby:
    return Lobby.objects.get(pk=lobby_id)


def close(account: Account, lobby_id: uuid.UUID) -> None:
    return None

"""Escrita: cada função abre a própria transação."""

import uuid

from apps.accounts.models import Account

from .models import Match


class MatchError(Exception):
    """Recusa de uma regra. `code` é estável e vai na resposta."""

    code = "match_error"


class TeamsNotReady(MatchError):
    code = "teams_not_ready"


class MatchInProgress(MatchError):
    code = "match_in_progress"


class MatchFinished(MatchError):
    code = "match_finished"


class MatchNotFound(Exception):
    """Sem código próprio: responde como qualquer coisa que não existe."""


class NotAllowed(Exception):
    pass


def start_match(account: Account, lobby_id: uuid.UUID) -> Match:
    return Match()


def set_result(
    account: Account, match_id: uuid.UUID, score1: int, score2: int, map_name: str
) -> Match:
    return Match()


def cancel_match(account: Account, match_id: uuid.UUID) -> None:
    return None

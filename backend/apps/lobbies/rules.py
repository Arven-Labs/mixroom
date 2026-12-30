"""Regras puras: sem banco nem requisição."""

from datetime import datetime, timedelta

MAX_SEATS = 10
TEAMS = (1, 2)
MAX_TEAM = 5
MIN_TO_SHUFFLE = 2
# Lobby sem escrita aceita por este tempo é considerado parado (P-25).
LOBBY_IDLE_SECONDS = 12 * 60 * 60


def idle_cutoff(now: datetime) -> datetime:
    """Instante de corte: quem não tem atividade depois dele está parado."""
    return now - timedelta(seconds=LOBBY_IDLE_SECONDS)


def is_idle(last_activity_at: datetime, now: datetime) -> bool:
    """O lobby passou de `LOBBY_IDLE_SECONDS` sem atividade."""
    return last_activity_at <= idle_cutoff(now)


def has_free_seat(taken: int) -> bool:
    return taken < MAX_SEATS


def has_free_place(in_team: int) -> bool:
    return in_team < MAX_TEAM


def team_numbers(players: int) -> list[int]:
    """Alternados: com número ímpar, o time 1 fica com a pessoa a mais."""
    return [TEAMS[position % len(TEAMS)] for position in range(players)]

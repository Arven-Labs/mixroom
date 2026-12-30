"""Regras puras: sem banco nem requisição."""

from datetime import datetime, timedelta

# Não vêm do lobby: mudar lá não pode mexer no que já foi jogado.
TEAMS = (1, 2)
MAX_MAP_LENGTH = 32
MAX_SCORE = 99
HISTORY_SIZE = 50
# Base64url de `<data ISO>|<uuid>`, de 83 a 92 caracteres.
HISTORY_CURSOR_MAX_LENGTH = 200
# Partidas encerradas guardadas por comunidade (P-43); o excedente mais antigo sai ao
# registrar ou corrigir um resultado.
HISTORY_MAX = 500
# Partida aberta sem resultado por este tempo desde o início é considerada abandonada (P-25).
MATCH_OPEN_SECONDS = 12 * 60 * 60


def open_cutoff(now: datetime) -> datetime:
    """Instante de corte: partida aberta iniciada até ele está abandonada."""
    return now - timedelta(seconds=MATCH_OPEN_SECONDS)


def is_abandoned(started_at: datetime, ended_at: datetime | None, now: datetime) -> bool:
    """Partida em andamento passou de `MATCH_OPEN_SECONDS` do início (P-25)."""
    return ended_at is None and started_at <= open_cutoff(now)

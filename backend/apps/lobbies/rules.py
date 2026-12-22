"""Regras puras: sem banco nem requisição."""

MAX_SEATS = 10
TEAMS = (1, 2)
MAX_TEAM = 5
MIN_TO_SHUFFLE = 2


def has_free_seat(taken: int) -> bool:
    return taken < MAX_SEATS


def has_free_place(in_team: int) -> bool:
    return in_team < MAX_TEAM


def team_numbers(players: int) -> list[int]:
    """Alternados: com número ímpar, o time 1 fica com a pessoa a mais."""
    return [TEAMS[(position + 1) % len(TEAMS)] for position in range(players)]

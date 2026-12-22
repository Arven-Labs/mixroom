"""Regras puras: sem banco nem requisição."""

MAX_SEATS = 9


def has_free_seat(taken: int) -> bool:
    return taken < MAX_SEATS

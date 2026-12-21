"""Regras puras: sem banco nem requisição."""

MAX_NAME_LENGTH = 60
MAX_COMMUNITIES_AS_OWNER = 5


def can_create_community(owned: int) -> bool:
    return owned < MAX_COMMUNITIES_AS_OWNER

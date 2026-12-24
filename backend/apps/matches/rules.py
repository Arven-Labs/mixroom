"""Regras puras: sem banco nem requisição."""

# Não vêm do lobby: mudar lá não pode mexer no que já foi jogado.
TEAMS = (1, 2)
MAX_MAP_LENGTH = 32
MAX_SCORE = 99
HISTORY_SIZE = 50
# Base64url de `<data ISO>|<uuid>`, cerca de 120 caracteres.
HISTORY_CURSOR_MAX_LENGTH = 200

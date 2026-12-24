"""Regras puras: sem banco nem requisição."""

# Não vêm do lobby: mudar lá não pode mexer no que já foi jogado.
TEAMS = (1, 2)
MAX_MAP_LENGTH = 32
MAX_SCORE = 99
HISTORY_SIZE = 50
# Base64url de `<data ISO>|<uuid>`, de 83 a 92 caracteres.
HISTORY_CURSOR_MAX_LENGTH = 200
# Partidas encerradas guardadas por comunidade (P-43); o excedente mais antigo sai ao
# registrar ou corrigir um resultado.
HISTORY_MAX = 400

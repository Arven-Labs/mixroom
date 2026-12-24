"""Validação de texto de exibição: nome de comunidade e mapa de partida."""

import unicodedata

from django.core.exceptions import ValidationError

REJECTED_CATEGORIES = frozenset({"Cc", "Cf"})
VISIBLE_CATEGORIES = frozenset({"L", "N", "P", "S"})
# Letras e símbolos que existem só para ocupar espaço (invisíveis), fora de Cc/Cf.
INVISIBLE_FILLERS = frozenset("\u3164\u2800\u115f\u1160\uffa0")


def validate_visible_text(value: str) -> None:
    """Recusa controle e formatação em qualquer posição e texto sem caractere visível."""
    if any(unicodedata.category(char) in REJECTED_CATEGORIES for char in value):
        raise ValidationError("texto tem caractere de controle ou formatação", code="invalid")
    if not any(
        unicodedata.category(char)[0] in VISIBLE_CATEGORIES and char not in INVISIBLE_FILLERS
        for char in value
    ):
        raise ValidationError("texto sem caractere visível", code="invalid")

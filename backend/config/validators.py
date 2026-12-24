"""Validação de texto de exibição: nome de comunidade e mapa de partida."""

import unicodedata

from django.core.exceptions import ValidationError

# Controle (Cc), formatação (Cf) e separadores de linha/parágrafo (Zl, Zp) nunca entram.
REJECTED_CATEGORIES = frozenset({"Cc", "Cf", "Zl", "Zp"})
VISIBLE_CATEGORIES = frozenset({"L", "M", "N", "P", "S"})
# Preenchimentos e símbolos sem glifo (invisíveis) fora das categorias recusadas, os conhecidos.
INVISIBLE_FILLERS = frozenset("\u3164\u2800\u115f\u1160\uffa0\u303f\U0001d159")


def validate_visible_text(value: str) -> None:
    """Recusa controle, formatação ou separador em qualquer posição e texto sem visível."""
    if any(unicodedata.category(char) in REJECTED_CATEGORIES for char in value):
        raise ValidationError(
            "texto tem caractere de controle, formatação ou separador", code="invalid"
        )
    if not any(
        unicodedata.category(char)[0] in VISIBLE_CATEGORIES and char not in INVISIBLE_FILLERS
        for char in value
    ):
        raise ValidationError("texto sem caractere visível", code="invalid")

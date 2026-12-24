"""Cursor opaco de paginação: base64url canônico de `<data ISO>|<sufixo>`.

O token não é assinado: é só uma posição. Quem chama confere a posição contra a própria
consulta (conta, comunidade) antes de usá-lo.
"""

import base64
from datetime import UTC, datetime


class InvalidCursor(ValueError):
    """Token fora do formato; quem chama responde 400."""


def encode(at: datetime, tail: str) -> str:
    """Recebe um instante com fuso e grava em UTC canônico, a única forma que `decode` aceita."""
    raw = f"{at.astimezone(UTC).isoformat()}|{tail}".encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def decode(token: str, max_length: int) -> tuple[datetime, str]:
    """Lê o token que `encode` emitiu; só a forma canônica vale."""
    if not token or len(token) > max_length:
        raise InvalidCursor
    try:
        raw = base64.b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True)
        canonical = base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") == token
        at_text, tail = raw.decode("utf-8").split("|")
        parsed = datetime.fromisoformat(at_text)
        at = parsed.astimezone(UTC) if parsed.tzinfo is not None else None
    except (OverflowError, ValueError) as error:
        raise InvalidCursor from error
    if not canonical or at is None or at.isoformat() != at_text:
        raise InvalidCursor
    return at, tail

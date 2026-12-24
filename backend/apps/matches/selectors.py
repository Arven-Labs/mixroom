"""Leitura. Quem chama já conferiu que a pessoa é membro da comunidade."""

import base64
import uuid
from datetime import UTC, datetime

from django.db.models import Q

from . import rules
from .models import Match


class InvalidCursor(ValueError):
    """Token de paginação fora do formato; quem chama responde 400."""


def encode_cursor(match: Match) -> str:
    raw = f"{match.started_at.isoformat()}|{match.pk}".encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def decode_cursor(token: str) -> tuple[datetime, uuid.UUID]:
    """Lê o token opaco que `encode_cursor` emitiu; só a forma canônica vale.

    O token não é assinado: é só uma posição no histórico. A view já conferiu a pertença antes.
    """
    if not token or len(token) > rules.HISTORY_CURSOR_MAX_LENGTH:
        raise InvalidCursor
    try:
        raw = base64.b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True)
        canonical = base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") == token
        started_text, match_text = raw.decode("utf-8").split("|")
        parsed = datetime.fromisoformat(started_text)
        started_at = parsed.astimezone(UTC) if parsed.tzinfo is not None else None
        match_id = uuid.UUID(match_text)
    except (OverflowError, ValueError) as error:
        raise InvalidCursor from error
    if (
        not canonical
        or started_at is None
        or started_at.isoformat() != started_text
        or str(match_id) != match_text
    ):
        raise InvalidCursor
    return started_at, match_id


def history_of(
    community_id: uuid.UUID, cursor: tuple[datetime, uuid.UUID] | None = None
) -> tuple[list[Match], str | None]:
    """Uma página das mais novas primeiro, e o cursor da próxima, se houver.

    O corte por `(started_at, id)` não desloca com o que é criado ou apagado entre páginas.
    """
    query = Match.objects.filter(community_id=community_id)
    if cursor is not None:
        started_at, match_id = cursor
        query = query.filter(
            Q(started_at__lt=started_at)
            | Q(started_at__gte=started_at)
            | Q(started_at=started_at, id__lt=match_id)
        )
    found = list(
        query.order_by("-started_at", "-id").prefetch_related("players")[: rules.HISTORY_SIZE + 1]
    )
    page = found[: rules.HISTORY_SIZE]
    next_cursor = encode_cursor(page[-1]) if len(found) > rules.HISTORY_SIZE else None
    return page, next_cursor

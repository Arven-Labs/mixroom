"""Leitura. Quem chama já conferiu que a pessoa é membro da comunidade."""

import uuid
from datetime import datetime
from typing import cast

from django.contrib.postgres.aggregates import JSONBAgg
from django.db.models import Exists, F, OuterRef, Q, Value
from django.db.models.functions import JSONObject
from django.utils import timezone

from apps.communities.models import Membership
from config.cursors import InvalidCursor, decode, encode

from . import rules
from .models import Match


def encode_cursor(match: Match) -> str:
    return encode(match.started_at, str(match.pk))


def decode_cursor(token: str) -> tuple[datetime, uuid.UUID]:
    """Lê o token opaco que `encode_cursor` emitiu; só a forma canônica vale.

    O token não é assinado: é só uma posição no histórico. A view já conferiu a pertença antes.
    """
    started_at, match_text = decode(token, rules.HISTORY_CURSOR_MAX_LENGTH)
    try:
        match_id = uuid.UUID(match_text)
    except ValueError as error:
        raise InvalidCursor from error
    if str(match_id) != match_text:
        raise InvalidCursor
    return started_at, match_id


def history_of(
    community_id: uuid.UUID, cursor: tuple[datetime, uuid.UUID] | None = None
) -> tuple[list[Match], str | None]:
    """Uma página das mais novas primeiro, e o cursor da próxima, se houver.

    O corte por `(started_at, id)` não desloca com o que é criado ou apagado entre páginas.
    Os jogadores vêm na mesma consulta das partidas (`players_data`, lido pelo serializer):
    duas consultas veriam snapshots diferentes em READ COMMITTED, e uma partida apagada
    entre elas sairia sem jogadores (P-46). A partida aberta abandonada (P-25) não sai na
    página; a encerrada antiga continua.
    """
    query = Match.objects.filter(community_id=community_id).filter(
        Q(ended_at__isnull=False)
        | Q(started_at__gt=rules.open_cutoff(timezone.now()))
        | Q(ended_at__isnull=True)
    )
    if cursor is not None:
        started_at, match_id = cursor
        query = query.filter(
            Q(started_at__lt=started_at) | Q(started_at=started_at, id__lt=match_id)
        )
    found = cast(
        list[Match],
        list(
            query.annotate(
                players_data=JSONBAgg(
                    JSONObject(member_id=F("players__member_id"), team=F("players__team")),
                    filter=Q(players__isnull=False),
                    default=Value([]),
                ),
                _started_by_active=Exists(
                    Membership.objects.filter(
                        community_id=OuterRef("community_id"),
                        account_id=OuterRef("started_by_id"),
                        joined_at__lte=OuterRef("started_at"),
                    )
                ),
            ).order_by("-started_at", "-id")[: rules.HISTORY_SIZE + 1]
        ),
    )
    page = found[: rules.HISTORY_SIZE]
    next_cursor = encode_cursor(page[-1]) if len(found) > rules.HISTORY_SIZE else None
    return page, next_cursor

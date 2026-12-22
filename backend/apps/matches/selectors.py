"""Leitura. Quem chama já conferiu que a pessoa é membro da comunidade."""

import uuid

from . import rules
from .models import Match


def history_of(community_id: uuid.UUID) -> tuple[list[Match], bool]:
    """As mais novas primeiro, e se ficou alguma de fora.

    A partida em andamento é sempre a mais nova, porque só há uma por vez: o corte não a alcança.
    """
    found = list(
        Match.objects.filter(community_id__isnull=not community_id)
        .order_by("-started_at", "-pk")
        .prefetch_related("players")[: rules.HISTORY_SIZE + 1]
    )
    return found[: rules.HISTORY_SIZE], len(found) > rules.HISTORY_SIZE

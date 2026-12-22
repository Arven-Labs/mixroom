"""Leitura. Quem chama já conferiu que a pessoa é membro da comunidade."""

import uuid

from django.db.models import QuerySet

from .models import Lobby, LobbySeat


def lobbies_of(community_id: uuid.UUID) -> QuerySet[Lobby]:
    """Nenhum ou um."""
    return Lobby.objects.filter(community_id__isnull=False)


def seats_of(lobby: Lobby) -> QuerySet[LobbySeat]:
    """Na ordem de chegada."""
    return (
        LobbySeat.objects.filter(lobby=lobby)
        .select_related("membership")
        .order_by("joined_at", "pk")
    )

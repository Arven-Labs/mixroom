"""Leitura. Quem chama já conferiu que a pessoa é membro da comunidade."""

import uuid

from django.db.models import QuerySet

from .models import Lobby, LobbySeat


def lobbies_of(community_id: uuid.UUID) -> QuerySet[Lobby]:
    """Nenhum ou um."""
    return Lobby.objects.filter(community_id=community_id)


def community_of_lobby(lobby_id: uuid.UUID) -> uuid.UUID | None:
    return Lobby.objects.filter(pk=lobby_id).values_list("community_id", flat=True).first()


def seats_of(lobby: Lobby) -> QuerySet[LobbySeat]:
    """Na ordem de chegada."""
    return (
        LobbySeat.objects.filter(lobby=lobby)
        .select_related("membership")
        .order_by("joined_at", "pk")
    )

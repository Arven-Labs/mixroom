"""Leitura. Quem chama já conferiu que a pessoa é membro da comunidade."""

import uuid

from django.contrib.postgres.aggregates import JSONBAgg
from django.db.models import Exists, F, OuterRef, Q, QuerySet, Value
from django.db.models.functions import JSONObject
from django.utils import timezone

from apps.communities.models import Membership

from . import rules
from .models import Lobby, LobbySeat


def _with_seats(lobbies: QuerySet[Lobby]) -> QuerySet[Lobby]:
    """Anota as vagas e `created_by_active` na mesma consulta do lobby (P-26).

    Duas consultas em READ COMMITTED veem snapshots diferentes: um lobby encerrado entre elas
    sairia com `seats: []`, de um lobby que já não existe; e o criador que saísse entre elas
    sairia com `created_by_active: false` mesmo estando entre as vagas lidas.
    """
    return lobbies.annotate(
        _created_by_active=Exists(
            Membership.objects.filter(
                community_id=OuterRef("community_id"),
                account_id=OuterRef("created_by_id"),
                joined_at__lte=OuterRef("created_at"),
            )
        ),
        seats_data=JSONBAgg(
            JSONObject(
                member_id=F("seats__membership__member_id"),
                ready=F("seats__ready"),
                team=F("seats__team"),
                joined_at=F("seats__joined_at"),
            ),
            filter=Q(seats__isnull=False),
            default=Value([]),
            ordering=("seats__joined_at", "seats__pk"),
        ),
    )


def lobbies_of(community_id: uuid.UUID) -> QuerySet[Lobby]:
    """Nenhum ou um; o parado (P-25) já não aparece. Vagas e `created_by_active` anotados."""
    return _with_seats(
        Lobby.objects.filter(
            community_id=community_id, last_activity_at__gt=rules.idle_cutoff(timezone.now())
        )
    )


def lobby_with_seats(lobby_id: uuid.UUID) -> Lobby | None:
    """O lobby (mesmo parado) com vagas e `created_by_active` anotados, numa consulta só."""
    return _with_seats(Lobby.objects.filter(pk=lobby_id)).first()


def community_of_lobby(lobby_id: uuid.UUID) -> uuid.UUID | None:
    return Lobby.objects.filter(pk=lobby_id).values_list("community_id", flat=True).first()


def seats_of(lobby: Lobby) -> QuerySet[LobbySeat]:
    """Na ordem de chegada."""
    return (
        LobbySeat.objects.filter(lobby=lobby)
        .select_related("membership")
        .order_by("joined_at", "pk")
    )

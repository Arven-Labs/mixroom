"""Quem está junto, esperando a partida. Depende das comunidades; o contrário nunca."""

import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone

from . import rules


class Lobby(models.Model):
    """Só existe enquanto está aberto: encerrar apaga."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    community = models.ForeignKey(
        "communities.Community", on_delete=models.CASCADE, related_name="+"
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    # Identidade pública de quem abriu, copiada do pertencimento (ADR 0009).
    created_by_member_id = models.UUIDField(editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    # Última escrita aceita no lobby; o prazo de P-25 conta daqui.
    last_activity_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["community"], name="lobby_one_per_community"),
        ]

    def __str__(self) -> str:
        return str(self.pk)


class LobbySeat(models.Model):
    """A vaga pende do pertencimento: quem deixar de ser membro deixa a vaga junto."""

    lobby = models.ForeignKey(Lobby, on_delete=models.CASCADE, related_name="seats")
    membership = models.ForeignKey(
        "communities.Membership", on_delete=models.CASCADE, related_name="+"
    )
    ready = models.BooleanField(default=False)
    # 1 ou 2; nulo é quem ainda não está num time.
    team = models.PositiveSmallIntegerField(null=True, blank=True)
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["lobby", "membership"], name="lobby_seat_one_per_member"
            ),
            # O nulo passa: CHECK só recusa o que é falso.
            models.CheckConstraint(
                condition=models.Q(team__in=rules.TEAMS), name="lobby_seat_team_known"
            ),
        ]

    def __str__(self) -> str:
        return str(self.pk)

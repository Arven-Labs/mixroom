"""O que foi jogado. Não aponta para o lobby, que é apagado; ninguém depende daqui."""

import uuid

from django.conf import settings
from django.db import models

from . import rules


class Match(models.Model):
    """Um mapa jogado. Sem `ended_at` é a partida em andamento."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    community = models.ForeignKey(
        "communities.Community", on_delete=models.CASCADE, related_name="+"
    )
    started_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    started_at = models.DateTimeField(auto_now_add=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    map_name = models.CharField(max_length=rules.MAX_MAP_LENGTH, blank=True, default="")
    score1 = models.PositiveSmallIntegerField(null=True, blank=True)
    score2 = models.PositiveSmallIntegerField(null=True, blank=True)

    def __str__(self) -> str:
        return str(self.pk)


class MatchPlayer(models.Model):
    """Pende da conta, e não do pertencimento: o histórico sobrevive à saída."""

    match = models.ForeignKey(Match, on_delete=models.CASCADE, related_name="players")
    account = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    team = models.PositiveSmallIntegerField()

    def __str__(self) -> str:
        return str(self.pk)

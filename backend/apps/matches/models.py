"""O que foi jogado. Não aponta para o lobby, que é apagado.

Contas, comunidades e lobby não dependem daqui.
"""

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
    # Identidade pública de quem iniciou, na comunidade (ADR 0009).
    started_by_member_id = models.UUIDField(editable=False)
    started_at = models.DateTimeField(auto_now_add=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    map_name = models.CharField(max_length=rules.MAX_MAP_LENGTH, blank=True, default="")
    score1 = models.PositiveSmallIntegerField(null=True, blank=True)
    score2 = models.PositiveSmallIntegerField(null=True, blank=True)

    class Meta:
        indexes = [
            models.Index(
                fields=["community", "-started_at", "-id"], name="match_community_recent_idx"
            )
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["community"],
                condition=models.Q(ended_at__isnull=True),
                name="match_one_open_per_community",
            ),
            # Os `isnull` são explícitos: uma CHECK que dá nulo aceita a linha.
            models.CheckConstraint(
                condition=models.Q(ended_at__isnull=True, score1__isnull=True, score2__isnull=True)
                | models.Q(ended_at__isnull=False, score1__isnull=False, score2__isnull=False),
                name="match_result_whole",
            ),
            models.CheckConstraint(
                condition=models.Q(score1__lte=rules.MAX_SCORE, score2__lte=rules.MAX_SCORE),
                name="match_score_within",
            ),
            models.CheckConstraint(
                condition=models.Q(ended_at__isnull=True) | ~models.Q(map_name=""),
                name="match_finished_has_map",
            ),
        ]

    def __str__(self) -> str:
        return str(self.pk)


class MatchPlayer(models.Model):
    """Pende da conta, e não do pertencimento: o histórico sobrevive à saída."""

    match = models.ForeignKey(Match, on_delete=models.CASCADE, related_name="players")
    account = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    # Identidade pública do jogador na comunidade, copiada ao iniciar (ADR 0009).
    member_id = models.UUIDField(editable=False)
    team = models.PositiveSmallIntegerField()

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["match", "account"], name="match_player_one_per_account"
            ),
            models.CheckConstraint(
                condition=models.Q(team__in=rules.TEAMS), name="match_player_team_known"
            ),
        ]

    def __str__(self) -> str:
        return str(self.pk)

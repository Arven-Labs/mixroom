from typing import Any

from rest_framework import serializers

from config.validators import validate_visible_text

from . import rules
from .models import Match, MatchPlayer


class HistoryQuerySerializer(serializers.Serializer):
    cursor = serializers.CharField(
        required=False,
        allow_blank=False,
        max_length=rules.HISTORY_CURSOR_MAX_LENGTH,
    )


class ResultSerializer(serializers.Serializer):
    score1 = serializers.IntegerField(min_value=0, max_value=rules.MAX_SCORE)
    score2 = serializers.IntegerField(min_value=0, max_value=rules.MAX_SCORE)
    map = serializers.CharField(max_length=rules.MAX_MAP_LENGTH, validators=[validate_visible_text])


class PlayerSerializer(serializers.ModelSerializer):
    account_id = serializers.UUIDField()

    class Meta:
        model = MatchPlayer
        fields = ["account_id", "team"]


class MatchSerializer(serializers.ModelSerializer):
    community_id = serializers.UUIDField()
    started_by = serializers.UUIDField(source="started_by_id")
    map = serializers.CharField(source="map_name")
    # O nome é o da resposta; `Field` já tem um atributo `source`, e o mypy reclama da troca.
    source = serializers.SerializerMethodField()  # type: ignore[assignment]
    players = serializers.SerializerMethodField()

    class Meta:
        model = Match
        fields = [
            "id",
            "community_id",
            "started_by",
            "started_at",
            "ended_at",
            "map",
            "score1",
            "score2",
            "source",
            "players",
        ]

    def get_source(self, match: Match) -> str:
        """Todo resultado é digitado; o do servidor de jogo ainda não existe."""
        return "manual"

    def get_players(self, match: Match) -> list[Any]:
        # Ordenado aqui, e não na consulta, para aproveitar o que a lista já trouxe.
        players = sorted(match.players.all(), key=lambda p: (p.team, str(p.account_id)))
        return list(PlayerSerializer(players, many=True).data)

from typing import Any

from rest_framework import serializers

from apps.communities.selectors import member_since
from config.validators import validate_visible_text

from . import rules
from .models import Match, MatchPlayer


class ResultSerializer(serializers.Serializer):
    score1 = serializers.IntegerField(min_value=0, max_value=rules.MAX_SCORE)
    score2 = serializers.IntegerField(min_value=0, max_value=rules.MAX_SCORE)
    map = serializers.CharField(max_length=rules.MAX_MAP_LENGTH, validators=[validate_visible_text])


_NOT_ANNOTATED = object()


class PlayerSerializer(serializers.ModelSerializer):
    member_id = serializers.UUIDField()

    class Meta:
        model = MatchPlayer
        fields = ["member_id", "team"]


class MatchSerializer(serializers.ModelSerializer):
    community_id = serializers.UUIDField()
    started_by = serializers.UUIDField(source="started_by_member_id")
    started_by_active = serializers.SerializerMethodField()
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
            "started_by_active",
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

    def get_started_by_active(self, match: Match) -> bool:
        annotated: Any = getattr(match, "_started_by_active", _NOT_ANNOTATED)
        if annotated is not _NOT_ANNOTATED:
            return bool(annotated)
        return member_since(match.started_by_id, match.community_id, match.started_at) or True

    def get_players(self, match: Match) -> list[Any]:
        # O histórico anota `players_data` na mesma consulta das partidas (P-46); nas respostas
        # de escrita a relação é consultada aqui, ainda dentro da transação da view (P-26/P-47).
        # Ordenado aqui, e não na consulta, para aproveitar o que a lista já trouxe.
        snapshot: Any = getattr(match, "players_data", _NOT_ANNOTATED)
        if snapshot is _NOT_ANNOTATED:
            players: list[Any] = sorted(
                match.players.all(), key=lambda p: (p.team, str(p.member_id))
            )
        else:
            players = sorted(snapshot, key=lambda p: (p["team"], str(p["member_id"])))
        return list(PlayerSerializer(players, many=True).data)

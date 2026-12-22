from typing import Any

from rest_framework import serializers

from . import rules, selectors
from .models import Lobby, LobbySeat


class ReadySerializer(serializers.Serializer):
    ready = serializers.BooleanField()


class TeamSerializer(serializers.Serializer):
    team = serializers.IntegerField(
        min_value=min(rules.TEAMS) - 1, max_value=max(rules.TEAMS) + 1, allow_null=True
    )


class SeatSerializer(serializers.ModelSerializer):
    account_id = serializers.UUIDField(source="membership.account_id")

    class Meta:
        model = LobbySeat
        fields = ["account_id", "ready", "team", "joined_at"]


class LobbySerializer(serializers.ModelSerializer):
    community_id = serializers.UUIDField()
    created_by = serializers.UUIDField(source="created_by_id")
    seats = serializers.SerializerMethodField()

    class Meta:
        model = Lobby
        fields = ["id", "community_id", "created_by", "created_at", "seats"]

    def get_seats(self, lobby: Lobby) -> list[Any]:
        return list(SeatSerializer(selectors.seats_of(lobby), many=True).data)

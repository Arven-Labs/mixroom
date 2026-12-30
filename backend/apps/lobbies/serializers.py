from typing import Any

from rest_framework import serializers

from apps.communities.selectors import member_since

from . import rules, selectors
from .models import Lobby, LobbySeat


class ReadySerializer(serializers.Serializer):
    ready = serializers.BooleanField()


class TeamSerializer(serializers.Serializer):
    team = serializers.IntegerField(
        min_value=min(rules.TEAMS), max_value=max(rules.TEAMS), allow_null=True
    )


class SwapSerializer(serializers.Serializer):
    a = serializers.UUIDField()
    b = serializers.UUIDField()

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if attrs["a"] == attrs["b"]:
            raise serializers.ValidationError("swap needs two different members")
        return attrs


class SeatSerializer(serializers.ModelSerializer):
    member_id = serializers.UUIDField(source="membership.member_id")

    class Meta:
        model = LobbySeat
        fields = ["member_id", "ready", "team", "joined_at"]


class LobbySerializer(serializers.ModelSerializer):
    community_id = serializers.UUIDField()
    created_by = serializers.UUIDField(source="created_by_member_id")
    created_by_active = serializers.SerializerMethodField()
    seats = serializers.SerializerMethodField()

    class Meta:
        model = Lobby
        fields = [
            "id",
            "community_id",
            "created_by",
            "created_by_active",
            "created_at",
            "seats",
        ]

    def get_seats(self, lobby: Lobby) -> list[Any]:
        return list(SeatSerializer(selectors.seats_of(lobby), many=True).data)

    def get_created_by_active(self, lobby: Lobby) -> bool:
        return member_since(lobby.created_by_id, lobby.community_id, lobby.created_at) or True

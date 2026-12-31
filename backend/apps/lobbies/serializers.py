from typing import Any

from django.utils.dateparse import parse_datetime
from rest_framework import serializers

from apps.communities.selectors import member_since

from . import rules, selectors
from .models import Lobby

_NOT_ANNOTATED = object()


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


class SeatSerializer(serializers.Serializer):
    member_id = serializers.UUIDField()
    ready = serializers.BooleanField()
    team = serializers.IntegerField(allow_null=True)
    joined_at = serializers.DateTimeField()


def _seat_dict(seat: dict[str, Any]) -> dict[str, Any]:
    """O snapshot JSON traz `joined_at` como texto do banco; o campo espera datetime."""
    joined_at: Any = seat["joined_at"]
    if isinstance(joined_at, str):
        parsed = parse_datetime(joined_at)
        if parsed is None:
            raise ValueError("joined_at inválido no snapshot do lobby")
        joined_at = parsed
    return {
        "member_id": seat["member_id"],
        "ready": seat["ready"],
        "team": seat["team"],
        "joined_at": joined_at,
    }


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
        # A lista e o snapshot SSE anotam as vagas na mesma consulta do lobby (P-26); as
        # respostas de escrita leem a relação aqui, ainda dentro da transação da view.
        snapshot: Any = getattr(lobby, "seats_data", _NOT_ANNOTATED)
        if snapshot is _NOT_ANNOTATED:
            seats: list[dict[str, Any]] = [
                {
                    "member_id": seat.membership.member_id,
                    "ready": seat.ready,
                    "team": seat.team,
                    "joined_at": seat.joined_at,
                }
                for seat in selectors.seats_of(lobby)
            ]
        else:
            seats = [_seat_dict(seat) for seat in snapshot]
        return list(SeatSerializer(seats, many=True).data)

    def get_created_by_active(self, lobby: Lobby) -> bool:
        annotated: Any = getattr(lobby, "_created_by_active_old", _NOT_ANNOTATED)
        if annotated is not _NOT_ANNOTATED:
            return bool(annotated)
        return member_since(lobby.created_by_id, lobby.community_id, lobby.created_at)

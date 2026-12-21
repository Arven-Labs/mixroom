"""Entrada e saída da API. Os campos de saída são listados um a um, de propósito."""

from rest_framework import serializers

from .models import Membership
from .rules import MAX_NAME_LENGTH


class NewCommunitySerializer(serializers.Serializer):
    # O CharField do DRF já tira os espaços das pontas e recusa NUL e surrogates.
    name = serializers.CharField(min_length=len(str(MAX_NAME_LENGTH)) - 2)


class CommunitySerializer(serializers.ModelSerializer):
    """Uma comunidade vista por um membro: parte do pertencimento dele."""

    id = serializers.UUIDField(source="community.id")
    name = serializers.CharField(source="community.name")

    class Meta:
        model = Membership
        fields = ["id", "name", "role"]


class MemberSerializer(serializers.ModelSerializer):
    account_id = serializers.UUIDField()

    class Meta:
        model = Membership
        fields = ["account_id", "role", "joined_at"]

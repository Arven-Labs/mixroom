"""Entrada e saída da API. Os campos de saída são listados um a um, de propósito."""

from rest_framework import serializers

from config.validators import validate_visible_text

from .models import FormerMember, Invite, Membership
from .rules import (
    DEFAULT_INVITE_DAYS,
    DEFAULT_INVITE_USES,
    MAX_INVITE_DAYS,
    MAX_INVITE_USES,
    MAX_NAME_LENGTH,
)

# 16 bytes em base64 sem preenchimento (`secrets.token_urlsafe(16)`).
INVITE_CODE_PATTERN = r"^[A-Za-z0-9_-]{22}\Z"


class NewInviteSerializer(serializers.Serializer):
    max_uses = serializers.IntegerField(
        min_value=1, max_value=MAX_INVITE_USES, default=DEFAULT_INVITE_USES
    )
    expires_in_days = serializers.IntegerField(
        min_value=1, max_value=MAX_INVITE_DAYS, default=DEFAULT_INVITE_DAYS
    )


class RedeemSerializer(serializers.Serializer):
    invite_code = serializers.RegexField(INVITE_CODE_PATTERN)


class InviteSerializer(serializers.ModelSerializer):
    """Sem o código e sem o hash."""

    class Meta:
        model = Invite
        fields = ["id", "expires_at", "max_uses", "uses"]


class NewCommunitySerializer(serializers.Serializer):
    # O CharField do DRF já tira os espaços das pontas e recusa NUL e surrogates.
    name = serializers.CharField(max_length=MAX_NAME_LENGTH, validators=[validate_visible_text])


class CommunitySerializer(serializers.ModelSerializer):
    """Uma comunidade vista por um membro: parte do pertencimento dele."""

    id = serializers.UUIDField(source="community.id")
    name = serializers.CharField(source="community.name")

    class Meta:
        model = Membership
        fields = ["id", "name", "role"]


class BanSerializer(serializers.ModelSerializer):
    account_id = serializers.UUIDField()

    class Meta:
        model = FormerMember
        fields = ["account_id", "banned_at"]


class FormerMemberSerializer(serializers.ModelSerializer):
    account_id = serializers.UUIDField()
    # O FK do modelo é `invite`; declarado para ler `invite_id` (nulo se o convite foi apagado).
    invite_id = serializers.UUIDField(allow_null=True)

    class Meta:
        model = FormerMember
        fields = ["account_id", "left_at", "invite_id", "banned_at"]


class MemberSerializer(serializers.ModelSerializer):
    account_id = serializers.UUIDField()

    class Meta:
        model = Membership
        fields = ["account_id", "role", "joined_at"]

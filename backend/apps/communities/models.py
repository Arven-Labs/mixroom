"""Comunidade e quem pertence a ela. O dono é só o papel do pertencimento."""

import uuid

from django.conf import settings
from django.db import models

from .rules import MAX_NAME_LENGTH


class Role(models.TextChoices):
    OWNER = "owner"
    MEMBER = "member"


class Community(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=MAX_NAME_LENGTH)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=~models.Q(name=""), name="community_name_not_empty"),
        ]

    def __str__(self) -> str:
        return str(self.pk)


class Invite(models.Model):
    """Convite de uma comunidade. O código só existe em claro na resposta que o cria."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    community = models.ForeignKey(Community, on_delete=models.CASCADE, related_name="invites")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    code_hash = models.CharField(max_length=64)
    expires_at = models.DateTimeField()
    max_uses = models.PositiveSmallIntegerField()
    uses = models.PositiveSmallIntegerField(default=0)
    revoked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["code_hash"], name="invite_code_hash_unique"),
            models.CheckConstraint(
                condition=models.Q(max_uses__gte=1) & models.Q(uses__lte=models.F("max_uses")),
                name="invite_uses_within_max",
            ),
        ]

    def __str__(self) -> str:
        return str(self.pk)


class Membership(models.Model):
    community = models.ForeignKey(Community, on_delete=models.CASCADE, related_name="memberships")
    account = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="memberships"
    )
    # Identidade pública nesta comunidade (ADR 0009): opaca e imutável; quem gera é o serviço.
    member_id = models.UUIDField(unique=True, editable=False)
    role = models.CharField(max_length=16, choices=Role.choices)
    # Por qual convite entrou. A dona não entra por convite.
    invite = models.ForeignKey(
        Invite, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["community", "account"], name="membership_community_account_unique"
            ),
            models.UniqueConstraint(
                fields=["community"],
                condition=models.Q(role=Role.OWNER),
                name="membership_one_owner_per_community",
            ),
            models.CheckConstraint(
                condition=models.Q(role__in=Role.values), name="membership_role_known"
            ),
        ]

    def __str__(self) -> str:
        return str(self.pk)


class FormerMember(models.Model):
    """Quem já saiu da comunidade alguma vez (pode ter voltado). O banimento é um estado dela.

    Quem tem linha aqui volta sem gastar uso do convite.
    """

    community = models.ForeignKey(Community, on_delete=models.CASCADE, related_name="+")
    account = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    # A mesma identidade pública da Membership, copiada na saída e reusada na volta (ADR 0009).
    member_id = models.UUIDField(unique=True, editable=False)
    invite = models.ForeignKey(
        Invite, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    left_at = models.DateTimeField()
    banned_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["community", "account"], name="former_member_community_account_unique"
            ),
        ]

    def __str__(self) -> str:
        return str(self.pk)

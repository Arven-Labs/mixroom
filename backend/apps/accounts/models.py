"""Conta local: a identidade vem de fora (ADR 0001), aqui só a chave e um id próprio."""

import uuid

from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.db import models


class AccountManager(BaseUserManager["Account"]):
    def create_account(self, iss: str, sub: str) -> "Account":
        account = self.model(iss=iss, sub=sub)
        account.set_unusable_password()
        account.save(using=self._db)
        return account


class Account(AbstractBaseUser):
    """`id` é a chave local; (`iss`, `sub`) é a chave externa e não entra no texto da conta.

    O erro de restrição do PostgreSQL mostra os dois valores, no log do banco inclusive (P-16).
    Quem procura uma conta pela identidade externa usa sempre o par, nunca só o `sub`.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    iss = models.CharField(max_length=255)
    sub = models.CharField(max_length=255)

    objects = AccountManager()

    USERNAME_FIELD = "id"

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["iss", "sub"], name="account_iss_sub_unique"),
            models.CheckConstraint(
                condition=~models.Q(iss="") & ~models.Q(sub=""), name="account_iss_sub_not_empty"
            ),
        ]

    def __str__(self) -> str:
        return str(self.sub)

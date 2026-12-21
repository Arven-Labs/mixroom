"""Conta local: a identidade vem de fora (ADR 0001), aqui só a chave e um id próprio."""

import uuid

from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.db import models


class AccountManager(BaseUserManager["Account"]):
    def create_account(self, iss: str, sub: str) -> "Account":
        account = self.model(iss=iss, sub=sub)
        account.save(using=self._db)
        return account


class Account(AbstractBaseUser):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    iss = models.CharField(max_length=255)
    sub = models.CharField(max_length=255)

    objects = AccountManager()

    USERNAME_FIELD = "id"

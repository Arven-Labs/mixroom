from typing import Any

from django.contrib.auth.backends import ModelBackend
from django.http import HttpRequest


class NoPasswordBackend(ModelBackend):
    """Carrega a conta da sessão e nunca autentica por senha (ADR 0001).

    O login por OIDC entra como outro backend. Permissões por model não funcionam: a conta não
    tem `PermissionsMixin`, que entra quando houver staff. O `aauthenticate` herdado não passa
    pelo `authenticate`, por isso os dois são sobrescritos.
    """

    def authenticate(
        self,
        request: HttpRequest | None,
        username: str | None = None,
        password: str | None = None,
        **kwargs: Any,
    ) -> None:
        return None

    async def aauthenticate(
        self,
        request: HttpRequest | None,
        username: str | None = None,
        password: str | None = None,
        **kwargs: Any,
    ) -> None:
        return None

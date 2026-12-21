from collections.abc import Callable

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from apps.accounts.models import Account

# 32 caracteres alfanuméricos: a forma de um segredo de CSRF do Django.
CSRF_TOKEN = "a" * 32


@pytest.fixture(autouse=True)
def _clear_throttle_history() -> None:
    cache.clear()


@pytest.fixture
def make_account(db: None) -> Callable[[str], Account]:
    def make(sub: str) -> Account:
        return Account.objects.create_account(iss="https://id.exemplo.test", sub=sub)

    return make


@pytest.fixture
def client_for() -> Callable[[Account], APIClient]:
    """Cliente com sessão e token CSRF. O CSRF é conferido, como em produção."""

    def make(account: Account) -> APIClient:
        client = APIClient(enforce_csrf_checks=True)
        client.force_login(account)
        client.cookies["csrftoken"] = CSRF_TOKEN
        client.credentials(HTTP_X_CSRFTOKEN=CSRF_TOKEN)
        return client

    return make

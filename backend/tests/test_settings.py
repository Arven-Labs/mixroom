import importlib
import os
import secrets
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from django.core.exceptions import ImproperlyConfigured

from config.settings import dev as dev_settings
from config.settings import test as test_settings

PROD_MODULE = "config.settings.prod"
BACKEND = Path(__file__).resolve().parent.parent


def _secret_with_distinct_characters(count: int, length: int) -> str:
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
    picked: list[str] = []
    while len(picked) < count:
        character = secrets.choice(alphabet)
        if character not in picked:
            picked.append(character)
    return "".join(picked[index % count] for index in range(length))


# Chaves geradas em tempo de execução: nenhum literal de chave aceita em produção fica no
# repositório.
VALID_SECRET = secrets.token_urlsafe(48)
TOO_SHORT_SECRET = _secret_with_distinct_characters(count=5, length=49)
FOUR_DISTINCT_SECRET = _secret_with_distinct_characters(count=4, length=50)
FIVE_DISTINCT_SECRET = _secret_with_distinct_characters(count=5, length=50)
# Chave pública antiga do CI/testes, recusada pela denylist do prod.py.
OLD_PUBLIC_TEST_SECRET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN"
VALID_HOSTS = "exemplo.test"

MISSING_SECRET_MESSAGE = "Defina DJANGO_SECRET_KEY (obrigatória em produção)."
WHITESPACE_SECRET_MESSAGE = "DJANGO_SECRET_KEY não pode ter espaços em branco nas pontas."
PUBLIC_SECRET_MESSAGE = "DJANGO_SECRET_KEY não pode ser a chave pública de dev/teste."
WEAK_SECRET_MESSAGE = (
    "DJANGO_SECRET_KEY fraca: use ao menos 50 caracteres, 5 distintos e sem o prefixo "
    "django-insecure-."
)
MISSING_HOSTS_MESSAGE = "Defina DJANGO_ALLOWED_HOSTS (lista separada por vírgula)."
WILDCARD_HOSTS_MESSAGE = "DJANGO_ALLOWED_HOSTS não pode conter curinga ('*' ou ponto inicial)."


@pytest.fixture(autouse=True)
def _forget_prod_module() -> Iterator[None]:
    sys.modules.pop(PROD_MODULE, None)
    yield
    sys.modules.pop(PROD_MODULE, None)


def load_prod(
    monkeypatch: pytest.MonkeyPatch,
    *,
    secret: str | None = VALID_SECRET,
    hosts: str | None = VALID_HOSTS,
) -> Any:
    for name, value in (("DJANGO_SECRET_KEY", secret), ("DJANGO_ALLOWED_HOSTS", hosts)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    sys.modules.pop(PROD_MODULE, None)
    return importlib.import_module(PROD_MODULE)


def test_production_settings_fix_the_hardening(monkeypatch: pytest.MonkeyPatch) -> None:
    prod = load_prod(monkeypatch)

    assert prod.DEBUG is False
    assert prod.SECRET_KEY == VALID_SECRET
    assert prod.ALLOWED_HOSTS == ["exemplo.test"]
    assert prod.SESSION_COOKIE_SECURE is True
    assert prod.CSRF_COOKIE_SECURE is True
    assert prod.SESSION_COOKIE_AGE == 60 * 60 * 24
    assert prod.SESSION_SAVE_EVERY_REQUEST is False
    assert prod.SECURE_SSL_REDIRECT is True
    assert prod.SECURE_HSTS_SECONDS == 3600
    assert prod.SECURE_HSTS_INCLUDE_SUBDOMAINS is True
    assert prod.SECURE_HSTS_PRELOAD is True
    assert prod.SECURE_PROXY_SSL_HEADER is None
    assert "isolation_level" not in prod.DATABASES["default"]["OPTIONS"]
    assert not prod.DATABASES["default"].get("ATOMIC_REQUESTS", False)


def test_allowed_hosts_are_trimmed_and_empty_entries_are_dropped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    prod = load_prod(monkeypatch, hosts=" exemplo.test , outro.test ,, ")

    assert prod.ALLOWED_HOSTS == ["exemplo.test", "outro.test"]


def test_five_distinct_characters_in_fifty_are_enough(monkeypatch: pytest.MonkeyPatch) -> None:
    assert len(FIVE_DISTINCT_SECRET) == 50
    assert len(set(FIVE_DISTINCT_SECRET)) == 5

    prod = load_prod(monkeypatch, secret=FIVE_DISTINCT_SECRET)

    assert prod.SECRET_KEY == FIVE_DISTINCT_SECRET


def test_django_insecure_prefix_in_the_middle_is_accepted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret = f"fora-{VALID_SECRET}-django-insecure-no-meio"
    assert not secret.startswith("django-insecure-")
    assert "django-insecure-" in secret

    prod = load_prod(monkeypatch, secret=secret)

    assert prod.SECRET_KEY == secret


@pytest.mark.parametrize(
    ("secret", "hosts", "message"),
    [
        (None, VALID_HOSTS, MISSING_SECRET_MESSAGE),
        ("", VALID_HOSTS, MISSING_SECRET_MESSAGE),
        ("   ", VALID_HOSTS, MISSING_SECRET_MESSAGE),
        (f" {VALID_SECRET}", VALID_HOSTS, WHITESPACE_SECRET_MESSAGE),
        (f"{VALID_SECRET}\n", VALID_HOSTS, WHITESPACE_SECRET_MESSAGE),
        (f"{' ' * 10}{dev_settings.SECRET_KEY}", VALID_HOSTS, WHITESPACE_SECRET_MESSAGE),
        (f" {test_settings.SECRET_KEY}", VALID_HOSTS, WHITESPACE_SECRET_MESSAGE),
        (f"{test_settings.SECRET_KEY}\n", VALID_HOSTS, WHITESPACE_SECRET_MESSAGE),
        (dev_settings.SECRET_KEY, VALID_HOSTS, PUBLIC_SECRET_MESSAGE),
        (test_settings.SECRET_KEY, VALID_HOSTS, PUBLIC_SECRET_MESSAGE),
        (OLD_PUBLIC_TEST_SECRET, VALID_HOSTS, PUBLIC_SECRET_MESSAGE),
        (TOO_SHORT_SECRET, VALID_HOSTS, WEAK_SECRET_MESSAGE),
        (FOUR_DISTINCT_SECRET, VALID_HOSTS, WEAK_SECRET_MESSAGE),
        ("a" * 50, VALID_HOSTS, WEAK_SECRET_MESSAGE),
        (f"django-insecure-{VALID_SECRET}", VALID_HOSTS, WEAK_SECRET_MESSAGE),
        (VALID_SECRET, None, MISSING_HOSTS_MESSAGE),
        (VALID_SECRET, "", MISSING_HOSTS_MESSAGE),
        (VALID_SECRET, " , , ", MISSING_HOSTS_MESSAGE),
        (VALID_SECRET, "*", WILDCARD_HOSTS_MESSAGE),
        (VALID_SECRET, "exemplo.test, *", WILDCARD_HOSTS_MESSAGE),
        (VALID_SECRET, "*.exemplo.test", WILDCARD_HOSTS_MESSAGE),
        (VALID_SECRET, ".exemplo.test", WILDCARD_HOSTS_MESSAGE),
        (VALID_SECRET, "exemplo.test, .outro.test", WILDCARD_HOSTS_MESSAGE),
    ],
)
def test_unsafe_configuration_is_refused(
    monkeypatch: pytest.MonkeyPatch,
    secret: str | None,
    hosts: str | None,
    message: str,
) -> None:
    with pytest.raises(ImproperlyConfigured) as excinfo:
        load_prod(monkeypatch, secret=secret, hosts=hosts)

    assert str(excinfo.value) == message


def test_deploy_checks_pass_with_production_settings() -> None:
    env = os.environ.copy()
    env.update(
        {
            "DJANGO_SETTINGS_MODULE": PROD_MODULE,
            "DJANGO_SECRET_KEY": VALID_SECRET,
            "DJANGO_ALLOWED_HOSTS": VALID_HOSTS,
        }
    )
    result = subprocess.run(  # noqa: S603
        [sys.executable, "manage.py", "check", "--deploy", "--fail-level", "WARNING"],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr

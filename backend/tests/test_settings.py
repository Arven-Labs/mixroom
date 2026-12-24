import importlib
import os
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

# Chave pública de teste: 50 caracteres, 50 distintos, sem o prefixo `django-insecure-`.
VALID_SECRET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN"
VALID_HOSTS = "exemplo.test"

MISSING_SECRET_MESSAGE = "Defina DJANGO_SECRET_KEY (obrigatória em produção)."
PUBLIC_SECRET_MESSAGE = "DJANGO_SECRET_KEY não pode ser a chave pública de dev/teste."
WEAK_SECRET_MESSAGE = (
    "DJANGO_SECRET_KEY fraca: use ao menos 50 caracteres, 5 distintos e sem o prefixo "
    "django-insecure-."
)
MISSING_HOSTS_MESSAGE = "Defina DJANGO_ALLOWED_HOSTS (lista separada por vírgula)."
WILDCARD_HOSTS_MESSAGE = "DJANGO_ALLOWED_HOSTS não pode conter '*'."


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


@pytest.mark.parametrize(
    ("secret", "hosts", "message"),
    [
        (None, VALID_HOSTS, MISSING_SECRET_MESSAGE),
        ("", VALID_HOSTS, MISSING_SECRET_MESSAGE),
        (dev_settings.SECRET_KEY, VALID_HOSTS, PUBLIC_SECRET_MESSAGE),
        (test_settings.SECRET_KEY, VALID_HOSTS, PUBLIC_SECRET_MESSAGE),
        (VALID_SECRET[:-1], VALID_HOSTS, WEAK_SECRET_MESSAGE),
        ("a" * 50, VALID_HOSTS, WEAK_SECRET_MESSAGE),
        (f"django-insecure-{VALID_SECRET}", VALID_HOSTS, WEAK_SECRET_MESSAGE),
        (VALID_SECRET, None, MISSING_HOSTS_MESSAGE),
        (VALID_SECRET, "", MISSING_HOSTS_MESSAGE),
        (VALID_SECRET, " , , ", MISSING_HOSTS_MESSAGE),
        (VALID_SECRET, "*", WILDCARD_HOSTS_MESSAGE),
        (VALID_SECRET, "exemplo.test, *", WILDCARD_HOSTS_MESSAGE),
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

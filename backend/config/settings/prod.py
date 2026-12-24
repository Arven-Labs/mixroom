"""Produção. Configuração insegura falha já na importação (P-14).

O CI roda `manage.py check --deploy --fail-level WARNING` com este módulo. Os segredos e o
domínio vêm do ambiente, nunca do repositório (P-10).
"""

import os

from django.core.exceptions import ImproperlyConfigured

from .base import *  # noqa: F403

DEBUG = False

# Critério do W009 do Django 5.2.20 (`django/core/checks/security/base.py`): 50 caracteres,
# 5 distintos e sem o prefixo `django-insecure-`.
SECRET_KEY_MIN_LENGTH = 50
SECRET_KEY_MIN_UNIQUE_CHARACTERS = 5
INSECURE_PREFIX = "django-insecure-"
PUBLIC_SECRET_KEYS = frozenset(
    {
        "dev-only-public-key-never-use-in-production",
        "test-only-public-key-never-use-in-production-0123456789",
        # Chave pública usada como exemplo no CI/testes antes da revisão do P-14 (PR #299).
        "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN",
    }
)


def _secret_key() -> str:
    secret_key = os.environ.get("DJANGO_SECRET_KEY", "")
    if not secret_key.strip():
        raise ImproperlyConfigured("Defina DJANGO_SECRET_KEY (obrigatória em produção).")
    if secret_key != secret_key.strip():
        raise ImproperlyConfigured("DJANGO_SECRET_KEY não pode ter espaços em branco nas pontas.")
    if secret_key in PUBLIC_SECRET_KEYS:
        raise ImproperlyConfigured("DJANGO_SECRET_KEY não pode ser a chave pública de dev/teste.")
    if (
        len(secret_key) < SECRET_KEY_MIN_LENGTH
        or len(set(secret_key)) < SECRET_KEY_MIN_UNIQUE_CHARACTERS
        or secret_key.startswith(INSECURE_PREFIX)
    ):
        raise ImproperlyConfigured(
            "DJANGO_SECRET_KEY fraca: use ao menos 50 caracteres, 5 distintos e sem o prefixo "
            "django-insecure-."
        )
    return secret_key


def _allowed_hosts() -> list[str]:
    raw = os.environ.get("DJANGO_ALLOWED_HOSTS", "")
    hosts = [host.strip() for host in raw.split(",") if host.strip()]
    if not hosts:
        raise ImproperlyConfigured("Defina DJANGO_ALLOWED_HOSTS (lista separada por vírgula).")
    if any(host.startswith(".") or "*" in host for host in hosts):
        raise ImproperlyConfigured(
            "DJANGO_ALLOWED_HOSTS não pode conter curinga ('*' ou ponto inicial)."
        )
    return hosts


SECRET_KEY = _secret_key()
ALLOWED_HOSTS = _allowed_hosts()

SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
# Prazo de sessão: 24 h desde a última gravação da sessão. `SESSION_SAVE_EVERY_REQUEST = False`
# evita adiar a cada requisição; login e qualquer escrita na sessão reancoram, e logout faz flush
# (encerra a sessão). Um teto absoluto desde o login, se for preciso, entra com o login real (P-01):
# hoje nenhuma view escreve na sessão.
SESSION_COOKIE_AGE = 60 * 60 * 24
SESSION_SAVE_EVERY_REQUEST = False

SECURE_SSL_REDIRECT = True
# 1 h; o `check --deploy` exige valor > 0, includeSubDomains e preload. Subir depois de
# conferir o domínio definitivo (P-06) e o proxy (P-40).
SECURE_HSTS_SECONDS = 3600
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
SECURE_HSTS_PRELOAD = True

# Fica None até haver proxy que sempre sobrescreva X-Forwarded-Proto (P-40): atrás de TLS que
# termina no proxy, sem isso, SECURE_SSL_REDIRECT redireciona em laço. O teto de corpo fica no
# proxy (P-40). `ATOMIC_REQUESTS` e `isolation_level` seguem os padrões (P-15/ADR 0007).
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

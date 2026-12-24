"""Configuração comum. Nada aqui contém segredo, e não há `SECRET_KEY`.

Não existe settings de produção nem `wsgi`: `config/asgi.py` é o ponto de entrada ASGI de
desenvolvimento (exige `DJANGO_SETTINGS_MODULE`) e o deploy está fora de escopo (ADR 0004).
"""

import os
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent.parent

INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "rest_framework",
    "apps.accounts",
    "apps.communities",
    "apps.lobbies",
    "apps.matches",
    "apps.throttling",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "config.middleware.no_store_for_api",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

# URL sem a barra final não vira redirecionamento: cai no handler404 (`{"code": "not_found"}`).
APPEND_SLASH = False

# A rota SSE é uma view Django crua: a falha de CSRF dela também sai como `{"code": ...}`.
CSRF_FAILURE_VIEW = "config.exceptions.csrf_failure"

# Fechado por padrão: uma view nova sem regras próprias já exige sessão e só fala JSON.
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["rest_framework.authentication.SessionAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "EXCEPTION_HANDLER": "config.exceptions.api_exception_handler",
    # Contado no Postgres por escopo e conta (P-15, apps/throttling).
    "DEFAULT_THROTTLE_RATES": {
        "community_create": "5/min",
        "invite_create": "10/min",
        "invite_redeem": "10/min",
        "lobby_create": "5/min",
        "lobby_action": "60/min",
        "lobby_events": "30/min",
        "membership_change": "30/min",
        "match_action": "30/min",
    },
}

POOL_MIN_SIZE = 4
POOL_MAX_SIZE_DEFAULT = 20


def db_pool_max() -> int:
    """Teto do pool por processo. Cada réplica usa também 1 conexão da escuta `LISTEN`."""
    raw = os.environ.get("DB_POOL_MAX", str(POOL_MAX_SIZE_DEFAULT))
    try:
        value = int(raw)
    except ValueError as error:
        raise ImproperlyConfigured("DB_POOL_MAX precisa ser um inteiro") from error
    if value < POOL_MIN_SIZE:
        raise ImproperlyConfigured(f"DB_POOL_MAX precisa ser >= {POOL_MIN_SIZE}")
    return value


# Com N réplicas, N * (DB_POOL_MAX + 1) precisa caber em max_connections (padrão 100):
# 2 réplicas x (20 + 1 da escuta) = 42. Medido no ADR 0002 (P-02).
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("DB_NAME", "mixroom"),
        "USER": os.environ.get("DB_USER", "mixroom"),
        "PASSWORD": os.environ.get("DB_PASSWORD", ""),
        "HOST": os.environ.get("DB_HOST", "localhost"),
        "PORT": os.environ.get("DB_PORT", "5432"),
        "OPTIONS": {
            "pool": {"min_size": POOL_MIN_SIZE, "max_size": db_pool_max()},
        },
    }
}

SSE_MAX_STREAMS_DEFAULT = 250
SSE_MAX_STREAMS_PER_ACCOUNT_DEFAULT = 5
SSE_MAX_STREAMS_PER_LOBBY_DEFAULT = 50
SSE_STREAM_MAX_SECONDS_DEFAULT = 600
SSE_MAX_STREAMS_CEILING = 10_000
SSE_STREAM_MAX_SECONDS_CEILING = 86_400


def _env_limit(name: str, default: int, ceiling: int) -> int:
    raw = os.environ.get(name, str(default))
    try:
        value = int(raw)
    except ValueError as error:
        raise ImproperlyConfigured(f"{name} precisa ser um inteiro") from error
    if not 1 <= value <= ceiling:
        raise ImproperlyConfigured(f"{name} precisa estar entre 1 e {ceiling}")
    return value


def sse_max_streams() -> int:
    """Teto de streams SSE abertos no processo (P-42)."""
    return _env_limit("SSE_MAX_STREAMS", SSE_MAX_STREAMS_DEFAULT, SSE_MAX_STREAMS_CEILING)


def sse_max_streams_per_account() -> int:
    return _env_limit(
        "SSE_MAX_STREAMS_PER_ACCOUNT",
        SSE_MAX_STREAMS_PER_ACCOUNT_DEFAULT,
        SSE_MAX_STREAMS_CEILING,
    )


def sse_max_streams_per_lobby() -> int:
    return _env_limit(
        "SSE_MAX_STREAMS_PER_LOBBY",
        SSE_MAX_STREAMS_PER_LOBBY_DEFAULT,
        SSE_MAX_STREAMS_CEILING,
    )


def sse_stream_max_seconds() -> int:
    """Prazo total de um stream SSE; a reconexão reautoriza (P-42)."""
    return _env_limit(
        "SSE_STREAM_MAX_SECONDS",
        SSE_STREAM_MAX_SECONDS_DEFAULT,
        SSE_STREAM_MAX_SECONDS_CEILING,
    )


SSE_MAX_STREAMS = sse_max_streams()
SSE_MAX_STREAMS_PER_ACCOUNT = sse_max_streams_per_account()
SSE_MAX_STREAMS_PER_LOBBY = sse_max_streams_per_lobby()
SSE_STREAM_MAX_SECONDS = sse_stream_max_seconds()

LANGUAGE_CODE = "pt-br"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

AUTH_USER_MODEL = "accounts.Account"

AUTHENTICATION_BACKENDS = ["apps.accounts.backends.NoPasswordBackend"]

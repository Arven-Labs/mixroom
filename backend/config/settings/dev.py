"""Desenvolvimento local. A chave abaixo é pública (repo público): nunca serve para produção."""

from .base import *  # noqa: F403

DEBUG = True
SECRET_KEY = "dev-only-public-key-never-use-in-production"
ALLOWED_HOSTS = ["localhost", "127.0.0.1"]

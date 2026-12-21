"""Testes e CI."""

from .base import *  # noqa: F403

DEBUG = False
SECRET_KEY = "test-only-public-key-never-use-in-production-0123456789"
ALLOWED_HOSTS = ["testserver"]
PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]

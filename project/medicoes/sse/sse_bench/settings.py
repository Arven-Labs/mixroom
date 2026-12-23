"""Os settings do produto, mais o que a medição precisa para subir com ASGI."""

import os

from config.settings.base import *  # noqa: F403

DEBUG = False
SECRET_KEY = os.environ["BENCH_SECRET_KEY"]
ALLOWED_HOSTS = os.environ.get("BENCH_HOSTS", "localhost").split(",")
ROOT_URLCONF = "sse_bench.urls"

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "ERROR"},
}

# Pool do Django por processo; `0` mede sem. A escuta do barramento usa uma conexão à parte.
BENCH_POOL = int(os.environ.get("BENCH_POOL", "0"))
if BENCH_POOL:
    DATABASES["default"]["OPTIONS"] = {"pool": {"min_size": 4, "max_size": BENCH_POOL}}  # noqa: F405

# Fecha a conexão do banco depois de autorizar o pedido SSE; `0` mede sem isso.
BENCH_CLOSE_DB = os.environ.get("BENCH_CLOSE_DB", "1") == "1"

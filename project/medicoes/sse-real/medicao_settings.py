"""Settings da medição do P-42: o produto (base) com chave e hosts de bancada.

Uso pelo run.sh: DJANGO_SETTINGS_MODULE=medicao_settings, PYTHONPATH=/app:/bench.
O pool (DB_POOL_MAX=20), os tetos (250/5/50) e o prazo (600 s) são os do produto.
"""

import os

from config.settings.base import *  # noqa: F403

DEBUG = False
SECRET_KEY = os.environ["MEDICAO_SECRET_KEY"]
ALLOWED_HOSTS = os.environ.get("MEDICAO_HOSTS", "localhost").split(",")

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "ERROR"},
}

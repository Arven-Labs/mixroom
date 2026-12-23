import os

from django.core.asgi import get_asgi_application

# Sem produção neste repo (ADR 0004): só o ponto de entrada ASGI para dev e testes.
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.dev")
application = get_asgi_application()

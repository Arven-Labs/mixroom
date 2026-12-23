import os

from django.core.asgi import get_asgi_application
from django.core.exceptions import ImproperlyConfigured

if not os.environ.get("DJANGO_SETTINGS_MODULE"):
    raise ImproperlyConfigured(
        "Defina DJANGO_SETTINGS_MODULE (ex.: config.settings.dev) antes de subir o ASGI."
    )
application = get_asgi_application()

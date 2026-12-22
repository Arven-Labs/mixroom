from django.apps import AppConfig


class LobbiesConfig(AppConfig):
    name = "apps.lobbies"

    def ready(self) -> None:
        from . import receivers  # noqa: F401

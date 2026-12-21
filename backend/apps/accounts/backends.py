from django.contrib.auth.backends import ModelBackend


class NoPasswordBackend(ModelBackend):
    """Carrega a conta da sessão e as permissões."""

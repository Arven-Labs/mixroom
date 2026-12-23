"""Estado do limite de taxa por escopo e conta (P-15)."""

from django.db import models


class ThrottleHistory(models.Model):
    """Instantes (segundos epoch) das tentativas aceitas na janela de cada chave.

    Uma linha por (escopo, conta), sem FK para a conta: a linha de uma conta inativa
    fica parada (crescimento limitado a contas x escopos) e os instantes vencidos só
    saem na próxima checagem daquela chave.
    """

    key = models.CharField(max_length=255, primary_key=True)
    hits = models.JSONField(default=list)

    def __str__(self) -> str:
        return self.key

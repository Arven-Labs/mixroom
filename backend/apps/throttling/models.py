"""Estado do limite de taxa por escopo e conta (P-15)."""

from django.db import models


class ThrottleHistory(models.Model):
    """Instantes (segundos epoch) das tentativas aceitas na janela de cada chave.

    Uma linha por (escopo, conta), sem FK para a conta: o crescimento é limitado a
    contas já criadas x escopos, inclusive excluídas (a linha órfã fica). Instantes
    vencidos saem da contagem em toda checagem, mas só somem da linha no próximo
    pedido aceito daquela chave; a lista nunca passa de `limit`.
    """

    key = models.CharField(max_length=255, primary_key=True)
    hits = models.JSONField(default=list)

    def __str__(self) -> str:
        return self.key

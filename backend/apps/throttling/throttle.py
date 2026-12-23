"""Limite de taxa por escopo e conta, guardado no Postgres (P-15).

O throttle do DRF guarda o histórico no cache do processo e faz get e set sem trava:
duas réplicas dobram o teto e uma rajada simultânea passa. Aqui a janela continua
deslizante (N tentativas em qualquer janela de `duration` segundos), mas o estado vive
numa linha do Postgres, trancada durante a checagem: só o mesmo par escopo+conta
serializa, por microssegundos. O `atomic` do throttle termina antes da view, então a
trava não se sobrepõe à da comunidade; se o P-14 ligar ATOMIC_REQUESTS, ela fica até o
fim do request (sem ciclo, mas serializando o mesmo par). Banco fora vira 500, sem
burlar o limite. Há uma linha por (escopo, conta), sem limpeza: o crescimento é
limitado a contas x escopos e os instantes vencidos somem na próxima checagem daquela
chave.
"""

from django.db import transaction
from rest_framework.request import Request
from rest_framework.throttling import ScopedRateThrottle as DRFScopedRateThrottle
from rest_framework.views import APIView

from .models import ThrottleHistory


class ScopedRateThrottle(DRFScopedRateThrottle):
    """Taxas e chave do `ScopedRateThrottle` do DRF, com o histórico no banco."""

    duration: int
    now: float

    def allow_request(self, request: Request, view: APIView) -> bool:
        scope = getattr(view, self.scope_attr, None)
        if not scope:
            return True
        self.scope = scope
        rate = self.get_rate()
        if rate is None:
            return True
        self.rate = rate
        limit, duration = self.parse_rate(rate)
        if limit is None or duration is None:
            return True
        key = self.get_cache_key(request, view)
        if key is None:
            return True
        self.duration = duration
        with transaction.atomic():
            row, _ = ThrottleHistory.objects.select_for_update().get_or_create(key=key)
            self.now = self.timer()
            cutoff = self.now - self.duration
            hits = [float(hit) for hit in row.hits if float(hit) > cutoff]
            self.history = hits
            if len(hits) >= limit:
                return False
            row.hits = [*hits, self.now]
            row.save(update_fields=["hits"])
        return True

    def wait(self) -> float | None:
        if not self.history:
            return None
        return float(min(self.history)) + self.duration - self.now

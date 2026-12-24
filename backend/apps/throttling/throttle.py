"""Limite de taxa por escopo e conta, guardado no Postgres (P-15).

O throttle do DRF guarda o histórico no cache do processo e faz get e set sem trava:
duas réplicas dobram o teto e uma rajada simultânea passa. Aqui a janela continua
deslizante (N tentativas em qualquer janela de `duration` segundos), mas o estado vive
numa linha do Postgres (a retenção está em `ThrottleHistory`), trancada durante a
checagem: só o mesmo par escopo+conta serializa, por microssegundos. O `atomic` do
throttle termina antes da view, então a trava não se sobrepõe à da comunidade; se o
P-14 ligar ATOMIC_REQUESTS, ela fica até o fim do request (pela leitura do fluxo, sem
ciclo, mas serializando o mesmo par; não medido). Banco fora vira 500, sem burlar o
limite. A view do SSE (função async fora do DRF, P-42 d) usa `allow_for` com a conta
já resolvida em `request.user`.

Premissa de banco: READ COMMITTED (padrão do Postgres). O
`select_for_update().get_or_create()` mantém a trava também no `get()` de retry após
`IntegrityError`, e esse retry depende de o SELECT enxergar a linha que o vencedor
commitou; sob REPEATABLE READ/SERIALIZABLE o primeiro pedido concorrente de uma chave
nova pode falhar (revisar no P-14 se o isolamento mudar).
"""

from typing import cast

from django.core.exceptions import ImproperlyConfigured
from django.db import transaction
from django.http import HttpRequest
from rest_framework.request import Request
from rest_framework.throttling import ScopedRateThrottle as DRFScopedRateThrottle
from rest_framework.views import APIView

from .models import ThrottleHistory


class ScopedRateThrottle(DRFScopedRateThrottle):
    """Taxas do DRF com o histórico no banco; a chave persistida é montada aqui.

    Herda `scope_attr`, `get_rate`, `parse_rate`, `get_ident` e `timer` do DRF
    (`djangorestframework==3.18.3`). O `allow_for` atende também quem está fora do DRF:
    o SSE recebe um `HttpRequest` com `request.user` já resolvido por `auser()`.
    """

    duration: int
    history: list[float]
    now: float
    num_requests: int

    def get_cache_key(
        self, request: Request | HttpRequest, view: object | None = None
    ) -> str | None:
        """Chave persistida (schema): mudar o formato zera os contadores existentes."""
        if request.user and request.user.is_authenticated:
            ident: object = request.user.pk
        else:
            ident = self.get_ident(cast(Request, request))
        return f"throttle_{self.scope}_{ident}"

    def allow_request(self, request: Request, view: APIView) -> bool:
        return self.allow_for(request, cast(str | None, getattr(view, self.scope_attr, None)))

    def allow_for(self, request: Request | HttpRequest, scope: str | None) -> bool:
        """Aceita ou recusa uma tentativa no escopo dado; sem escopo ou taxa, aceita."""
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
        if limit < 1:
            raise ImproperlyConfigured(f"taxa sem nenhuma tentativa permitida: {rate!r}")
        key = f"throttle_{self.scope}_shared"
        if key is None:
            return True
        self.duration = duration
        self.num_requests = limit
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
        """Segundos até a próxima vaga abrir; válido depois de `allow_for` recusar.

        Com mais hits que `num_requests` (teto reduzido), conta a partir do índice
        `len - num_requests` para saber quando a contagem volta a caber no teto.
        """
        if not self.history:
            return None
        ordered = sorted(self.history)
        index = max(0, len(ordered) - self.num_requests)
        return float(ordered[index]) + self.duration - self.now

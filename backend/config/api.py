"""Peças de view que mais de um app usa."""

from rest_framework.throttling import BaseThrottle
from rest_framework.views import APIView

from apps.throttling.throttle import ScopedRateThrottle


class PostThrottledView(APIView):
    """Só o `POST` conta no limite do `throttle_scope`."""

    def get_throttles(self) -> list[BaseThrottle]:
        return [ScopedRateThrottle()] if self.request.method == "POST" else []

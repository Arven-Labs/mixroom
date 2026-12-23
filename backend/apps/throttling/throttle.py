"""Limite de taxa por escopo e conta (P-15)."""

from rest_framework.throttling import ScopedRateThrottle as DRFScopedRateThrottle


class ScopedRateThrottle(DRFScopedRateThrottle):
    """Esqueleto: por enquanto herda o cache por processo do DRF."""

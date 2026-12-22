"""O erro tratado por uma view sai como `{"code": ...}`: sem texto e sem dizer o campo.

Ficam no formato do Django: rota inexistente (id malformado inclusive), corpo acima do teto do
Django e erro 500.
"""

from typing import Any

from django.core.exceptions import PermissionDenied
from django.http import Http404
from rest_framework import exceptions, status
from rest_framework.response import Response
from rest_framework.views import exception_handler


class Conflict(exceptions.APIException):
    """Recusa de uma regra: 409 com o código que a regra deu."""

    status_code = status.HTTP_409_CONFLICT
    default_code = "conflict"


def _code(error: Exception) -> str:
    if isinstance(error, exceptions.ValidationError):
        return "invalid_request"
    if isinstance(error, Http404):
        return "not_found"
    if isinstance(error, PermissionDenied):
        return "permission_denied"
    if isinstance(error, exceptions.APIException):
        # O código da instância, que uma regra pode ter dado; senão, o da classe.
        codes = error.get_codes()
        return codes if isinstance(codes, str) else error.default_code
    return "error"


def api_exception_handler(error: Exception, context: dict[str, Any]) -> Response | None:
    """Troca só o corpo: status e cabeçalhos são os do DRF. `None` segue como erro 500."""
    response = exception_handler(error, context)
    if response is not None:
        response.data = {"code": _code(error)}
    return response

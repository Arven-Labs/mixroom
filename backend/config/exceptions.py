"""O erro tratado por uma view sai como `{"code": ...}`: sem texto e sem dizer o campo.

Fora do DRF também: rota inexistente (id malformado inclusive) e 404, corpo acima do teto do
Django, host inválido e 400, permissão negada e 403, erro 500. URL sem barra final não
redireciona (`APPEND_SLASH = False`).
"""

from typing import Any

from django.core.exceptions import PermissionDenied
from django.http import Http404, HttpRequest, JsonResponse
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


def _error(status_code: int, code: str) -> JsonResponse:
    response = JsonResponse({"code": code}, status=status_code)
    response["Cache-Control"] = "no-store"
    return response


def not_found(request: HttpRequest, exception: Exception) -> JsonResponse:
    """Rota inexistente ou id malformado, fora do DRF (`handler404`)."""
    return _error(status.HTTP_404_NOT_FOUND, "not_found")


def bad_request(request: HttpRequest, exception: Exception) -> JsonResponse:
    """Corpo acima do teto do Django ou host inválido, antes do DRF (`handler400`)."""
    return _error(status.HTTP_400_BAD_REQUEST, "invalid_request")


def permission_denied(request: HttpRequest, exception: Exception) -> JsonResponse:
    """`PermissionDenied` fora do DRF (`handler403`)."""
    return _error(status.HTTP_403_FORBIDDEN, "permission_denied")


def csrf_failure(request: HttpRequest, reason: str = "") -> JsonResponse:
    """Falha de CSRF numa view fora do DRF (`CSRF_FAILURE_VIEW`)."""
    return _error(status.HTTP_403_FORBIDDEN, "permission_denied")


def server_error(request: HttpRequest) -> JsonResponse:
    """Erro não tratado por nenhuma view (`handler500`)."""
    return _error(status.HTTP_500_INTERNAL_SERVER_ERROR, "internal_error")

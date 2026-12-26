"""O token CSRF para o SPA, que não tem template para o `{% csrf_token %}` (ADR 0008)."""

from django.middleware.csrf import get_token
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView


class CsrfTokenView(APIView):
    """Fechada como as outras (`IsAuthenticated`): o anônimo não recebe token nem cookie.

    O `get_token` marca o cookie para o `CsrfViewMiddleware` gravar; o cliente devolve o
    token no cabeçalho `X-CSRFToken`.
    """

    permission_classes = [AllowAny]

    def get(self, request: Request) -> Response:
        return Response({"token": get_token(request._request)})

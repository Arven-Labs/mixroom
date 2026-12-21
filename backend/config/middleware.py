from collections.abc import Callable

from django.http import HttpRequest, HttpResponseBase


def no_store_for_api(
    get_response: Callable[[HttpRequest], HttpResponseBase],
) -> Callable[[HttpRequest], HttpResponseBase]:
    """Nenhuma resposta da API pode ficar em cache, nem as de erro."""

    def middleware(request: HttpRequest) -> HttpResponseBase:
        response = get_response(request)
        if request.path.startswith("/api/"):
            response["Cache-Control"] = "no-store"
        return response

    return middleware

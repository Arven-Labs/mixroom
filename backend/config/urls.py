from django.urls import URLPattern, URLResolver, include, path

from config.csrf import CsrfTokenView

urlpatterns: list[URLPattern | URLResolver] = [
    path("api/csrf/", CsrfTokenView.as_view()),
    path("api/", include("apps.communities.urls")),
    path("api/", include("apps.lobbies.urls")),
    path("api/", include("apps.matches.urls")),
]

handler400 = "config.exceptions.bad_request"
handler403 = "config.exceptions.permission_denied"
handler404 = "config.exceptions.not_found"
handler500 = "config.exceptions.server_error"

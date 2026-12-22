from django.urls import URLPattern, URLResolver, include, path

urlpatterns: list[URLPattern | URLResolver] = [
    path("api/", include("apps.communities.urls")),
    path("api/", include("apps.lobbies.urls")),
    path("api/", include("apps.matches.urls")),
]

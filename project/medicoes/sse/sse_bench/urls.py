from django.urls import URLPattern, URLResolver, path

from config.urls import urlpatterns as product

from . import views

# A rota do "pronto" vem antes da do produto, com o mesmo caminho.
urlpatterns: list[URLPattern | URLResolver] = [
    path("api/lobbies/<uuid:lobby_id>/ready/", views.BenchReadyView.as_view()),
    path("api/lobbies/<uuid:lobby_id>/events/", views.events),
    *product,
]

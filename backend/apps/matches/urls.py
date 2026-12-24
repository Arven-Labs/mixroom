from django.urls import path

from . import views

urlpatterns = [
    path("lobbies/<uuid:lobby_id>/matches/", views.LobbyMatchesView.as_view()),
    path("communities/<uuid:community_id>/matches/", views.CommunityMatchesView.as_view()),
    path(
        "communities/<uuid:community_id>/matches/clear/",
        views.CommunityMatchesClearView.as_view(),
    ),
    path("matches/<uuid:match_id>/", views.MatchView.as_view()),
    path("matches/<uuid:match_id>/result/", views.ResultView.as_view()),
    path("matches/<uuid:match_id>/cancel/", views.CancelView.as_view()),
]

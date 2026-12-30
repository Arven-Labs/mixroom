from django.urls import path

from . import views

urlpatterns = [
    path("communities/<uuid:community_id>/lobbies/", views.CommunityLobbiesView.as_view()),
    path("lobbies/<uuid:lobby_id>/join/", views.JoinView.as_view()),
    path("lobbies/<uuid:lobby_id>/leave/", views.LeaveView.as_view()),
    path("lobbies/<uuid:lobby_id>/ready/", views.ReadyView.as_view()),
    path("lobbies/<uuid:lobby_id>/close/", views.CloseView.as_view()),
    path("lobbies/<uuid:lobby_id>/teams/shuffle/", views.ShuffleView.as_view()),
    path("lobbies/<uuid:lobby_id>/seats/swap/", views.SwapView.as_view()),
    path("lobbies/<uuid:lobby_id>/seats/<uuid:member_id>/team/", views.TeamView.as_view()),
    path("lobbies/<uuid:lobby_id>/events/", views.events),
]

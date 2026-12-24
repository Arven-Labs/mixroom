from django.urls import path

from . import views

urlpatterns = [
    path("communities/", views.CommunityListView.as_view()),
    path("communities/<uuid:community_id>/", views.CommunityDetailView.as_view()),
    path("communities/<uuid:community_id>/invites/", views.InviteListView.as_view()),
    path(
        "communities/<uuid:community_id>/invites/<uuid:invite_id>/",
        views.InviteDetailView.as_view(),
    ),
    path("communities/<uuid:community_id>/leave/", views.LeaveView.as_view()),
    path(
        "communities/<uuid:community_id>/members/<uuid:account_id>/",
        views.MemberDetailView.as_view(),
    ),
    path("communities/<uuid:community_id>/bans/", views.BanListView.as_view()),
    path(
        "communities/<uuid:community_id>/former-members/",
        views.FormerMemberListView.as_view(),
    ),
    path(
        "communities/<uuid:community_id>/bans/<uuid:account_id>/",
        views.BanDetailView.as_view(),
    ),
    path("invites/redeem/", views.RedeemView.as_view()),
]

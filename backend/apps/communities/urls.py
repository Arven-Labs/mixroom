from django.urls import path

from . import views

urlpatterns = [
    path("", views.CommunityListView.as_view()),
    path("<uuid:community_id>/", views.CommunityDetailView.as_view()),
]

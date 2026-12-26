"""`GET /api/csrf/`: o token que o SPA manda no cabeçalho `X-CSRFToken` das escritas."""

from collections.abc import Callable

import pytest
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import services as communities
from apps.lobbies import services as lobbies
from apps.lobbies.models import LobbySeat

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]

URL = "/api/csrf/"


def browser(account: Account) -> APIClient:
    """Sessão ativa e nenhum token plantado: o que um navegador tem antes de pedir a rota."""
    client = APIClient(enforce_csrf_checks=True)
    client.force_login(account)
    return client


def test_the_route_gives_the_token_and_sets_the_cookie(make_account: MakeAccount) -> None:
    response = browser(make_account("ana")).get(URL)

    assert response.status_code == 200
    body = response.json()
    assert list(body) == ["token"]
    # Token mascarado do Django: 64 caracteres.
    assert len(body["token"]) == 64
    assert "csrftoken" in response.cookies
    assert response["Cache-Control"] == "no-store"


def test_an_anonymous_visitor_gets_no_token(db: None) -> None:
    response = APIClient(enforce_csrf_checks=True).get(URL)

    assert (response.status_code, response.json()) == (403, {"code": "not_authenticated"})
    assert "csrftoken" not in response.cookies


def test_the_route_only_reads(make_account: MakeAccount) -> None:
    client = browser(make_account("ana"))
    first = client.get(URL)
    assert first.status_code == 200

    response = client.post(URL, HTTP_X_CSRFTOKEN=first.json()["token"])

    assert (response.status_code, response.json()) == (405, {"code": "method_not_allowed"})


def test_the_token_from_the_route_allows_a_same_origin_write_only(
    make_account: MakeAccount,
) -> None:
    ana = make_account("ana")
    community = communities.create_community(ana, "Mix de Quinta").community
    lobby = lobbies.create_lobby(ana, community.pk)
    client = browser(ana)
    fetched = client.get(URL)
    assert fetched.status_code == 200
    headers = {"HTTP_X_CSRFTOKEN": fetched.json()["token"]}
    url = f"/api/lobbies/{lobby.pk}/ready/"

    same = client.put(
        url, {"ready": True}, format="json", HTTP_ORIGIN="http://testserver", **headers
    )

    assert same.status_code == 200
    assert LobbySeat.objects.get(lobby=lobby).ready is True

    other = client.put(
        url, {"ready": False}, format="json", HTTP_ORIGIN="http://testserver:5173", **headers
    )

    assert (other.status_code, other.json()) == (403, {"code": "permission_denied"})
    assert LobbySeat.objects.get(lobby=lobby).ready is True

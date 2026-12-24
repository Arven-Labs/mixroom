"""Erros que não saem do DRF também saem como `{"code": ...}` (P-22)."""

import re
import uuid
from collections.abc import Callable

import pytest
from django.test import override_settings
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.throttling.models import ThrottleHistory

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

URL = "/api/communities/"
DEEP_JSON = b"[" * 100_000 + b"]" * 100_000


def playing(client: APIClient) -> APIClient:
    """O cliente padrão do teste, mas sem levantar exceção em vez de responder 500."""
    client.raise_request_exception = False
    return client


def test_unknown_route_and_malformed_id_are_json_not_found(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = client_for(make_account("ana"))

    for path in ("/api/nao-existe/", f"{URL}nao-e-uuid/", "/fora-da-api/"):
        response = ana.get(path)
        assert (response.status_code, response.get("Content-Type")) == (404, "application/json")
        assert response.json() == {"code": "not_found"}
        assert response.headers.get("Cache-Control") == "no-store"


def test_a_missing_trailing_slash_is_not_redirected(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = client_for(make_account("ana"))
    without_slash = URL.rstrip("/")

    answers = {
        "get": ana.get(without_slash),
        "post": ana.post(without_slash, {"name": "Mix"}, format="json"),
    }

    assert {
        name: (r.status_code, r.get("Content-Type"), r.get("Location"))
        for name, r in answers.items()
    } == {
        "get": (404, "application/json", None),
        "post": (404, "application/json", None),
    }
    assert {name: r.json() for name, r in answers.items()} == {
        name: {"code": "not_found"} for name in answers
    }


def test_deeply_nested_json_is_a_parse_error_on_post_and_put(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = playing(client_for(make_account("ana")))
    ready = f"/api/lobbies/{uuid.uuid4()}/ready/"

    answers = {
        "post": ana.post(URL, DEEP_JSON, content_type="application/json"),
        "put": ana.put(ready, DEEP_JSON, content_type="application/json"),
    }

    assert {name: (r.status_code, r.get("Content-Type")) for name, r in answers.items()} == {
        name: (400, "application/json") for name in answers
    }
    assert {name: r.json() for name, r in answers.items()} == {
        name: {"code": "parse_error"} for name in answers
    }


def test_deep_json_is_not_counted_on_post_and_is_counted_on_put(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    client = playing(client_for(ana))
    ready = f"/api/lobbies/{uuid.uuid4()}/ready/"

    posted = client.post(URL, DEEP_JSON, content_type="application/json")
    assert (posted.status_code, posted.json()) == (400, {"code": "parse_error"})
    assert not ThrottleHistory.objects.filter(key=f"throttle_community_create_{ana.pk}").exists()

    put = client.put(ready, DEEP_JSON, content_type="application/json")
    assert (put.status_code, put.json()) == (400, {"code": "parse_error"})
    row = ThrottleHistory.objects.get(key=f"throttle_lobby_action_{ana.pk}")
    assert len(row.hits) == 1


@override_settings(DATA_UPLOAD_MAX_MEMORY_SIZE=64)
def test_a_body_above_the_django_limit_is_a_json_bad_request(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = playing(client_for(make_account("ana")))

    response = ana.post(URL, {"name": "x" * 512}, format="json")

    assert (response.status_code, response.get("Content-Type")) == (400, "application/json")
    assert response.json() == {"code": "bad_request"}
    assert response.headers.get("Cache-Control") == "no-store"


def test_an_invalid_host_is_a_json_bad_request(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = playing(client_for(make_account("ana")))

    response = ana.get(URL, HTTP_HOST="invalido.test")

    assert (response.status_code, response.get("Content-Type")) == (400, "application/json")
    assert response.json() == {"code": "bad_request"}
    assert response.headers.get("Cache-Control") == "no-store"


def test_a_permission_denied_outside_drf_is_json(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = client_for(make_account("ana"))

    with override_settings(DISALLOWED_USER_AGENTS=[re.compile("agente-ruim")]):
        response = ana.get(URL, HTTP_USER_AGENT="agente-ruim")

    assert (response.status_code, response.get("Content-Type")) == (403, "application/json")
    assert response.json() == {"code": "permission_denied"}
    assert response.headers.get("Cache-Control") == "no-store"


def test_a_csrf_failure_on_the_raw_view_is_json_permission_denied(
    make_account: MakeAccount,
) -> None:
    ana = make_account("ana")
    client = APIClient(enforce_csrf_checks=True)
    client.force_login(ana)

    response = client.post(f"/api/lobbies/{uuid.uuid4()}/events/")

    assert (response.status_code, response.get("Content-Type")) == (403, "application/json")
    assert response.json() == {"code": "permission_denied"}
    assert response.headers.get("Cache-Control") == "no-store"


def test_an_unhandled_error_is_a_json_internal_error(
    make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = make_account("ana")
    client = playing(client_for(ana))

    def explode(*args: object, **kwargs: object) -> None:
        raise RuntimeError("falha proposital")

    monkeypatch.setattr("apps.communities.selectors.memberships_of", explode)

    response = client.get(URL)

    assert (response.status_code, response.get("Content-Type")) == (500, "application/json")
    assert response.json() == {"code": "internal_error"}
    assert response.headers.get("Cache-Control") == "no-store"

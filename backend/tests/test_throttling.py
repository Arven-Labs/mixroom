import json
import os
import subprocess
import sys
import threading
from collections.abc import Callable
from pathlib import Path

import pytest
from django.db import connection
from rest_framework.settings import api_settings
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities.models import Community
from apps.throttling.throttle import ScopedRateThrottle

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

URL = "/api/communities/"
BACKEND = Path(__file__).resolve().parent.parent

CHILD = """\
import json
import os
import uuid

import django

django.setup()

from apps.accounts.models import Account
from rest_framework.test import APIClient

account = Account.objects.get(pk=uuid.UUID(os.environ["THROTTLE_ACCOUNT"]))
client = APIClient(enforce_csrf_checks=True)
client.force_login(account)
client.cookies["csrftoken"] = "a" * 32
client.credentials(HTTP_X_CSRFTOKEN="a" * 32)
response = client.post(
    "/api/communities/", {"name": "Mix de Outro Processo"}, format="json"
)
print(json.dumps({"status": response.status_code, "body": response.json()}))
"""


class FakeClock:
    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def create_invalid(client: APIClient) -> int:
    return int(client.post(URL, {"name": ""}, format="json").status_code)


@pytest.mark.django_db(transaction=True)
def test_the_limit_holds_for_a_request_from_another_process(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    client = client_for(ana)
    assert [create_invalid(client) for _ in range(5)] == [400] * 5

    env = os.environ.copy()
    env.update(
        {
            "DJANGO_SETTINGS_MODULE": "config.settings.test",
            "DB_NAME": str(connection.settings_dict["NAME"]),
            "THROTTLE_ACCOUNT": str(ana.pk),
        }
    )
    child = subprocess.run(  # noqa: S603
        [sys.executable, "-c", CHILD],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )

    assert child.returncode == 0, child.stderr
    assert json.loads(child.stdout) == {"status": 429, "body": {"code": "throttled"}}
    assert not Community.objects.filter(name="Mix de Outro Processo").exists()


@pytest.mark.django_db(transaction=True)
def test_a_simultaneous_burst_cannot_pass_the_limit(
    make_account: MakeAccount,
    client_for: ClientFor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(api_settings.DEFAULT_THROTTLE_RATES, "community_create", "3/min")
    ana = make_account("ana")
    clients = [client_for(ana) for _ in range(8)]
    barrier = threading.Barrier(len(clients))
    answers: list[tuple[int, object]] = []

    def attempt(index: int) -> None:
        try:
            connection.ensure_connection()
            barrier.wait(timeout=10)
            response = clients[index].post(URL, {"name": f"Mix {index}"}, format="json")
            answers.append((response.status_code, response.json()))
        finally:
            connection.close()

    threads = [threading.Thread(target=attempt, args=(i,)) for i in range(len(clients))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert sorted(status for status, _ in answers) == [201, 201, 201] + [429] * 5
    assert [body for status, body in answers if status == 429] == [{"code": "throttled"}] * 5
    assert Community.objects.filter(name__startswith="Mix ").count() == 3


def test_the_window_expires_after_its_duration(
    make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = FakeClock(1_800_000_000.0)
    monkeypatch.setattr(ScopedRateThrottle, "timer", clock)
    client = client_for(make_account("ana"))
    assert [create_invalid(client) for _ in range(5)] == [400] * 5

    refused = client.post(URL, {"name": "Mix"}, format="json")

    assert (refused.status_code, refused.json()) == (429, {"code": "throttled"})
    assert "Retry-After" in refused.headers
    assert 1 <= int(refused.headers["Retry-After"]) <= 60
    assert not Community.objects.exists()

    clock.now += 61
    assert client.post(URL, {"name": "Mix"}, format="json").status_code == 201


def test_a_refused_attempt_does_not_count_in_the_window(
    make_account: MakeAccount, client_for: ClientFor, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = FakeClock(1_800_000_000.0)
    monkeypatch.setattr(ScopedRateThrottle, "timer", clock)
    client = client_for(make_account("ana"))
    assert [create_invalid(client) for _ in range(5)] == [400] * 5

    clock.now += 30
    assert [create_invalid(client) for _ in range(5)] == [429] * 5

    clock.now += 31
    assert client.post(URL, {"name": "Mix"}, format="json").status_code == 201


def test_another_account_has_its_own_limit(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana, bia = make_account("ana"), make_account("bia")
    ana_client = client_for(ana)
    assert [create_invalid(ana_client) for _ in range(5)] == [400] * 5
    assert create_invalid(ana_client) == 429
    response = client_for(bia).post(URL, {"name": "Mix da Bia"}, format="json")
    assert response.status_code == 201

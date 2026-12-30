import threading
import uuid
from collections.abc import Callable

import pytest
from django.db import connection
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import services
from apps.communities.models import Community, FormerMember, Invite, Membership, Role
from apps.communities.serializers import CommunitySerializer
from apps.lobbies import services as lobbies
from apps.lobbies.models import Lobby, LobbySeat
from apps.matches.models import Match, MatchPlayer
from tests.concurrency import behind_the_community_lock, run_together, start_competing

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

URL = "/api/communities/"
NOT_FOUND = (404, {"code": "not_found"})
FORBIDDEN = (403, {"code": "permission_denied"})
NO_SESSION = (403, {"code": "not_authenticated"})


def detail(community_id: object) -> str:
    return f"{URL}{community_id}/"


def add_member(community: Community, account: Account) -> Membership:
    return Membership.objects.create(
        community=community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
    )


def answer(response: object) -> tuple[int, object]:
    status = response.status_code  # type: ignore[attr-defined]
    return status, response.json() if response.content else None  # type: ignore[attr-defined]


class House:
    def __init__(self, make_account: MakeAccount, client_for: ClientFor, suffix: str = "") -> None:
        self.ana = make_account("ana" + suffix)
        self.bia = make_account("bia" + suffix)
        self.community = services.create_community(self.ana, "Mix de Quinta").community
        self.owner = Membership.objects.get(community=self.community, account=self.ana)
        self.member = add_member(self.community, self.bia)
        self.client = client_for(self.ana)

    def invite(self) -> tuple[Invite, str]:
        return services.create_invite(self.owner, 10, 7)


@pytest.fixture
def house(make_account: MakeAccount, client_for: ClientFor) -> House:
    return House(make_account, client_for)


def test_the_owner_renames_and_members_see_the_new_name(
    house: House, client_for: ClientFor
) -> None:
    response = house.client.patch(
        detail(house.community.pk), {"name": "  Várzea São João  "}, format="json"
    )

    assert response.status_code == 200
    assert response.json() == {
        "id": str(house.community.pk),
        "name": "Várzea São João",
        "role": "owner",
        "member_id": str(house.owner.member_id),
    }
    house.community.refresh_from_db()
    assert house.community.name == "Várzea São João"
    seen = client_for(house.bia).get(detail(house.community.pk))
    assert seen.json()["name"] == "Várzea São João"


@pytest.mark.django_db(transaction=True)
def test_the_rename_response_is_built_before_the_community_lock_is_released(
    house: House,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    threads: list[threading.Thread] = []
    outcomes: list[list[str]] = []
    during_reading: list[list[str]] = []
    original = CommunitySerializer.to_representation

    def reading(serializer: CommunitySerializer, membership: Membership) -> dict[str, object]:
        # A exclusão concorrente entra no instante em que a resposta é montada.
        thread, outcome = start_competing(
            lambda: services.delete_community(house.ana, house.community.pk)
        )
        threads.append(thread)
        outcomes.append(outcome)
        during_reading.append(list(outcome))
        return original(serializer, membership)

    monkeypatch.setattr(CommunitySerializer, "to_representation", reading)
    try:
        response = house.client.patch(
            detail(house.community.pk), {"name": "Várzea São João"}, format="json"
        )
    finally:
        for thread in threads:
            thread.join(timeout=30)

    assert response.status_code == 200
    assert response.json()["name"] == "Várzea São João"
    # A exclusão espera a trava da comunidade enquanto a resposta é montada.
    assert during_reading == [[]]
    assert outcomes == [["ok"]]
    assert not Community.objects.filter(pk=house.community.pk).exists()


@pytest.mark.parametrize(
    "name",
    ["a" * 60, "42", "---", "\U0001f680"],
    ids=["60 caracteres", "número", "pontuação", "símbolo"],
)
def test_a_valid_name_can_be_used_to_rename(house: House, name: str) -> None:
    response = house.client.patch(detail(house.community.pk), {"name": name}, format="json")

    assert response.status_code == 200
    assert response.json()["name"] == name


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"name": ""},
        {"name": "   "},
        {"name": "a" * 61},
        {"name": "a\x00b"},
        {"name": None},
        {"name": "a\x1bb"},
        {"name": "a\nb"},
        {"name": "a\u200bb"},
        {"name": "a\u202eb"},
        {"name": "\u3164"},
    ],
    ids=[
        "ausente",
        "vazio",
        "só espaços",
        "61 caracteres",
        "com NUL",
        "nulo",
        "ESC",
        "LF",
        "U+200B",
        "U+202E",
        "só invisível",
    ],
)
def test_an_invalid_name_does_not_rename(house: House, body: dict[str, object]) -> None:
    response = house.client.patch(detail(house.community.pk), body, format="json")

    assert answer(response) == (400, {"code": "invalid_request"})
    house.community.refresh_from_db()
    assert house.community.name == "Mix de Quinta"


def test_a_name_with_a_lone_surrogate_does_not_rename(house: House) -> None:
    body = '{"name": "a\\ud800b"}'

    response = house.client.patch(detail(house.community.pk), body, content_type="application/json")

    assert answer(response) == (400, {"code": "invalid_request"})
    house.community.refresh_from_db()
    assert house.community.name == "Mix de Quinta"


def test_anonymous_cannot_rename_or_delete(house: House) -> None:
    anonymous = APIClient()

    answers = {
        "renomear": anonymous.patch(detail(house.community.pk), {"name": "Outra"}, format="json"),
        "excluir": anonymous.delete(detail(house.community.pk)),
    }

    assert {k: answer(r) for k, r in answers.items()} == {
        "renomear": NO_SESSION,
        "excluir": NO_SESSION,
    }
    assert Community.objects.filter(pk=house.community.pk).exists()


def test_without_the_csrf_token_nothing_changes(house: House) -> None:
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(house.ana)

    answers = {
        "renomear": no_token.patch(detail(house.community.pk), {"name": "Outra"}, format="json"),
        "excluir": no_token.delete(detail(house.community.pk)),
    }

    assert {k: answer(r) for k, r in answers.items()} == {
        "renomear": FORBIDDEN,
        "excluir": FORBIDDEN,
    }
    house.community.refresh_from_db()
    assert house.community.name == "Mix de Quinta"


def test_a_member_cannot_rename_or_delete(house: House, client_for: ClientFor) -> None:
    bia = client_for(house.bia)

    answers = {
        "renomear": bia.patch(detail(house.community.pk), {"name": "Outra"}, format="json"),
        "excluir": bia.delete(detail(house.community.pk)),
    }

    assert {k: answer(r) for k, r in answers.items()} == {
        "renomear": FORBIDDEN,
        "excluir": FORBIDDEN,
    }
    house.community.refresh_from_db()
    assert house.community.name == "Mix de Quinta"


@pytest.mark.parametrize("who", ["stranger", "unknown id"])
def test_who_is_not_a_member_gets_not_found_for_rename_and_delete(
    house: House, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    if who == "stranger":
        outsider = client_for(make_account("estranho"))
        target = house.community.pk
    else:
        outsider = house.client
        target = uuid.uuid4()

    answers = {
        "renomear": outsider.patch(detail(target), {"name": "Outra"}, format="json"),
        "excluir": outsider.delete(detail(target)),
    }

    assert {k: answer(r) for k, r in answers.items()} == {
        "renomear": NOT_FOUND,
        "excluir": NOT_FOUND,
    }
    house.community.refresh_from_db()
    assert house.community.name == "Mix de Quinta"


def test_the_owner_deletes_the_community_and_everything_that_hangs_from_it(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    caio = make_account("caio")
    caio_membership = add_member(house.community, caio)
    services.leave(caio, house.community.pk)
    services.ban(house.ana, house.community.pk, caio_membership.member_id)
    invite, _ = house.invite()
    lobby = lobbies.create_lobby(house.bia, house.community.pk)
    now = timezone.now()
    open_match = Match.objects.create(
        community=house.community,
        started_by=house.ana,
        started_by_member_id=house.owner.member_id,
    )
    finished_match = Match.objects.create(
        community=house.community,
        started_by=house.ana,
        started_by_member_id=house.owner.member_id,
        ended_at=now,
        map_name="Mirage",
        score1=13,
        score2=7,
    )
    MatchPlayer.objects.create(
        match=finished_match,
        account=house.ana,
        member_id=house.owner.member_id,
        team=1,
    )
    other_owner = make_account("outra")
    other = services.create_community(other_owner, "Outra").community
    other_member = add_member(other, make_account("membro-outra"))

    response = house.client.delete(detail(house.community.pk))

    assert response.status_code == 204
    assert response.content == b""
    assert not Community.objects.filter(pk=house.community.pk).exists()
    assert not Membership.objects.filter(community_id=house.community.pk).exists()
    assert not FormerMember.objects.filter(community_id=house.community.pk).exists()
    assert not Invite.objects.filter(community_id=house.community.pk).exists()
    assert not Lobby.objects.filter(community_id=house.community.pk).exists()
    assert not LobbySeat.objects.filter(lobby_id=lobby.pk).exists()
    assert not Match.objects.filter(community_id=house.community.pk).exists()
    assert not MatchPlayer.objects.filter(match_id__in=[open_match.pk, finished_match.pk]).exists()
    assert Account.objects.filter(pk__in=[house.ana.pk, house.bia.pk, caio.pk]).count() == 3
    assert Community.objects.filter(pk=other.pk).exists()
    assert Membership.objects.filter(pk=other_member.pk).exists()


def test_the_old_invite_stops_working_after_the_community_is_deleted(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    _, code = house.invite()
    assert house.client.delete(detail(house.community.pk)).status_code == 204

    response = client_for(make_account("novo")).post(
        "/api/invites/redeem/", {"invite_code": code}, format="json"
    )

    assert answer(response) == NOT_FOUND


def test_the_deleted_community_disappears_from_the_list_and_detail(
    house: House, client_for: ClientFor
) -> None:
    assert house.client.delete(detail(house.community.pk)).status_code == 204

    assert house.client.get(detail(house.community.pk)).status_code == 404
    assert house.client.get(URL).json()["communities"] == []
    assert client_for(house.bia).get(detail(house.community.pk)).status_code == 404


def test_deleting_frees_the_owner_slot_at_the_limit(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    ana = make_account("ana")
    client = client_for(ana)
    ids = [services.create_community(ana, f"Comunidade {n}").community.pk for n in range(5)]
    assert client.post(URL, {"name": "Sexta"}, format="json").status_code == 409

    assert client.delete(detail(ids[0])).status_code == 204

    assert client.post(URL, {"name": "Sexta"}, format="json").status_code == 201


def test_deleting_again_is_not_found(house: House) -> None:
    assert house.client.delete(detail(house.community.pk)).status_code == 204

    assert answer(house.client.delete(detail(house.community.pk))) == NOT_FOUND


def test_rename_and_delete_share_thirty_a_minute(house: House) -> None:
    community = house.community.pk
    for _ in range(15):
        assert (
            house.client.patch(detail(community), {"name": "Mix"}, format="json").status_code == 200
        )
        assert house.client.delete(detail(uuid.uuid4())).status_code == 404

    refused = {
        "renomear": house.client.patch(detail(community), {"name": "Outra"}, format="json"),
        "excluir": house.client.delete(detail(community)),
    }

    assert {k: answer(r) for k, r in refused.items()} == {
        "renomear": (429, {"code": "throttled"}),
        "excluir": (429, {"code": "throttled"}),
    }
    assert house.client.get(detail(community)).status_code == 200
    assert Community.objects.get(pk=community).name == "Mix"


class _FalhaNoAviso(Exception):
    pass


def _boom(community_id: uuid.UUID) -> None:
    raise _FalhaNoAviso("falha no aviso")


def _deleting(account: Account, community_id: uuid.UUID) -> Callable[[], object]:
    return lambda: services.delete_community(account, community_id)


def _redeeming(account: Account, code: str) -> Callable[[], object]:
    return lambda: services.redeem_invite(account, code)


def _creating_invite(owner: Membership) -> Callable[[], object]:
    return lambda: services.create_invite(owner, 10, 7)


def _lock_timeout() -> None:
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL lock_timeout = '2s'")


@pytest.mark.django_db(transaction=True)
def test_deleting_waits_for_the_community_before_locking_invites(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    house = House(make_account, client_for)
    house.invite()

    def meanwhile() -> None:
        _lock_timeout()
        locked = list(
            Invite.objects.filter(community_id=house.community.pk)
            .select_for_update(no_key=True)
            .values_list("pk", flat=True)
        )
        assert len(locked) == 1

    waited, outcomes = behind_the_community_lock(
        house.community.pk,
        lambda: services.delete_community(house.ana, house.community.pk),
        meanwhile,
    )

    assert (waited, outcomes) == (True, ["ok"])
    assert not Community.objects.filter(pk=house.community.pk).exists()


@pytest.mark.django_db(transaction=True)
def test_redeeming_waits_for_the_community_before_locking_the_invite(
    make_account: MakeAccount, client_for: ClientFor
) -> None:
    house = House(make_account, client_for)
    _, code = house.invite()
    eva = make_account("eva")

    def meanwhile() -> None:
        _lock_timeout()
        locked = list(
            Invite.objects.filter(community_id=house.community.pk)
            .select_for_update(no_key=True)
            .values_list("pk", flat=True)
        )
        assert len(locked) == 1

    waited, outcomes = behind_the_community_lock(
        house.community.pk,
        lambda: services.redeem_invite(eva, code),
        meanwhile,
    )

    assert (waited, outcomes) == (True, ["ok"])
    assert Membership.objects.filter(community_id=house.community.pk, account=eva).exists()


@pytest.mark.django_db(transaction=True)
def test_creating_an_invite_while_deleting_and_redeeming_does_not_deadlock(
    make_account: MakeAccount, monkeypatch: pytest.MonkeyPatch
) -> None:
    codes = [f"{n:022d}" for n in range(20)]
    pending = list(codes)
    monkeypatch.setattr(services.secrets, "token_urlsafe", lambda _n=16: pending.pop(0))

    for n, code in enumerate(codes):
        ana = make_account(f"ana-3-{n}")
        community = services.create_community(ana, f"Comunidade 3-{n}").community
        owner = Membership.objects.get(community=community, account=ana)
        eva = make_account(f"eva-3-{n}")

        outcomes = run_together(
            _creating_invite(owner),
            _deleting(ana, community.pk),
            _redeeming(eva, code),
            refusals=(services.InviteNotFound, services.MemberNotFound),
        )

        assert len(outcomes) == 3
        assert set(outcomes) <= {"ok", "InviteNotFound", "MemberNotFound"}
        assert len(pending) == len(codes) - (n + 1)
        assert not Community.objects.filter(pk=community.pk).exists()
        assert not Invite.objects.filter(community_id=community.pk).exists()


def test_redeeming_after_the_community_vanishes_between_lookup_and_lock(
    house: House, make_account: MakeAccount, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, code = house.invite()
    eva = make_account("eva")
    original = services.lock_community

    def gone(community_id: uuid.UUID) -> Community:
        Community.objects.filter(pk=community_id).delete()
        return original(community_id)

    monkeypatch.setattr(services, "lock_community", gone)

    with pytest.raises(services.InviteNotFound):
        services.redeem_invite(eva, code)

    assert Community.objects.filter(pk=house.community.pk).exists()
    assert not Membership.objects.filter(community_id=house.community.pk, account=eva).exists()


@pytest.mark.django_db(transaction=True)
def test_a_failure_while_deleting_rolls_everything_back(
    house: House, monkeypatch: pytest.MonkeyPatch
) -> None:
    from apps.lobbies import realtime

    house.invite()
    lobby = lobbies.create_lobby(house.bia, house.community.pk)
    match = Match.objects.create(
        community=house.community,
        started_by=house.ana,
        started_by_member_id=house.owner.member_id,
    )
    monkeypatch.setattr(realtime, "notify_community_deleted", _boom, raising=False)

    with pytest.raises(_FalhaNoAviso):
        services.delete_community(house.ana, house.community.pk)

    assert Community.objects.filter(pk=house.community.pk).exists()
    assert Membership.objects.filter(community_id=house.community.pk).count() == 2
    assert Invite.objects.filter(community_id=house.community.pk).exists()
    assert Lobby.objects.filter(pk=lobby.pk).exists()
    assert Match.objects.filter(pk=match.pk).exists()


def test_creating_an_invite_with_a_stale_membership_is_not_found(house: House) -> None:
    assert house.client.delete(detail(house.community.pk)).status_code == 204

    with pytest.raises(services.MemberNotFound):
        services.create_invite(house.owner, 10, 7)


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("action", ["renomear", "excluir"])
@pytest.mark.parametrize("change", ["demote", "gone"])
def test_a_change_while_waiting_reads_the_membership_again(
    make_account: MakeAccount, client_for: ClientFor, action: str, change: str
) -> None:
    house = House(make_account, client_for)
    community = house.community.pk
    call = (
        (lambda: services.rename_community(house.ana, community, "Outra"))
        if action == "renomear"
        else (lambda: services.delete_community(house.ana, community))
    )

    def meanwhile() -> None:
        rows = Membership.objects.filter(community_id=community, account=house.ana)
        if change == "demote":
            rows.update(role=Role.MEMBER)
        else:
            rows.delete()

    waited, outcomes = behind_the_community_lock(community, call, meanwhile)

    assert waited is True
    assert outcomes == ["NotOwner" if change == "demote" else "MemberNotFound"]
    assert Community.objects.filter(pk=community, name="Mix de Quinta").exists()


@pytest.mark.django_db(transaction=True)
def test_deleting_while_redeeming_the_same_invite_does_not_deadlock(
    make_account: MakeAccount,
) -> None:
    for n in range(20):
        ana = make_account(f"ana-{n}")
        community = services.create_community(ana, f"Comunidade {n}").community
        owner = Membership.objects.get(community=community, account=ana)
        _, code = services.create_invite(owner, 10, 7)
        eva = make_account(f"eva-{n}")

        outcomes = run_together(
            _deleting(ana, community.pk),
            _redeeming(eva, code),
            refusals=(services.InviteNotFound, services.MemberNotFound),
        )

        assert outcomes in (["InviteNotFound", "ok"], ["ok", "ok"])
        assert not Community.objects.filter(pk=community.pk).exists()
        assert not Membership.objects.filter(community_id=community.pk).exists()

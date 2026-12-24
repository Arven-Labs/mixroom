import uuid
from collections.abc import Callable
from datetime import datetime, timedelta

import pytest
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import services
from apps.communities.models import Community, FormerMember, Invite, Membership, Role
from apps.lobbies import services as lobbies
from apps.lobbies.models import Lobby, LobbySeat
from tests import concurrency
from tests.concurrency import behind_the_community_lock

pytestmark = pytest.mark.django_db

MakeAccount = Callable[[str], Account]
ClientFor = Callable[[Account], APIClient]

NOT_FOUND = (404, {"code": "not_found"})
FORBIDDEN = (403, {"code": "permission_denied"})


def leave_url(community_id: object) -> str:
    return f"/api/communities/{community_id}/leave/"


def member_url(community_id: object, member_id: object) -> str:
    return f"/api/communities/{community_id}/members/{member_id}/"


def bans_url(community_id: object) -> str:
    return f"/api/communities/{community_id}/bans/"


def ban_url(community_id: object, member_id: object) -> str:
    return f"/api/communities/{community_id}/bans/{member_id}/"


def former_members_url(community_id: object) -> str:
    return f"/api/communities/{community_id}/former-members/"


def answer(response: object) -> tuple[int, object]:
    status = response.status_code  # type: ignore[attr-defined]
    return status, response.json() if response.content else None  # type: ignore[attr-defined]


def redeem(client: APIClient, code: str) -> tuple[int, object]:
    return answer(client.post("/api/invites/redeem/", {"invite_code": code}, format="json"))


def invite_to(community: Community, max_uses: int = 10) -> tuple[Invite, str]:
    owner = Membership.objects.get(community=community, role=Role.OWNER)
    return services.create_invite(owner, max_uses, 7)


def handle(community: Community, account: Account) -> uuid.UUID:
    """O `member_id` público da conta nesta comunidade (atual ou de ex-membro)."""
    membership = Membership.objects.filter(community=community, account=account).first()
    if membership is not None:
        return membership.member_id
    return FormerMember.objects.get(community=community, account=account).member_id


def add(community: Community, account: Account) -> None:
    former = FormerMember.objects.filter(community=community, account=account).first()
    member_id = former.member_id if former is not None else uuid.uuid4()
    Membership.objects.create(
        community=community, account=account, role=Role.MEMBER, member_id=member_id
    )


def members(community: Community) -> set[uuid.UUID]:
    return set(Membership.objects.filter(community=community).values_list("account_id", flat=True))


def former(community: Community, account: Account) -> list[tuple[uuid.UUID | None, bool]]:
    """(convite de origem, está banido) de cada linha de ex-membro."""
    rows = FormerMember.objects.filter(community=community, account=account)
    return [(row.invite_id, row.banned_at is not None) for row in rows]


def banned_at(community: Community, account: Account) -> datetime | None:
    return FormerMember.objects.get(community=community, account=account).banned_at


class House:
    """A comunidade da Ana (dona), com Bia e Caio."""

    def __init__(self, make_account: MakeAccount, suffix: str = "") -> None:
        self.ana, self.bia, self.caio = (make_account(n + suffix) for n in ("ana", "bia", "caio"))
        self.community = services.create_community(self.ana, "Mix de Quinta").community
        add(self.community, self.bia)
        add(self.community, self.caio)
        self.everyone = {self.ana.pk, self.bia.pk, self.caio.pk}


@pytest.fixture
def house(make_account: MakeAccount) -> House:
    return House(make_account)


# --- sair ---


def test_a_member_leaves(house: House, client_for: ClientFor) -> None:
    client = client_for(house.bia)

    response = client.post(leave_url(house.community.pk))

    assert response.status_code == 204
    assert members(house.community) == {house.ana.pk, house.caio.pk}
    assert former(house.community, house.bia) == [(None, False)]
    assert answer(client.get(f"/api/communities/{house.community.pk}/")) == NOT_FOUND
    assert answer(client.post(leave_url(house.community.pk))) == NOT_FOUND


def test_the_owner_cannot_leave(house: House, client_for: ClientFor) -> None:
    response = client_for(house.ana).post(leave_url(house.community.pk))

    assert answer(response) == (409, {"code": "owner_cannot_leave"})
    assert members(house.community) == house.everyone
    assert not FormerMember.objects.exists()


# --- remover ---


def test_the_owner_removes_a_member_who_may_come_back(house: House, client_for: ClientFor) -> None:
    owner = client_for(house.ana)
    url = member_url(house.community.pk, handle(house.community, house.bia))

    response = owner.delete(url)

    assert response.status_code == 204
    assert members(house.community) == {house.ana.pk, house.caio.pk}
    assert former(house.community, house.bia) == [(None, False)]
    assert answer(owner.delete(url)) == NOT_FOUND
    _, code = invite_to(house.community)
    assert redeem(client_for(house.bia), code)[0] == 200
    assert members(house.community) == house.everyone


def test_only_a_member_of_this_community_can_be_removed(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani = make_account("dani")
    other = services.create_community(dani, "Do Dani").community
    owner = client_for(house.ana)

    responses = [
        answer(owner.delete(member_url(house.community.pk, who)))
        for who in (handle(other, dani), uuid.uuid4())
    ]

    assert responses == [NOT_FOUND, NOT_FOUND]
    assert members(other) == {dani.pk}
    assert not FormerMember.objects.exists()


def test_the_owner_cannot_remove_or_ban_herself(house: House, client_for: ClientFor) -> None:
    owner = client_for(house.ana)
    refused = (409, {"code": "owner_cannot_leave"})

    removed = owner.delete(member_url(house.community.pk, handle(house.community, house.ana)))
    banned = owner.put(ban_url(house.community.pk, handle(house.community, house.ana)))

    assert (answer(removed), answer(banned)) == (refused, refused)
    assert members(house.community) == house.everyone
    assert not FormerMember.objects.exists()


def test_removing_frees_a_place_in_a_full_community(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    for n in range(47):
        add(house.community, make_account(f"extra-{n}"))
    _, code = invite_to(house.community)
    newcomer = client_for(make_account("dani"))
    assert redeem(newcomer, code) == (409, {"code": "community_full"})

    client_for(house.ana).delete(member_url(house.community.pk, handle(house.community, house.bia)))

    assert redeem(newcomer, code)[0] == 200


# --- banir ---


def test_the_owner_bans_a_member(house: House, client_for: ClientFor) -> None:
    owner = client_for(house.ana)

    response = owner.put(ban_url(house.community.pk, handle(house.community, house.bia)))

    assert response.status_code == 204
    assert members(house.community) == {house.ana.pk, house.caio.pk}
    assert former(house.community, house.bia) == [(None, True)]
    listed = owner.get(bans_url(house.community.pk))
    assert listed.status_code == 200
    assert [set(item) for item in listed.json()] == [{"member_id", "banned_at"}]
    assert [item["member_id"] for item in listed.json()] == [
        str(handle(house.community, house.bia))
    ]


def test_someone_who_already_left_can_be_banned(house: House, client_for: ClientFor) -> None:
    services.leave(house.bia, house.community.pk)

    response = client_for(house.ana).put(
        ban_url(house.community.pk, handle(house.community, house.bia))
    )

    assert response.status_code == 204
    assert former(house.community, house.bia) == [(None, True)]


def test_someone_who_was_never_a_member_cannot_be_banned(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani, eva = make_account("dani"), make_account("eva")
    other = services.create_community(dani, "Do Dani").community
    # A Eva é ex-membro de outra comunidade, o que não vale aqui.
    add(other, eva)
    services.leave(eva, other.pk)
    owner = client_for(house.ana)

    responses = [
        answer(owner.put(ban_url(house.community.pk, who)))
        for who in (handle(other, dani), handle(other, eva), uuid.uuid4())
    ]

    assert responses == [NOT_FOUND] * 3
    assert not FormerMember.objects.filter(community=house.community).exists()


def test_the_list_of_bans_is_only_of_this_community(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani, eva = make_account("dani"), make_account("eva")
    other = services.create_community(dani, "Do Dani").community
    add(other, eva)
    services.ban(dani, other.pk, handle(other, eva))
    services.leave(house.caio, house.community.pk)

    listed = client_for(house.ana).get(bans_url(house.community.pk))

    assert answer(listed) == (200, [])


def test_a_banned_person_cannot_use_any_invite(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    first, first_code = invite_to(house.community)
    second, second_code = invite_to(house.community)
    services.ban(house.ana, house.community.pk, handle(house.community, house.bia))
    banned = client_for(house.bia)
    refused = (409, {"code": "banned"})

    assert redeem(banned, first_code) == refused
    assert redeem(banned, second_code) == refused
    Invite.objects.filter(pk=second.pk).update(revoked_at=timezone.now())
    assert redeem(banned, second_code) == refused

    assert house.bia.pk not in members(house.community)
    assert list(Invite.objects.values_list("uses", flat=True)) == [0, 0]
    # O banimento é só dessa pessoa: outra entra pelo mesmo convite.
    assert redeem(client_for(make_account("eva")), first_code)[0] == 200
    # O banimento é desta comunidade.
    dani = make_account("dani")
    other = services.create_community(dani, "Do Dani").community
    assert redeem(banned, invite_to(other)[1])[0] == 200


def test_a_ban_and_its_lifting_touch_one_person_in_one_community(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani = make_account("dani")
    other = services.create_community(dani, "Do Dani").community
    add(other, house.bia)
    services.ban(dani, other.pk, handle(other, house.bia))
    services.leave(house.caio, house.community.pk)
    services.leave(house.bia, house.community.pk)
    owner = client_for(house.ana)

    owner.put(ban_url(house.community.pk, handle(house.community, house.bia)))

    assert former(house.community, house.caio) == [(None, False)]
    # Haver ex-membro não torna banível quem nunca foi daqui.
    assert answer(owner.put(ban_url(house.community.pk, uuid.uuid4()))) == NOT_FOUND

    owner.put(ban_url(house.community.pk, handle(house.community, house.caio)))
    owner.delete(ban_url(house.community.pk, handle(house.community, house.bia)))

    assert former(house.community, house.bia) == [(None, False)]
    assert former(house.community, house.caio) == [(None, True)]
    assert former(other, house.bia) == [(None, True)]


def test_the_list_of_bans_comes_in_the_order_they_happened(
    house: House, client_for: ClientFor
) -> None:
    services.ban(house.ana, house.community.pk, handle(house.community, house.caio))
    services.ban(house.ana, house.community.pk, handle(house.community, house.bia))
    # A data contraria a ordem de gravação: só ordenar por ela dá esta lista.
    earlier = timezone.now() - timedelta(days=1)
    FormerMember.objects.filter(account=house.bia).update(banned_at=earlier)

    listed = client_for(house.ana).get(bans_url(house.community.pk)).json()

    assert [item["member_id"] for item in listed] == [
        str(handle(house.community, house.bia)),
        str(handle(house.community, house.caio)),
    ]
    dates = [datetime.fromisoformat(item["banned_at"]) for item in listed]
    assert dates == [earlier, banned_at(house.community, house.caio)]


def test_banning_again_keeps_the_first_date(house: House, client_for: ClientFor) -> None:
    owner = client_for(house.ana)
    url = ban_url(house.community.pk, handle(house.community, house.bia))
    assert owner.put(url).status_code == 204
    first = banned_at(house.community, house.bia)

    assert owner.put(url).status_code == 204

    assert first is not None
    assert banned_at(house.community, house.bia) == first


def test_lifting_a_ban_lets_an_invite_work_again(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    _, code = invite_to(house.community)
    services.ban(house.ana, house.community.pk, handle(house.community, house.bia))
    owner = client_for(house.ana)
    url = ban_url(house.community.pk, handle(house.community, house.bia))

    statuses = [owner.delete(url).status_code for _ in range(2)]

    assert statuses == [204, 204]
    assert answer(owner.get(bans_url(house.community.pk))) == (200, [])
    assert owner.delete(ban_url(house.community.pk, uuid.uuid4())).status_code == 204
    # Desbanir não devolve a pessoa: ela precisa de um convite.
    assert house.bia.pk not in members(house.community)
    assert redeem(client_for(house.bia), code)[0] == 200


def test_ban_lift_rejoin_and_ban_again(house: House, client_for: ClientFor) -> None:
    _, code = invite_to(house.community)
    services.ban(house.ana, house.community.pk, handle(house.community, house.bia))
    services.unban(house.ana, house.community.pk, handle(house.community, house.bia))
    assert redeem(client_for(house.bia), code)[0] == 200

    services.ban(house.ana, house.community.pk, handle(house.community, house.bia))

    assert house.bia.pk not in members(house.community)
    assert [banned for _, banned in former(house.community, house.bia)] == [True]


def test_the_account_uuid_is_not_a_member_id(house: House, client_for: ClientFor) -> None:
    owner = client_for(house.ana)

    removed = owner.delete(member_url(house.community.pk, house.bia.pk))
    banned = owner.put(ban_url(house.community.pk, house.bia.pk))

    assert [answer(removed), answer(banned)] == [NOT_FOUND, NOT_FOUND]
    assert members(house.community) == house.everyone
    assert not FormerMember.objects.exists()


def test_the_account_uuid_does_not_unban_or_ban(house: House, client_for: ClientFor) -> None:
    owner = client_for(house.ana)
    services.ban(house.ana, house.community.pk, handle(house.community, house.bia))
    first_ban = banned_at(house.community, house.bia)
    assert first_ban is not None

    unban = owner.delete(ban_url(house.community.pk, house.bia.pk))
    ban_again = owner.put(ban_url(house.community.pk, house.bia.pk))

    assert unban.status_code == 204  # handle desconhecido: o UPDATE de zero linhas é mudo
    assert answer(ban_again) == NOT_FOUND
    assert banned_at(house.community, house.bia) == first_ban
    proper = owner.delete(ban_url(house.community.pk, handle(house.community, house.bia)))
    assert proper.status_code == 204
    assert banned_at(house.community, house.bia) is None


def test_leaving_and_coming_back_keeps_the_member_id_in_every_response(
    house: House, client_for: ClientFor
) -> None:
    owner = client_for(house.ana)
    original = handle(house.community, house.bia)
    services.leave(house.bia, house.community.pk)

    listed = owner.get(former_members_url(house.community.pk)).json()
    assert [item["member_id"] for item in listed] == [str(original)]

    _, code = invite_to(house.community)
    assert redeem(client_for(house.bia), code)[0] == 200

    assert handle(house.community, house.bia) == original
    detail = client_for(house.bia).get(f"/api/communities/{house.community.pk}/").json()
    assert detail["member_id"] == str(original)
    assert (str(original), "member") in [(m["member_id"], m["role"]) for m in detail["members"]]


# --- ex-membros (P-29) ---


def test_the_list_of_former_members_starts_empty(house: House, client_for: ClientFor) -> None:
    response = client_for(house.ana).get(former_members_url(house.community.pk))

    assert answer(response) == (200, [])


def test_the_owner_sees_who_left_and_which_invite_brought_them(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    invite, code = invite_to(house.community)
    dani = make_account("dani")
    assert redeem(client_for(dani), code)[0] == 200
    services.leave(dani, house.community.pk)
    row = FormerMember.objects.get(community=house.community, account=dani)

    response = client_for(house.ana).get(former_members_url(house.community.pk))

    assert response.status_code == 200
    listed = response.json()
    assert len(listed) == 1
    item = listed[0]
    assert set(item) == {"member_id", "left_at", "invite_id"}
    assert item["member_id"] == str(handle(house.community, dani))
    assert item["invite_id"] == str(invite.pk)
    assert datetime.fromisoformat(item["left_at"]) == row.left_at


def test_a_removed_member_appears_in_the_list(house: House, client_for: ClientFor) -> None:
    services.remove_member(house.ana, house.community.pk, handle(house.community, house.bia))
    row = FormerMember.objects.get(community=house.community, account=house.bia)

    response = client_for(house.ana).get(former_members_url(house.community.pk))

    assert response.status_code == 200
    listed = response.json()
    assert len(listed) == 1
    assert listed[0]["member_id"] == str(handle(house.community, house.bia))
    assert listed[0]["invite_id"] is None
    assert datetime.fromisoformat(listed[0]["left_at"]) == row.left_at


def test_a_banned_former_member_is_not_listed_and_returns_when_unbanned(
    house: House, client_for: ClientFor
) -> None:
    owner = client_for(house.ana)
    url = former_members_url(house.community.pk)
    assert answer(owner.get(url)) == (200, [])
    owner.put(ban_url(house.community.pk, handle(house.community, house.bia)))

    assert answer(owner.get(url)) == (200, [])
    owner.delete(ban_url(house.community.pk, handle(house.community, house.bia)))
    listed = owner.get(url)
    assert listed.status_code == 200
    assert [item["member_id"] for item in listed.json()] == [
        str(handle(house.community, house.bia))
    ]


def test_a_member_who_came_back_is_not_listed(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    services.remove_member(house.ana, house.community.pk, handle(house.community, house.bia))
    _, code = invite_to(house.community)
    assert redeem(client_for(house.bia), code)[0] == 200
    assert FormerMember.objects.filter(community=house.community, account=house.bia).exists()

    response = client_for(house.ana).get(former_members_url(house.community.pk))

    assert answer(response) == (200, [])


def test_who_left_twice_appears_once_with_the_last_exit(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    client = client_for(house.bia)
    services.leave(house.bia, house.community.pk)
    first_left = FormerMember.objects.get(community=house.community, account=house.bia).left_at
    second_invite, code = invite_to(house.community)
    assert redeem(client, code)[0] == 200
    services.leave(house.bia, house.community.pk)

    listed = client_for(house.ana).get(former_members_url(house.community.pk)).json()

    assert [item["member_id"] for item in listed] == [str(handle(house.community, house.bia))]
    assert listed[0]["invite_id"] == str(second_invite.pk)
    assert datetime.fromisoformat(listed[0]["left_at"]) > first_left


def test_the_list_of_former_members_is_only_of_this_community(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani, eva = make_account("dani"), make_account("eva")
    other = services.create_community(dani, "Do Dani").community
    add(other, eva)
    services.leave(eva, other.pk)
    services.leave(house.bia, house.community.pk)

    response = client_for(house.ana).get(former_members_url(house.community.pk))

    assert response.status_code == 200
    assert [item["member_id"] for item in response.json()] == [
        str(handle(house.community, house.bia))
    ]


def test_a_member_of_another_community_is_still_a_former_member_here(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani = make_account("dani")
    other = services.create_community(dani, "Do Dani").community
    services.leave(house.bia, house.community.pk)
    add(other, house.bia)

    listed = client_for(house.ana).get(former_members_url(house.community.pk)).json()

    assert [item["member_id"] for item in listed] == [str(handle(house.community, house.bia))]


def test_former_members_come_in_the_order_they_left(house: House, client_for: ClientFor) -> None:
    services.leave(house.caio, house.community.pk)
    services.leave(house.bia, house.community.pk)
    # A data contraria a ordem de gravação: só ordenar por ela dá esta lista.
    earlier = timezone.now() - timedelta(days=1)
    FormerMember.objects.filter(account=house.bia).update(left_at=earlier)

    listed = client_for(house.ana).get(former_members_url(house.community.pk)).json()

    assert [item["member_id"] for item in listed] == [
        str(handle(house.community, house.bia)),
        str(handle(house.community, house.caio)),
    ]
    dates = [datetime.fromisoformat(item["left_at"]) for item in listed]
    assert dates == [earlier, FormerMember.objects.get(account=house.caio).left_at]


def test_a_tie_in_the_exit_date_breaks_by_insertion_order(
    house: House, client_for: ClientFor
) -> None:
    services.leave(house.caio, house.community.pk)
    services.leave(house.bia, house.community.pk)
    same = timezone.now() - timedelta(days=1)
    FormerMember.objects.filter(community=house.community).update(left_at=same)
    rows = list(FormerMember.objects.filter(community=house.community).order_by("pk"))

    listed = client_for(house.ana).get(former_members_url(house.community.pk)).json()

    assert [item["member_id"] for item in listed] == [
        str(handle(house.community, row.account)) for row in rows
    ]


def test_a_member_cannot_see_former_members(house: House, client_for: ClientFor) -> None:
    services.leave(house.bia, house.community.pk)

    response = client_for(house.caio).get(former_members_url(house.community.pk))

    assert answer(response) == FORBIDDEN


def test_a_deleted_invite_leaves_no_origin(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    invite, code = invite_to(house.community)
    dani = make_account("dani")
    assert redeem(client_for(dani), code)[0] == 200
    services.leave(dani, house.community.pk)
    row = FormerMember.objects.get(community=house.community, account=dani)
    assert row.invite_id == invite.pk
    Invite.objects.filter(pk=invite.pk).delete()

    listed = client_for(house.ana).get(former_members_url(house.community.pk)).json()

    assert len(listed) == 1
    assert listed[0]["invite_id"] is None


# --- de onde a pessoa veio ---


def test_the_invite_of_origin_is_kept_on_entry_and_on_exit(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani = make_account("dani")
    first, first_code = invite_to(house.community)
    second, second_code = invite_to(house.community)
    client = client_for(dani)

    assert redeem(client, first_code)[0] == 200
    assert Membership.objects.get(account=dani).invite_id == first.pk
    services.leave(dani, house.community.pk)
    assert former(house.community, dani) == [(first.pk, False)]
    left_first = FormerMember.objects.get(account=dani).left_at

    assert redeem(client, second_code)[0] == 200
    services.leave(dani, house.community.pk)

    assert former(house.community, dani) == [(second.pk, False)]
    assert FormerMember.objects.get(account=dani).left_at > left_first


def uses(invite: Invite) -> int:
    return Invite.objects.get(pk=invite.pk).uses


def test_coming_back_does_not_spend_a_use(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani = make_account("dani")
    first, first_code = invite_to(house.community, max_uses=2)
    second, second_code = invite_to(house.community)
    client = client_for(dani)
    assert redeem(client, first_code)[0] == 200

    for code in (first_code, second_code):
        services.leave(dani, house.community.pk)
        assert redeem(client, code)[0] == 200

    assert (uses(first), uses(second)) == (1, 0)
    assert Membership.objects.get(account=dani).invite_id == second.pk
    # O uso que sobrou é de outra pessoa; esgotado, o convite não serve nem para quem volta.
    assert redeem(client_for(make_account("eva")), first_code)[0] == 200
    services.leave(dani, house.community.pk)
    assert redeem(client, first_code) == (409, {"code": "invite_exhausted"})


@pytest.mark.parametrize("how", ["removed", "unbanned"])
def test_who_was_put_out_comes_back_without_spending_but_not_by_a_dead_invite(
    house: House, client_for: ClientFor, how: str
) -> None:
    alive, code = invite_to(house.community)
    dead, dead_code = invite_to(house.community)
    owner = Membership.objects.get(community=house.community, role=Role.OWNER)
    services.revoke_invite(owner, dead.pk)
    if how == "removed":
        services.remove_member(house.ana, house.community.pk, handle(house.community, house.bia))
    else:
        services.ban(house.ana, house.community.pk, handle(house.community, house.bia))
        services.unban(house.ana, house.community.pk, handle(house.community, house.bia))
    client = client_for(house.bia)

    assert redeem(client, dead_code) == (409, {"code": "invite_revoked"})
    assert redeem(client, code)[0] == 200

    assert uses(alive) == 0


def test_having_passed_through_another_community_still_spends_a_use(
    house: House, make_account: MakeAccount, client_for: ClientFor
) -> None:
    dani, eva = make_account("dani"), make_account("eva")
    other = services.create_community(dani, "Do Dani").community
    add(other, eva)
    services.leave(eva, other.pk)
    invite, code = invite_to(house.community)

    assert redeem(client_for(eva), code)[0] == 200

    assert uses(invite) == 1


# --- quem pode ---


def test_a_member_cannot_remove_ban_or_see_bans(house: House, client_for: ClientFor) -> None:
    services.ban(house.ana, house.community.pk, handle(house.community, house.bia))
    add(house.community, house.bia)
    client = client_for(house.caio)
    community = house.community.pk
    target = handle(house.community, house.bia)

    responses = [
        client.delete(member_url(community, target)),
        client.put(ban_url(community, target)),
        client.delete(ban_url(community, target)),
        client.get(bans_url(community)),
    ]

    assert [answer(r) for r in responses] == [FORBIDDEN] * 4
    assert members(house.community) == house.everyone
    assert former(house.community, house.bia) == [(None, True)]


def ask_everything(client: APIClient, community_id: object, target: object) -> dict[str, object]:
    return {
        "sair": client.post(leave_url(community_id)),
        "remover": client.delete(member_url(community_id, target)),
        "listar": client.get(bans_url(community_id)),
        "ex-membros": client.get(former_members_url(community_id)),
        "banir": client.put(ban_url(community_id, target)),
        "desbanir": client.delete(ban_url(community_id, target)),
    }


@pytest.mark.parametrize("who", ["stranger", "owner of another"])
def test_who_is_not_a_member_finds_nothing(
    house: House, make_account: MakeAccount, client_for: ClientFor, who: str
) -> None:
    outro = make_account("outro")
    if who == "owner of another":
        services.create_community(outro, "Do outro")

    responses = ask_everything(
        client_for(outro), house.community.pk, handle(house.community, house.bia)
    )

    assert {k: answer(r) for k, r in responses.items()} == {k: NOT_FOUND for k in responses}
    assert members(house.community) == house.everyone
    assert not FormerMember.objects.exists()


def test_anonymous_and_missing_csrf_are_refused(house: House) -> None:
    anonymous = APIClient()
    no_token = APIClient(enforce_csrf_checks=True)
    no_token.force_login(house.ana)

    for client, code in ((anonymous, "not_authenticated"), (no_token, "permission_denied")):
        responses = ask_everything(client, house.community.pk, handle(house.community, house.bia))
        if client is no_token:
            responses.pop("listar")
            responses.pop("ex-membros")

        assert {k: answer(r) for k, r in responses.items()} == {
            k: (403, {"code": code}) for k in responses
        }

    assert members(house.community) == house.everyone


# --- o lobby de quem sai ---


@pytest.mark.parametrize("how", ["leave", "remove", "ban"])
def test_the_lobby_left_with_nobody_is_deleted(
    house: House, make_account: MakeAccount, how: str
) -> None:
    dani = make_account("dani")
    other = services.create_community(dani, "Do Dani").community
    # Sem vaga nenhuma, direto no banco: só o filtro por comunidade o poupa.
    elsewhere = Lobby.objects.create(
        community=other, created_by=dani, created_by_member_id=uuid.uuid4()
    )
    lobbies.create_lobby(house.bia, house.community.pk)

    out = {
        "leave": lambda: services.leave(house.bia, house.community.pk),
        "remove": lambda: services.remove_member(
            house.ana, house.community.pk, handle(house.community, house.bia)
        ),
        "ban": lambda: services.ban(
            house.ana, house.community.pk, handle(house.community, house.bia)
        ),
    }
    out[how]()

    assert [lobby.pk for lobby in Lobby.objects.all()] == [elsewhere.pk]


def test_the_lobby_with_someone_left_stays(house: House, client_for: ClientFor) -> None:
    original = handle(house.community, house.bia)
    lobby = lobbies.create_lobby(house.bia, house.community.pk)
    lobbies.join(house.caio, lobby.pk)

    services.remove_member(house.ana, house.community.pk, original)

    assert Lobby.objects.filter(pk=lobby.pk).exists()
    seats = LobbySeat.objects.filter(lobby=lobby)
    assert [seat.membership.account_id for seat in seats] == [house.caio.pk]
    with pytest.raises(lobbies.LobbyNotFound):
        lobbies.set_ready(house.bia, lobby.pk, True)
    listed = client_for(house.caio).get(f"/api/communities/{house.community.pk}/lobbies/").json()
    assert [item["created_by"] for item in listed] == [str(original)]
    assert [s["member_id"] for s in listed[0]["seats"]] == [
        str(handle(house.community, house.caio))
    ]


@pytest.mark.django_db(transaction=True)
def test_nothing_is_undone_halfway_if_the_lobby_fails(
    make_account: MakeAccount, monkeypatch: pytest.MonkeyPatch
) -> None:
    house = House(make_account)
    lobbies.create_lobby(house.bia, house.community.pk)

    def broken(community_id: uuid.UUID) -> None:
        raise RuntimeError("lobby quebrado")

    monkeypatch.setattr(lobbies, "drop_empty_lobby", broken)

    with pytest.raises(RuntimeError):
        services.remove_member(house.ana, house.community.pk, handle(house.community, house.bia))

    assert members(house.community) == house.everyone
    assert not FormerMember.objects.exists()
    assert LobbySeat.objects.count() == 1


# --- limite de taxa ---


def test_the_changes_share_thirty_a_minute(house: House, client_for: ClientFor) -> None:
    owner = client_for(house.ana)
    nobody = uuid.uuid4()
    community = house.community.pk
    for _ in range(10):
        assert owner.post(leave_url(uuid.uuid4())).status_code == 404
        assert owner.delete(member_url(community, nobody)).status_code == 404
        assert owner.delete(ban_url(community, nobody)).status_code == 204

    refused = [
        owner.post(leave_url(community)),
        owner.delete(member_url(community, handle(house.community, house.bia))),
        owner.put(ban_url(community, handle(house.community, house.bia))),
        owner.delete(ban_url(community, handle(house.community, house.bia))),
    ]

    assert [answer(r) for r in refused] == [(429, {"code": "throttled"})] * 4
    assert members(house.community) == house.everyone
    assert owner.get(bans_url(community)).status_code == 200


# --- disputas ---

REFUSALS = (services.Banned, services.MemberNotFound, services.NotOwner)


def run_together(*calls: Callable[[], object]) -> list[str]:
    return concurrency.run_together(*calls, refusals=REFUSALS)


def redeeming(account: Account, code: str) -> Callable[[], object]:
    return lambda: services.redeem_invite(account, code)


def leaving(account: Account, house: House) -> Callable[[], object]:
    return lambda: services.leave(account, house.community.pk)


def removing(house: House, target: Account) -> Callable[[], object]:
    member_id = handle(house.community, target)
    return lambda: services.remove_member(house.ana, house.community.pk, member_id)


def banning(house: House, target: Account) -> Callable[[], object]:
    member_id = handle(house.community, target)
    return lambda: services.ban(house.ana, house.community.pk, member_id)


@pytest.mark.django_db(transaction=True)
def test_banning_while_redeeming_never_leaves_a_banned_member(
    make_account: MakeAccount,
) -> None:
    for n in range(20):
        house = House(make_account, f"-{n}")
        _, code = invite_to(house.community)
        services.leave(house.bia, house.community.pk)

        outcomes = run_together(redeeming(house.bia, code), banning(house, house.bia))

        assert outcomes in (["ok", "ok"], ["Banned", "ok"])
        assert house.bia.pk not in members(house.community)
        assert banned_at(house.community, house.bia) is not None


@pytest.mark.django_db(transaction=True)
def test_removing_while_the_same_invite_is_used_does_not_deadlock(
    make_account: MakeAccount,
) -> None:
    for n in range(20):
        house = House(make_account, f"-{n}")
        dani = make_account(f"dani-{n}")
        eva = make_account(f"eva-{n}")
        _, code = invite_to(house.community)
        services.redeem_invite(dani, code)

        outcomes = run_together(redeeming(eva, code), removing(house, dani))

        assert outcomes == ["ok", "ok"]
        assert members(house.community) == house.everyone | {eva.pk}


@pytest.mark.django_db(transaction=True)
def test_leaving_while_being_removed_happens_once(make_account: MakeAccount) -> None:
    for n in range(10):
        house = House(make_account, f"-{n}")

        outcomes = run_together(leaving(house.bia, house), removing(house, house.bia))

        assert outcomes == ["MemberNotFound", "ok"]
        assert former(house.community, house.bia) == [(None, False)]


def demote(house: House) -> Callable[[], object]:
    return lambda: Membership.objects.filter(account=house.ana).update(role=Role.MEMBER)


def drop(account: Account) -> Callable[[], object]:
    return lambda: Membership.objects.filter(account=account).delete()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("action", "change", "refusal"),
    [
        ("leave", "gone", "MemberNotFound"),
        ("remove", "gone", "MemberNotFound"),
        ("remove", "demoted", "NotOwner"),
        ("ban", "demoted", "NotOwner"),
        ("unban", "demoted", "NotOwner"),
    ],
)
def test_what_changes_while_waiting_is_read_again(
    make_account: MakeAccount, action: str, change: str, refusal: str
) -> None:
    house = House(make_account)
    community = house.community.pk
    target = handle(house.community, house.bia)
    calls: dict[str, Callable[[], object]] = {
        "leave": lambda: services.leave(house.bia, community),
        "remove": lambda: services.remove_member(house.ana, community, target),
        "ban": lambda: services.ban(house.ana, community, target),
        "unban": lambda: services.unban(house.ana, community, target),
    }
    changes = {"gone": drop(house.bia), "demoted": demote(house)}

    waited, outcomes = behind_the_community_lock(community, calls[action], changes[change])

    assert (waited, outcomes) == (True, [refusal])


@pytest.mark.django_db(transaction=True)
def test_a_ban_that_waited_also_removes_who_came_back_meanwhile(
    make_account: MakeAccount,
) -> None:
    house = House(make_account)
    services.leave(house.bia, house.community.pk)

    waited, outcomes = behind_the_community_lock(
        house.community.pk,
        banning(house, house.bia),
        lambda: add(house.community, house.bia),
    )

    assert (waited, outcomes) == (True, ["ok"])
    assert house.bia.pk not in members(house.community)
    assert banned_at(house.community, house.bia) is not None


@pytest.mark.django_db(transaction=True)
def test_a_ban_made_while_redeeming_waits_is_seen(make_account: MakeAccount) -> None:
    house = House(make_account)
    _, code = invite_to(house.community)
    services.leave(house.bia, house.community.pk)

    waited, outcomes = behind_the_community_lock(
        house.community.pk,
        lambda: services.redeem_invite(house.bia, code),
        lambda: FormerMember.objects.update_or_create(
            community=house.community,
            account=house.bia,
            defaults={
                "member_id": FormerMember.objects.get(
                    community=house.community, account=house.bia
                ).member_id,
                "left_at": timezone.now(),
                "banned_at": timezone.now(),
            },
        ),
    )

    assert (waited, outcomes) == (True, ["Banned"])


# --- o que o banco garante ---


def test_the_database_keeps_one_former_member_per_account(house: House) -> None:
    services.leave(house.bia, house.community.pk)
    assert FormerMember.objects.filter(account=house.bia).count() == 1

    with pytest.raises(IntegrityError), transaction.atomic():
        FormerMember.objects.create(
            community=house.community,
            account=house.bia,
            left_at=timezone.now(),
            member_id=uuid.uuid4(),
        )

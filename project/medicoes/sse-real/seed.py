"""Migra o banco vazio e cria lobbies cheios, com uma sessão por pessoa (rota real).

Uso (dentro do contêiner, pelo run.sh): python seed.py <pessoas> <saida.json>
"""

import json
import sys
import uuid

import django

django.setup()

from django.core.management import call_command  # noqa: E402
from django.test import Client  # noqa: E402

from apps.accounts.models import Account  # noqa: E402
from apps.communities import services as communities  # noqa: E402
from apps.communities.models import Membership, Role  # noqa: E402
from apps.lobbies import services as lobbies  # noqa: E402

LOBBY_SIZE = 10


def main(people: int, out: str) -> None:
    call_command("migrate", verbosity=0)
    seats = []
    for number in range(people // LOBBY_SIZE):
        accounts = [
            Account.objects.create_account("https://bench.invalid", f"{number}-{i}")
            for i in range(LOBBY_SIZE)
        ]
        owner = communities.create_community(accounts[0], f"bench {number}")
        community = owner.community
        members = {accounts[0].pk: owner.member_id}
        for account in accounts[1:]:
            membership = Membership.objects.create(
                community=community, account=account, role=Role.MEMBER, member_id=uuid.uuid4()
            )
            members[account.pk] = membership.member_id
        lobby = lobbies.create_lobby(accounts[0], community.pk)
        for account in accounts[1:]:
            lobbies.join(account, lobby.pk)
        for account in accounts:
            client = Client()
            client.force_login(account)
            seats.append(
                {
                    "session": client.cookies["sessionid"].value,
                    "lobby": str(lobby.pk),
                    "member": str(members[account.pk]),
                }
            )
    with open(out, "w") as file:
        json.dump(seats, file)
    print(f"{len(seats)} pessoas em {people // LOBBY_SIZE} lobbies")


main(int(sys.argv[1]), sys.argv[2])

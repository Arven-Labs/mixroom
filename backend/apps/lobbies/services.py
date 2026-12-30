"""Escrita: cada função abre a própria transação.

Toda escrita trava a comunidade, e só ela: quem muda um pertencimento com a mesma trava não
corre contra o lobby. O pertencimento é lido depois da trava; antes dela só se confere para
recusar quem não é membro sem esperar, e a leitura de depois é a que decide.

As exceções são `drop_empty_lobby`, que roda dentro da transação e da trava de quem tirou o
membro, e `locked_manager`, que outro app chama dentro da própria transação.

O prazo do P-25 é observado sob a mesma trava: ação sobre lobby parado é recusada como
inexistente, e `create_lobby` apaga o parado da comunidade antes de abrir o novo (a varredura
sem cron).
"""

import secrets
import uuid

from django.db import transaction
from django.utils import timezone

from apps.accounts.models import Account
from apps.communities.models import Community, Membership, Role
from apps.communities.rules import continues_since
from apps.communities.selectors import membership_in
from apps.communities.services import lock_community

from . import realtime, rules
from .models import Lobby, LobbySeat

# Num nome do módulo para o teste poder fixar a ordem.
shuffle = secrets.SystemRandom().shuffle


class LobbyError(Exception):
    """Recusa de uma regra. `code` é estável e vai na resposta."""

    code = "lobby_error"


class LobbyAlreadyOpen(LobbyError):
    code = "lobby_already_open"


class LobbyFull(LobbyError):
    code = "lobby_full"


class NotInLobby(LobbyError):
    code = "not_in_lobby"


class NotEnoughPlayers(LobbyError):
    code = "not_enough_players"


class TeamFull(LobbyError):
    code = "team_full"


class LobbyNotFound(Exception):
    """Sem código próprio: responde como qualquer coisa que não existe."""


class SeatNotFound(Exception):
    """A pessoa indicada não tem vaga neste lobby."""


class NotAllowed(Exception):
    pass


def _member(account: Account, community_id: uuid.UUID) -> Membership:
    membership = membership_in(account, community_id)
    if membership is None:
        raise LobbyNotFound
    return membership


def _locked_member(account: Account, community_id: uuid.UUID) -> Membership:
    """Trava a comunidade e só então lê o pertencimento, em consulta própria.

    Quem não é membro cai antes da trava, sem esperar; a leitura de depois decide para quem era
    membro.
    """
    _member(account, community_id)
    try:
        lock_community(community_id)
    except Community.DoesNotExist as error:
        raise LobbyNotFound from error
    return _member(account, community_id)


def _locked(account: Account, lobby_id: uuid.UUID) -> tuple[Lobby, Membership]:
    """O ponto por onde toda ação passa: comunidade travada e o estado de agora.

    A primeira leitura só descobre a comunidade, que um lobby nunca muda. O lobby é relido depois
    da trava: pode ter sido encerrado durante a espera ou ter passado do prazo de parado (P-25),
    que o trata como inexistente sem apagar na recusa (o rollback desfaria a exclusão).
    """
    community_id = Lobby.objects.filter(pk=lobby_id).values_list("community_id", flat=True).first()
    if community_id is None:
        raise LobbyNotFound
    membership = _locked_member(account, community_id)
    lobby = Lobby.objects.filter(pk=lobby_id).first()
    if lobby is None or rules.is_idle(lobby.last_activity_at, timezone.now()):
        raise LobbyNotFound
    return lobby, membership


def _touch(lobby: Lobby) -> None:
    """Marca atividade no lobby para o prazo de P-25; roda na transação e na trava de quem chama."""
    now = timezone.now()
    Lobby.objects.filter(pk=lobby.pk).update(last_activity_at=now)
    lobby.last_activity_at = now


def sweep_expired_lobby(community_id: uuid.UUID) -> None:
    """Apaga o lobby parado da comunidade e avisa o barramento (P-25).

    A varredura acontece na abertura do próximo lobby, dentro da transação e da trava de quem
    chama; o aviso só chega ao barramento depois do commit.
    """
    cutoff = rules.idle_cutoff(timezone.now())
    lobby_ids = list(
        Lobby.objects.filter(community_id=community_id, last_activity_at__lte=cutoff).values_list(
            "pk", flat=True
        )
    )
    if not lobby_ids:
        return
    Lobby.objects.filter(pk__in=lobby_ids).delete()
    for lobby_id in lobby_ids:
        realtime.notify_lobby(lobby_id)


def drop_empty_lobby(community_id: uuid.UUID) -> None:
    """Depois de uma saída: apaga o lobby que ficou sem ninguém e avisa o que sobrou.

    A trava já é de quem chama.
    """
    lobby_ids = list(Lobby.objects.filter(community_id=community_id).values_list("pk", flat=True))
    if not lobby_ids:
        return
    Lobby.objects.filter(pk__in=lobby_ids, seats__isnull=True).delete()
    for lobby_id in lobby_ids:
        realtime.notify_lobby(lobby_id)


def membership_ended(community_id: uuid.UUID, account_id: uuid.UUID) -> None:
    """Ordem única da saída para o tempo real: fecha o stream da pessoa e depois avisa o lobby."""
    realtime.notify_removed(community_id, account_id)
    drop_empty_lobby(community_id)


def create_lobby(account: Account, community_id: uuid.UUID) -> Lobby:
    """Quem abre já ocupa a primeira vaga; um lobby parado da comunidade sai antes (P-25)."""
    with transaction.atomic():
        membership = _locked_member(account, community_id)
        sweep_expired_lobby(community_id)
        if Lobby.objects.filter(community_id=community_id).exists():
            raise LobbyAlreadyOpen
        lobby = Lobby.objects.create(
            community_id=community_id,
            created_by=account,
            created_by_member_id=membership.member_id,
            last_activity_at=timezone.now(),
        )
        LobbySeat.objects.create(lobby=lobby, membership=membership)
    return lobby


def join(account: Account, lobby_id: uuid.UUID) -> Lobby:
    """Quem já tem vaga continua como está."""
    with transaction.atomic():
        lobby, membership = _locked(account, lobby_id)
        seats = LobbySeat.objects.filter(lobby=lobby)
        if not seats.filter(membership=membership).exists():
            if not rules.has_free_seat(seats.count()):
                raise LobbyFull
            LobbySeat.objects.create(lobby=lobby, membership=membership)
            _touch(lobby)
            realtime.notify_lobby(lobby.pk)
    return lobby


def leave(account: Account, lobby_id: uuid.UUID) -> None:
    """Quem não tem vaga sai sem erro. O último a sair apaga o lobby."""
    with transaction.atomic():
        lobby, membership = _locked(account, lobby_id)
        lobby_id = lobby.pk
        seats = LobbySeat.objects.filter(lobby=lobby)
        deleted, _ = seats.filter(membership=membership).delete()
        if deleted:
            if not seats.exists():
                lobby.delete()
            else:
                _touch(lobby)
            realtime.notify_lobby(lobby_id)


def set_ready(account: Account, lobby_id: uuid.UUID, ready: bool) -> Lobby:
    with transaction.atomic():
        lobby, membership = _locked(account, lobby_id)
        seat = LobbySeat.objects.filter(lobby=lobby, membership=membership).first()
        if seat is None:
            raise NotInLobby
        if seat.ready == ready:
            return lobby
        seat.ready = ready
        seat.save(update_fields=["ready"])
        _touch(lobby)
        realtime.notify_lobby(lobby.pk)
    return lobby


def locked_manager(account: Account, lobby_id: uuid.UUID) -> tuple[Lobby, Membership]:
    """Manda no lobby quem o abriu (pertencimento contínuo desde a abertura) ou o dono.

    Saiu e voltou à comunidade ganha um pertencimento novo: não recupera o comando (P-32).
    """
    lobby, membership = _locked(account, lobby_id)
    if membership.role != Role.OWNER and (
        lobby.created_by_id != account.pk
        or not continues_since(membership.joined_at, lobby.created_at)
    ):
        raise NotAllowed
    return lobby, membership


def shuffle_teams(account: Account, lobby_id: uuid.UUID) -> Lobby:
    """Refaz os dois times com todos os sentados."""
    with transaction.atomic():
        lobby, _ = locked_manager(account, lobby_id)
        # A ordem não é regra: só deixa o resultado previsível quando o teste troca o `shuffle`.
        seats = list(LobbySeat.objects.filter(lobby=lobby).order_by("joined_at", "pk"))
        if len(seats) < rules.MIN_TO_SHUFFLE:
            raise NotEnoughPlayers
        shuffle(seats)
        for seat, team in zip(seats, rules.team_numbers(len(seats)), strict=True):
            seat.team = team
        LobbySeat.objects.bulk_update(seats, ["team"])
        _touch(lobby)
        realtime.notify_lobby(lobby.pk)
    return lobby


def set_team(
    account: Account, lobby_id: uuid.UUID, member_id: uuid.UUID, team: int | None
) -> Lobby:
    """Põe, move ou tira (`None`) quem está sentado."""
    with transaction.atomic():
        lobby, _ = locked_manager(account, lobby_id)
        seats = LobbySeat.objects.filter(lobby=lobby)
        seat = seats.filter(membership__member_id=member_id).first()
        if seat is None:
            raise SeatNotFound
        if seat.team == team and lobby.last_activity_at is None:
            return lobby
        # Quem já está no time não ocupa outro lugar nele.
        if team is not None and not rules.has_free_place(seats.filter(team=team).count()):
            raise TeamFull
        seat.team = team
        seat.save(update_fields=["team"])
        _touch(lobby)
        realtime.notify_lobby(lobby.pk)
    return lobby


def swap_seats(account: Account, lobby_id: uuid.UUID, first: uuid.UUID, second: uuid.UUID) -> Lobby:
    """Troca o time de duas pessoas sentadas; mesmo time (ou a mesma pessoa) não muda nada."""
    with transaction.atomic():
        lobby, _ = locked_manager(account, lobby_id)
        seats = {
            seat.membership.member_id: seat
            for seat in LobbySeat.objects.filter(
                lobby=lobby, membership__member_id__in=(first, second)
            ).select_related("membership")
        }
        one, other = seats.get(first), seats.get(second)
        if one is None or other is None:
            raise SeatNotFound
        if one.team == other.team:
            return lobby
        one.team, other.team = other.team, one.team
        LobbySeat.objects.bulk_update({one, other}, ["team"])
        _touch(lobby)
        realtime.notify_lobby(lobby.pk)
    return lobby


def close(account: Account, lobby_id: uuid.UUID) -> None:
    with transaction.atomic():
        lobby, _ = locked_manager(account, lobby_id)
        lobby_id = lobby.pk
        lobby.delete()
        realtime.notify_lobby(lobby_id)

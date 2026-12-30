"""Escrita: cada função abre a própria transação.

Como no lobby, toda escrita trava a comunidade, e só ela, antes de ler papel, lobby e partida;
antes da trava só se confere para recusar quem não é membro sem esperar, e a leitura de depois
é a que decide.

O prazo do P-25 é observado sob a mesma trava: ação sobre partida aberta abandonada é recusada
como inexistente, e `start_match` apaga a abandonada da comunidade antes de criar a nova (a
varredura sem cron).
"""

import uuid

from django.db import transaction
from django.utils import timezone

from apps.accounts.models import Account
from apps.communities import services as communities
from apps.communities.models import Membership, Role
from apps.communities.rules import continues_since
from apps.lobbies import selectors as lobby_selectors
from apps.lobbies import services as lobbies

from . import rules
from .models import Match, MatchPlayer


class MatchError(Exception):
    """Recusa de uma regra. `code` é estável e vai na resposta."""

    code = "match_error"


class TeamsNotReady(MatchError):
    code = "teams_not_ready"


class MatchInProgress(MatchError):
    code = "match_in_progress"


class MatchFinished(MatchError):
    code = "match_finished"


class MatchNotFinished(MatchError):
    code = "match_not_finished"


class MatchNotFound(Exception):
    """Sem código próprio: responde como qualquer coisa que não existe."""


class NotAllowed(Exception):
    pass


def _locked(account: Account, match_id: uuid.UUID) -> tuple[Match, Membership]:
    """A partida e o papel de agora, para quem a iniciou (pertencimento contínuo) ou a dona.

    A primeira leitura só descobre a comunidade, que uma partida nunca muda.
    """
    community_id = Match.objects.filter(pk=match_id).values_list("community_id", flat=True).first()
    if community_id is None:
        raise MatchNotFound
    try:
        membership = communities.locked_member(account, community_id)
    except communities.MemberNotFound as error:
        raise MatchNotFound from error
    match = Match.objects.filter(pk=match_id).first()
    if match is None or (
        match.ended_at is None and match.started_at < rules.open_cutoff(timezone.now())
    ):
        raise MatchNotFound
    if membership.role != Role.OWNER and (
        match.started_by_id != account.pk
        or not continues_since(membership.joined_at, match.started_at)
    ):
        raise NotAllowed
    return match, membership


def sweep_expired_match(community_id: uuid.UUID) -> None:
    """Apaga a partida aberta abandonada da comunidade (P-25).

    Roda na abertura da próxima partida, dentro da transação e da trava de quem chama.
    """
    Match.objects.filter(
        community_id=community_id,
        ended_at__isnull=True,
        started_at__lte=rules.open_cutoff(timezone.now()),
    ).delete()


def start_match(account: Account, lobby_id: uuid.UUID) -> Match:
    """Copia quem está nos times. O lobby continua como está.

    As recusas de quem não manda no lobby saem como as do lobby. Uma partida aberta abandonada
    sai antes da checagem que recusa outra em andamento (P-25).
    """
    with transaction.atomic():
        lobby, membership = lobbies.locked_manager(account, lobby_id)
        sweep_expired_match(lobby.community_id)
        if Match.objects.filter(community_id=lobby.community_id, ended_at__isnull=True).exists():
            raise MatchInProgress
        lineup = [
            (seat.membership.account_id, seat.membership.member_id, seat.team)
            for seat in lobby_selectors.seats_of(lobby)
            if seat.team is not None
        ]
        if {team for _, _, team in lineup} != set(rules.TEAMS):
            raise TeamsNotReady
        match = Match.objects.create(
            community_id=lobby.community_id,
            started_by=account,
            started_by_member_id=membership.member_id,
        )
        MatchPlayer.objects.bulk_create(
            MatchPlayer(match=match, account_id=account_id, member_id=member_id, team=team)
            for account_id, member_id, team in lineup
        )
    return match


def set_result(
    account: Account, match_id: uuid.UUID, score1: int, score2: int, map_name: str
) -> Match:
    """O primeiro registro encerra a partida; depois dele, só o dono corrige."""
    with transaction.atomic():
        match, membership = _locked(account, match_id)
        if match.ended_at is None:
            match.ended_at = timezone.now()
        elif membership.role != Role.OWNER:
            raise NotAllowed
        match.score1, match.score2, match.map_name = score1, score2, map_name
        match.save(update_fields=["ended_at", "score1", "score2", "map_name"])
        _prune_history(match.community_id, keep_pk=match.pk)
    return match


def _prune_history(community_id: uuid.UUID, *, keep_pk: uuid.UUID) -> None:
    """Mantém as `HISTORY_MAX` partidas encerradas mais recentes da comunidade (P-43).

    Roda na transação e na trava da comunidade de `set_result`; a partida aberta não conta
    nem sai, e o corte usa a mesma ordem do histórico (`started_at`, `id`). A partida desta
    escrita (`keep_pk`) não é podada (P-48): se ela estava no excedente, o teto fica em
    `HISTORY_MAX + 1` até um resultado que não a mantenha protegida (partida nova ou
    correção de partida dentro do topo), que a poda.
    """
    excess = list(
        Match.objects.filter(community_id=community_id, ended_at__isnull=False)
        .order_by("-started_at", "-id")
        .values_list("pk", flat=True)[rules.HISTORY_MAX :]
    )
    if keep_pk in excess:
        excess.remove(keep_pk)
    if excess:
        Match.objects.filter(pk__in=excess).delete()


def cancel_match(account: Account, match_id: uuid.UUID) -> None:
    """Apaga a partida em andamento. Com resultado, ela fica."""
    with transaction.atomic():
        match, _ = _locked(account, match_id)
        if match.ended_at is not None:
            raise MatchFinished
        match.delete()


def delete_match(account: Account, match_id: uuid.UUID) -> None:
    """Só o dono apaga uma partida encerrada, e não há como desfazer.

    Separado de `cancel_match` para um cancelar atrasado não apagar um resultado recém-registrado.
    """
    with transaction.atomic():
        match, membership = _locked(account, match_id)
        if membership.role != Role.OWNER:
            raise NotAllowed
        if match.ended_at is None:
            raise MatchNotFinished
        match.delete()


def clear_history(account: Account, community_id: uuid.UUID) -> int:
    """A dona apaga as partidas encerradas da comunidade; a aberta fica (P-44).

    Devolve a contagem de partidas (não as linhas de `MatchPlayer` que a cascata leva junto).
    """
    with transaction.atomic():
        try:
            membership = communities.locked_member(account, community_id)
        except communities.MemberNotFound as error:
            raise MatchNotFound from error
        if membership.role != Role.OWNER:
            raise NotAllowed
        finished = Match.objects.filter(community_id=community_id, ended_at__isnull=False)
        deleted = finished.count()
        finished.delete()
        return deleted

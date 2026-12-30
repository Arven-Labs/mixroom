"""Os limites exatos que os testes por HTTP não alcançam: o relógio anda entre um passo e outro."""

from datetime import UTC, datetime, timedelta

from apps.communities import rules
from apps.lobbies import rules as lobby_rules
from apps.matches import rules as match_rules

NOW = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)


def test_an_invite_is_expired_from_the_exact_instant_on() -> None:
    second = timedelta(seconds=1)

    answers = [
        rules.is_expired(expires_at, NOW) for expires_at in (NOW + second, NOW, NOW - second)
    ]

    assert answers == [False, True, True]


def test_membership_continues_from_the_exact_instant_on() -> None:
    second = timedelta(seconds=1)

    answers = [rules.continues_since(joined, NOW) for joined in (NOW - second, NOW, NOW + second)]

    assert answers == [True, True, False]


def test_a_lobby_is_idle_from_the_exact_limit_on() -> None:
    second = timedelta(seconds=1)
    limit = timedelta(seconds=lobby_rules.LOBBY_IDLE_SECONDS)

    answers = [
        lobby_rules.is_idle(last_activity, NOW)
        for last_activity in (NOW - limit + second, NOW - limit, NOW - limit - second)
    ]

    assert answers == [False, True, True]


def test_an_open_match_is_abandoned_from_the_exact_limit_on() -> None:
    second = timedelta(seconds=1)
    limit = timedelta(seconds=match_rules.MATCH_OPEN_SECONDS)

    answers = [
        match_rules.is_abandoned(started, None, NOW)
        for started in (NOW - limit + second, NOW - limit, NOW - limit - second)
    ]

    assert answers == [False, True, True]


def test_a_finished_match_is_never_abandoned() -> None:
    long_ago = NOW - timedelta(days=30)
    ended = NOW - timedelta(days=1)

    assert match_rules.is_abandoned(long_ago, ended, NOW) is False

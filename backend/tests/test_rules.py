"""Os limites exatos que os testes por HTTP não alcançam: o relógio anda entre um passo e outro."""

from datetime import UTC, datetime, timedelta

from apps.communities import rules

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

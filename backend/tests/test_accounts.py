import pytest
from asgiref.sync import async_to_sync
from django.contrib.auth import aauthenticate, authenticate
from django.db import IntegrityError, transaction

from apps.accounts.models import Account

pytestmark = pytest.mark.django_db

ISS = "https://id.exemplo.test"
SUB = "0199a1b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b"


def test_no_password_authenticates_even_if_the_account_has_a_usable_one() -> None:
    account = Account.objects.create_account(iss=ISS, sub=SUB)
    account.set_password("senha-correta-e-longa")
    account.save()
    assert account.has_usable_password()

    assert authenticate(username=str(account.id), password="senha-correta-e-longa") is None


@pytest.mark.django_db(transaction=True)
def test_the_async_path_does_not_authenticate_by_password_either() -> None:
    account = Account.objects.create_account(iss=ISS, sub=SUB)
    account.set_password("senha-correta-e-longa")
    account.save()
    assert account.has_usable_password()

    result = async_to_sync(aauthenticate)(
        username=str(account.id), password="senha-correta-e-longa"
    )

    assert result is None


def test_new_account_has_unusable_password() -> None:
    account = Account.objects.create_account(iss=ISS, sub=SUB)

    account.refresh_from_db()
    assert not account.has_usable_password()


def test_same_sub_from_another_issuer_is_another_account() -> None:
    first = Account.objects.create_account(iss=ISS, sub=SUB)
    second = Account.objects.create_account(iss="https://outro.exemplo.test", sub=SUB)

    assert first.pk != second.pk


def test_same_issuer_with_another_sub_is_another_account() -> None:
    first = Account.objects.create_account(iss=ISS, sub=SUB)
    second = Account.objects.create_account(iss=ISS, sub="outra-pessoa")

    assert first.pk != second.pk


def test_same_issuer_and_sub_cannot_be_registered_twice() -> None:
    Account.objects.create_account(iss=ISS, sub=SUB)

    with pytest.raises(IntegrityError), transaction.atomic():
        Account.objects.create_account(iss=ISS, sub=SUB)


@pytest.mark.parametrize(("iss", "sub"), [("", SUB), (ISS, "")])
def test_empty_issuer_or_sub_is_rejected_by_the_database(iss: str, sub: str) -> None:
    with pytest.raises(IntegrityError), transaction.atomic():
        Account.objects.create_account(iss=iss, sub=sub)


def test_text_of_an_account_is_the_local_id_never_the_sub() -> None:
    account = Account.objects.create_account(iss=ISS, sub=SUB)

    assert str(account) == str(account.pk)
    assert SUB not in repr(account)

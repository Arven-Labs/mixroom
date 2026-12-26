"""Cria dados de exemplo e uma sessão, para ver as telas sem login.

Uso, de dentro de `backend/`: `python -m devtools.sessao_falsa`. É uma exceção provisória ao item 5
do ADR 0001: este script é apagado quando o login chegar (P-01). A trava é contra engano, não
contra quem edita o arquivo: só roda com a chave pública de dev, num banco local e sem conta de
outro emissor. Um banco de verdade ainda sem nenhuma conta, exposto em `localhost`, passa.
"""

import os
import sys

ISS = "https://dev.invalid"
NOME_DA_COMUNIDADE = "Comunidade de exemplo"
BANCOS_LOCAIS = ("localhost", "127.0.0.1", "::1")
VALIDADE_EM_SEGUNDOS = 24 * 60 * 60


class Recusada(Exception):
    pass


def _conferir_ambiente() -> None:
    from django.conf import settings

    from apps.accounts.models import Account
    from config.settings import dev

    if settings.SECRET_KEY != dev.SECRET_KEY:
        raise Recusada("a SECRET_KEY não é a de config.settings.dev")
    if settings.DATABASES["default"]["HOST"] not in BANCOS_LOCAIS:
        raise Recusada("o DB_HOST não é local")
    if Account.objects.exclude(iss=ISS).exists():
        raise Recusada("o banco tem contas de outro emissor; use um banco descartável")


def criar_sessao() -> str:
    """Devolve a chave da sessão (o valor do cookie) da dona da comunidade de exemplo."""
    from contextlib import nullcontext

    from django.db import transaction
    from django.test import Client

    from apps.accounts.models import Account
    from apps.communities import selectors as community_selectors
    from apps.communities import services as community_services
    from apps.communities.models import Membership, Role
    from apps.lobbies import selectors as lobby_selectors
    from apps.lobbies import services as lobby_services

    _conferir_ambiente()

    def conta(sub: str) -> Account:
        existente = Account.objects.filter(iss=ISS, sub=sub).first()
        return existente or Account.objects.create_account(iss=ISS, sub=sub)

    with nullcontext(transaction):
        dona, visita = conta("dona"), conta("visita")

        membership = Membership.objects.filter(
            account=dona, role=Role.OWNER, community__name=NOME_DA_COMUNIDADE
        ).first() or community_services.create_community(dona, NOME_DA_COMUNIDADE)
        community_id = membership.community_id

        if community_selectors.membership_in(visita, community_id) is None:
            _, codigo = community_services.create_invite(membership, max_uses=1, expires_in_days=1)
            try:
                community_services.redeem_invite(visita, codigo)
            except community_services.Banned:
                raise Recusada(
                    "a segunda conta de exemplo (visita) foi banida da comunidade; "
                    "use um banco descartável novo"
                ) from None

        lobby = lobby_selectors.lobbies_of(community_id).first() or lobby_services.create_lobby(
            dona, community_id
        )
        lobby_services.join(dona, lobby.pk)
        lobby_services.join(visita, lobby.pk)
        lobby_services.set_ready(visita, lobby.pk, True)

        cliente = Client()
        cliente.force_login(dona)
        sessao = cliente.session
        sessao.set_expiry(VALIDADE_EM_SEGUNDOS)
        sessao.save()

    chave = sessao.session_key
    assert chave is not None  # noqa: S101  # `save()` acabou de gravá-la
    return chave


def main() -> None:
    from django.conf import settings

    try:
        chave = criar_sessao()
    except Recusada as motivo:
        sys.exit(f"Recusado: {motivo}.")
    print(f"Cookie {settings.SESSION_COOKIE_NAME}={chave}")
    print("Vale 24 h. No navegador, abra http://localhost:5173 e crie o cookie acima.")


if __name__ == "__main__":
    import django

    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.dev")
    django.setup()
    main()

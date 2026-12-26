import os
import re
import subprocess
import sys
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path

import pytest
from django.contrib.sessions.models import Session
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import Account
from apps.communities import services as community_services
from apps.communities.models import Community, Invite, Membership
from apps.lobbies import services as lobby_services
from apps.lobbies.models import Lobby, LobbySeat
from config.settings import dev
from devtools import sessao_falsa

BACKEND = Path(__file__).resolve().parent.parent

pytestmark = pytest.mark.django_db


@pytest.fixture
def ambiente_dev(settings, monkeypatch: pytest.MonkeyPatch) -> None:  # type: ignore[no-untyped-def]
    settings.SECRET_KEY = dev.SECRET_KEY
    monkeypatch.setitem(settings.DATABASES["default"], "HOST", "localhost")


def com_cookie(chave: str) -> APIClient:
    client = APIClient()
    client.cookies["sessionid"] = chave
    return client


def contagens() -> tuple[int, int, int, int]:
    return (
        Account.objects.count(),
        Community.objects.count(),
        Lobby.objects.count(),
        Session.objects.count(),
    )


def test_o_cookie_abre_a_lista_com_a_comunidade_de_exemplo(ambiente_dev: None) -> None:
    resposta = com_cookie(sessao_falsa.criar_sessao()).get("/api/communities/")

    assert resposta.status_code == 200
    assert [c["name"] for c in resposta.json()["communities"]] == ["Comunidade de exemplo"]
    assert [c["role"] for c in resposta.json()["communities"]] == ["owner"]


def test_a_comunidade_tem_2_membros_e_um_lobby_aberto_com_2_assentos(ambiente_dev: None) -> None:
    client = com_cookie(sessao_falsa.criar_sessao())
    lista = client.get("/api/communities/")
    assert lista.status_code == 200
    community_id = lista.json()["communities"][0]["id"]

    detalhe = client.get(f"/api/communities/{community_id}/").json()
    lobbies = client.get(f"/api/communities/{community_id}/lobbies/").json()

    assert [m["role"] for m in detalhe["members"]] == ["owner", "member"]
    assert len(lobbies) == 1
    assert [assento["ready"] for assento in lobbies[0]["seats"]] == [False, True]


def test_rodar_duas_vezes_reusa_os_dados_e_o_cookie_novo_funciona(ambiente_dev: None) -> None:
    primeira = sessao_falsa.criar_sessao()
    segunda = sessao_falsa.criar_sessao()

    assert primeira and segunda and primeira != segunda
    assert com_cookie(segunda).get("/api/communities/").status_code == 200
    assert Account.objects.count() == 2
    assert Community.objects.count() == 1
    assert Membership.objects.count() == 2
    assert Invite.objects.count() == 1
    assert Lobby.objects.count() == 1
    assert LobbySeat.objects.count() == 2


def test_a_sessao_vence_em_24_horas(ambiente_dev: None) -> None:
    antes = timezone.now()

    chave = sessao_falsa.criar_sessao()

    assert chave
    vence = Session.objects.get(session_key=chave).expire_date
    assert antes + timedelta(hours=24) <= vence <= timezone.now() + timedelta(hours=24)


def test_recusa_com_outra_secret_key_sem_gravar_nada(settings) -> None:  # type: ignore[no-untyped-def]
    settings.SECRET_KEY = "outra-chave-que-nao-e-a-de-dev-0123456789-abcdefghij"

    with pytest.raises(sessao_falsa.Recusada, match="SECRET_KEY"):
        sessao_falsa.criar_sessao()

    assert contagens() == (0, 0, 0, 0)


@pytest.mark.parametrize("host", ["db.exemplo", "10.0.0.5", ""])
def test_recusa_banco_que_nao_e_local_sem_gravar_nada(
    ambiente_dev: None, monkeypatch: pytest.MonkeyPatch, host: str
) -> None:
    from django.conf import settings

    monkeypatch.setitem(settings.DATABASES["default"], "HOST", host)

    with pytest.raises(sessao_falsa.Recusada, match="DB_HOST"):
        sessao_falsa.criar_sessao()

    assert contagens() == (0, 0, 0, 0)


@pytest.mark.parametrize("host", ["localhost", "127.0.0.1", "::1"])
def test_aceita_cada_nome_de_banco_local(
    ambiente_dev: None, monkeypatch: pytest.MonkeyPatch, host: str
) -> None:
    from django.conf import settings

    monkeypatch.setitem(settings.DATABASES["default"], "HOST", host)

    assert sessao_falsa.criar_sessao()


def test_recusa_banco_com_conta_de_outro_emissor_sem_gravar_nada(
    ambiente_dev: None, make_account: Callable[[str], Account]
) -> None:
    make_account("pessoa-de-verdade")

    with pytest.raises(sessao_falsa.Recusada, match="descartável"):
        sessao_falsa.criar_sessao()

    assert contagens() == (1, 0, 0, 0)


def test_o_cookie_nao_vale_em_servidor_com_outra_chave(ambiente_dev: None, settings) -> None:  # type: ignore[no-untyped-def]
    client = com_cookie(sessao_falsa.criar_sessao())
    assert client.get("/api/communities/").status_code == 200

    settings.SECRET_KEY = "outra-chave-que-nao-e-a-de-dev-0123456789-abcdefghij"
    resposta = client.get("/api/communities/")

    assert resposta.status_code == 403
    assert resposta.json() == {"code": "not_authenticated"}


def conta_do_script(sub: str) -> Account:
    return Account.objects.get(iss="https://dev.invalid", sub=sub)


def test_a_dona_que_saiu_do_lobby_volta_na_proxima_execucao(ambiente_dev: None) -> None:
    sessao_falsa.criar_sessao()
    dona = conta_do_script("dona")
    lobby_services.leave(dona, Lobby.objects.get().pk)
    assert LobbySeat.objects.count() == 1

    sessao_falsa.criar_sessao()

    assert LobbySeat.objects.filter(membership__account=dona).count() == 1
    assert LobbySeat.objects.count() == 2


def test_visita_banida_vira_recusa_que_diz_a_saida_sem_gravar_nada(ambiente_dev: None) -> None:
    sessao_falsa.criar_sessao()
    visita = Membership.objects.get(account=conta_do_script("visita"))
    community_services.ban(conta_do_script("dona"), visita.community_id, visita.member_id)
    convites, sessoes = Invite.objects.count(), Session.objects.count()

    with pytest.raises(sessao_falsa.Recusada, match="banco descartável novo"):
        sessao_falsa.criar_sessao()

    assert (Invite.objects.count(), Session.objects.count()) == (convites, sessoes)


def test_main_imprime_o_cookie_que_abre_a_lista(
    ambiente_dev: None, capsys: pytest.CaptureFixture[str]
) -> None:
    sessao_falsa.main()

    saida = capsys.readouterr().out
    achado = re.search(r"^Cookie sessionid=(\S+)$", saida, re.MULTILINE)
    assert achado, saida
    assert com_cookie(achado[1]).get("/api/communities/").status_code == 200
    assert "http://localhost:5173" in saida


def test_o_produto_nao_importa_as_ferramentas_de_desenvolvimento() -> None:
    pastas = [*(BACKEND / "apps").rglob("*.py"), *(BACKEND / "config").rglob("*.py")]
    fontes = [BACKEND / "manage.py", *pastas]
    assert len(fontes) > 20

    assert [f.name for f in fontes if "devtools" in f.read_text(encoding="utf-8")] == []


def test_rodar_como_modulo_fora_do_dev_sai_com_erro_e_explica() -> None:
    env = {**os.environ, "DJANGO_SETTINGS_MODULE": "config.settings.test"}

    resultado = subprocess.run(  # noqa: S603
        [sys.executable, "-m", "devtools.sessao_falsa"],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )

    assert resultado.returncode == 1, resultado.stdout + resultado.stderr
    assert resultado.stderr.startswith("Recusado: a SECRET_KEY")
    assert "sessionid" not in resultado.stdout

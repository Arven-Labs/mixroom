# MixRoom (nome provisório)

Plataforma simples para comunidades que querem organizar partidas, eventos e atividades em grupo. O primeiro módulo é o de **CS2**: uma pessoa cria uma comunidade, convida os amigos, organiza uma partida 5v5 e acompanha o histórico.

**Estado:** backend com conta local e API de comunidades, convites, membros, lobby e partidas, e telas de leitura, sem login; nada para usar ainda. Testes rodam no CI (`backend/`, Django e PostgreSQL). Ver [`project/OVERVIEW.md`](project/OVERVIEW.md) e [`project/PLANEJAMENTO.md`](project/PLANEJAMENTO.md).

## Login só pelo arven
Este projeto **não vai guardar senha de login nem ter fluxo de login próprio**: será cliente OIDC, e o login de pessoas vai viver no [arven](https://github.com/Arven-Labs/arven) ([ADR 0012 do arven](https://github.com/Arven-Labs/arven/blob/main/project/adr/0012-login-de-pessoas-nos-produtos-vive-no-arven.md), proposto; **nada implementado**: o arven ainda não tem login). Quem hospedar por conta própria aponta o emissor para o próprio IdP. O MixRoom guardará só a chave externa do usuário (`account_id`, ou `iss` e `sub` em self-host; ADR 0001) e os dados que são dele (comunidades, partidas, perfil de jogador). Ver [ADR 0001](project/adr/0001-login-so-pelo-arven.md).

## Ver as telas em desenvolvimento

Sem login, um script cria dados de exemplo e uma sessão falsa (exceção provisória do ADR 0001). **Só para a sua máquina, com um banco descartável.** Precisa de Docker e Node 24 (ou `^20.19.0`/`>=22.12.0`); portas 8000 e 5173 livres. Da raiz do repo, suba o banco e a API:

```bash
docker run -d --name mixroom-dev-db -e POSTGRES_USER=mixroom -e POSTGRES_PASSWORD=app -e POSTGRES_DB=mixroom \
  -p 127.0.0.1:8000:8000 postgres:17.12-alpine

docker run -d --name mixroom-dev-api --network container:mixroom-dev-db \
  -v "$PWD/backend":/app:ro -v "$PWD/project/medicoes/sse-real":/bench:ro -w /app \
  -e DB_PASSWORD=app -e DJANGO_SETTINGS_MODULE=config.settings.dev -e PYTHONDONTWRITEBYTECODE=1 \
  python:3.13-slim sh -c "pip install -q --require-hashes -r requirements.txt -r /bench/requirements-bench.txt \
    && python manage.py migrate -v0 && exec uvicorn config.asgi:application --host 0.0.0.0 --port 8000"
```

Acompanhe a subida até aparecer "Uvicorn running" e saia com Ctrl+C (se a API parar com erro de conexão ao banco, rode `docker start mixroom-dev-api`):

```bash
docker logs -f mixroom-dev-api
```

Crie a sessão e suba o frontend:

```bash
docker exec mixroom-dev-api python -m devtools.sessao_falsa
cd frontend && npm ci && npm run dev
```

Abra `http://localhost:5173` (não `127.0.0.1`), e em DevTools → Application → Cookies crie o cookie `sessionid` com o valor impresso. Ele vale 24 h; rodar o script de novo dá outro. O cookie não separa portas: ele substitui o `sessionid` de outro projeto Django aberto em `localhost`. Não use `vite --host`.

Depois de reiniciar a máquina, os contêineres já existem: `docker start mixroom-dev-db` e depois `docker start mixroom-dev-api`. Para apagar tudo: `docker rm -f -v mixroom-dev-api mixroom-dev-db`.

## Licença
AGPL-3.0 (ver `LICENSE`).

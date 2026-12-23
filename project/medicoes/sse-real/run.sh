#!/usr/bin/env bash
# Medição do P-42: consumo da rota SSE real do produto (500 telas, mutações frequentes).
# Precisa de Docker. Uso, de qualquer pasta:
#   project/medicoes/sse-real/run.sh <pasta de saída> [N=500] ["idle steady frequent"]
# 2 réplicas do produto (config.asgi), 1 worker/uvicorn sem uvloop, pool DB_POOL_MAX=20,
# tetos padrão 250/5/50 e prazo 600 s. Cria e remove só a rede e os contêineres mixroom-sse-real-*.
# O CI não roda este script.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
BACKEND=$(cd "$HERE/../../../backend" && pwd)
OUT=$(mkdir -p "$1" && cd "$1" && pwd)
N=${2:-500}
SCENARIOS=${3:-"idle steady frequent"}
POOL=${DB_POOL_MAX:-20}
PY=python:3.13-slim
PG=postgres:17.12-alpine
NET=mixroom-sse-real-net
PASS=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')

case "$N" in
    ''|*[!0-9]*) echo "N precisa ser inteiro: $N" >&2; exit 1 ;;
esac
[ $((N % 10)) -eq 0 ] || { echo "N precisa ser múltiplo de 10: $N" >&2; exit 1; }

if docker ps -a --format '{{.Names}}' | grep -q '^mixroom-sse-real-' ||
    docker network ls --format '{{.Name}}' | grep -qx "$NET"; then
    echo "já existe algo mixroom-sse-real-*: remova antes de rodar" >&2
    exit 1
fi

SAMPLERS=()
stop_samplers() {
    for pid in "${SAMPLERS[@]:-}"; do
        kill "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
    done
    SAMPLERS=()
}
cleanup() {
    stop_samplers
    docker rm -f mixroom-sse-real-db mixroom-sse-real-a mixroom-sse-real-b mixroom-sse-real-load \
        >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM

ENV=(-e DJANGO_SETTINGS_MODULE=medicao_settings -e MEDICAO_SECRET_KEY="$KEY"
    -e MEDICAO_HOSTS=mixroom-sse-real-a,mixroom-sse-real-b,testserver
    -e DB_HOST=mixroom-sse-real-db -e DB_PASSWORD="$PASS" -e DB_POOL_MAX="$POOL"
    -e PYTHONPATH=/app:/bench -e PYTHONDONTWRITEBYTECODE=1)
MOUNTS=(-v "$BACKEND":/app:ro -v "$HERE":/bench:ro -v "$OUT":/out -v "$OUT/venv":/venv)
RUN=(--network "$NET" --ulimit nofile=65536:65536 -w /app "${ENV[@]}" "${MOUNTS[@]}")

mkdir -p "$OUT/venv"
docker run --rm "${MOUNTS[@]}" "$PY" sh -c '
    want=$(sha256sum /app/requirements.txt /bench/requirements-bench.txt | sha256sum | cut -d" " -f1)
    if [ -x /venv/bin/uvicorn ] && [ "$(cat /venv/.locks.sha 2>/dev/null)" = "$want" ]; then exit 0; fi
    if [ -x /venv/bin/uvicorn ]; then
        echo "venv em /out/venv é de locks diferentes; use outra pasta de saída" >&2
        exit 1
    fi
    python -m venv /venv
    /venv/bin/pip install -q --require-hashes -r /app/requirements.txt -r /bench/requirements-bench.txt
    echo "$want" > /venv/.locks.sha'
docker pull -q "$PG" >/dev/null
docker network create "$NET" >/dev/null

{
    echo "data: $(date -u +%F)"
    echo "commit: $(git -C "$HERE" rev-parse --short HEAD)"
    echo "núcleos: $(nproc)"
    echo "RAM: $(free -h | awk '/^Mem/{print $2}')"
    echo "kernel: $(uname -r)"
    echo "imagens: $PY $(docker image inspect --format '{{.Id}}' "$PY")"
    echo "imagens: $PG $(docker image inspect --format '{{.Id}}' "$PG")"
    echo "produto: config.asgi, 2 réplicas, 1 worker, sem uvloop; pool por réplica: $POOL (DB_POOL_MAX); tetos padrão 250/5/50; prazo 600 s"
    echo "cenários: $SCENARIOS; N=$N"
    echo "sessões: Django force_login (sem OIDC; P-01)"
} | tee "$OUT/ambiente.txt"
docker run --rm "${MOUNTS[@]}" "$PY" /venv/bin/pip freeze >"$OUT/pip-freeze.txt"
if grep -qi '^uvloop' "$OUT/pip-freeze.txt"; then
    echo "uvloop: PRESENTE no venv (a medição teria uvloop)" | tee -a "$OUT/ambiente.txt"
else
    echo "uvloop: ausente no venv" | tee -a "$OUT/ambiente.txt"
fi

wait_for() {
    for _ in $(seq 60); do
        "$@" >/dev/null 2>&1 && return 0
        sleep 0.5
    done
    echo "não subiu: $*" >&2
    return 1
}

for scenario in $SCENARIOS; do
    tag="n$N-$scenario"
    docker rm -f mixroom-sse-real-db mixroom-sse-real-a mixroom-sse-real-b mixroom-sse-real-load \
        >/dev/null 2>&1 || true
    docker run -d --name mixroom-sse-real-db --network "$NET" -e POSTGRES_USER=mixroom \
        -e POSTGRES_PASSWORD="$PASS" -e POSTGRES_DB=mixroom "$PG" >/dev/null
    # Pela rede: a subida inicial do Postgres só escuta no socket local.
    wait_for docker exec mixroom-sse-real-db pg_isready -h 127.0.0.1 -U mixroom
    docker exec mixroom-sse-real-db psql -U mixroom -tAc 'show max_connections' |
        sed 's/^/max_connections: /' | tee -a "$OUT/ambiente.txt"
    timeout -k 10 600 docker run --rm --name mixroom-sse-real-load "${RUN[@]}" "$PY" \
        /venv/bin/python /bench/seed.py "$N" /out/sessoes.json
    for replica in a b; do
        docker run -d --name "mixroom-sse-real-$replica" "${RUN[@]}" "$PY" \
            /venv/bin/uvicorn config.asgi:application --host 0.0.0.0 --port 8000 \
            --no-access-log --lifespan off >/dev/null
    done
    for replica in a b; do
        wait_for docker exec "mixroom-sse-real-$replica" python -c \
            'import socket; socket.create_connection(("127.0.0.1", 8000), 1)'
    done

    # Conexões no banco, sem contar a do próprio psql (inclui as 2 de LISTEN).
    # `\watch` só funciona pela entrada padrão, não por `-c`.
    docker exec -i mixroom-sse-real-db psql -U mixroom -d mixroom -tA >"$OUT/$tag.pg" 2>&1 <<'SQL' &
select count(*) from pg_stat_activity where datname='mixroom' and pid<>pg_backend_pid() \watch 0.5
SQL
    SAMPLERS+=($!)
    (while :; do
        docker stats --no-stream --format '{{.Name}};{{.MemUsage}};{{.CPUPerc}}' \
            mixroom-sse-real-a mixroom-sse-real-b mixroom-sse-real-load mixroom-sse-real-db \
            2>/dev/null || true
        for replica in a b; do
            docker exec "mixroom-sse-real-$replica" grep Threads /proc/1/status 2>/dev/null |
                sed "s/^/mixroom-sse-real-$replica;/" || true
        done
    done) >"$OUT/$tag.stats" &
    SAMPLERS+=($!)

    # A máquina é dividida com outras coisas: a carga de antes vai junto do resultado.
    echo "carga antes de $tag: $(cut -d' ' -f1-3 /proc/loadavg)" | tee -a "$OUT/ambiente.txt"
    if ! timeout -k 10 600 docker run --rm --name mixroom-sse-real-load "${RUN[@]}" "$PY" \
        /venv/bin/python /bench/load.py /out/sessoes.json "$N" "$scenario" \
        mixroom-sse-real-a:8000,mixroom-sse-real-b:8000 | tee "$OUT/$tag.load"; then
        echo "FALHOU $tag" >&2
        exit 1
    fi
    stop_samplers
    for replica in a b; do
        docker logs "mixroom-sse-real-$replica" >"$OUT/$tag.$replica.log" 2>&1 || true
    done
    rm -f "$OUT/sessoes.json"
done

python3 -I "$HERE/resumo.py" "$OUT"

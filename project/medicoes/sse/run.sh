#!/usr/bin/env bash
# Medição do P-02 (ADR 0002, etapa 0): Django ASGI, 2 réplicas, SSE e LISTEN/NOTIFY.
# Precisa de Docker. Uso, de qualquer pasta:
#   project/medicoes/sse/run.sh <pasta de saída> ["<N> ..."] ["<close_db> ..."] [<pool>]
#   ex.: run.sh /caminho/saida "100 500 1000" "1" 20
# close_db=1 fecha a conexão do banco depois de autorizar o SSE; 0 não fecha.
# pool: máximo de conexões por réplica no pool do Django; 0 (padrão) mede sem pool.
# Cria e remove só a rede e os contêineres mixroom-sse-*. O CI não roda este script.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
BACKEND=$(cd "$HERE/../../../backend" && pwd)
OUT=$(mkdir -p "$1" && cd "$1" && pwd)
NS=${2:-"100 500 1000"}
CLOSE=${3:-"1"}
POOL=${4:-0}
PY=python:3.13-slim
PG=postgres:17.12-alpine
NET=mixroom-sse-net
PASS=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')

if docker ps -a --format '{{.Names}}' | grep -q '^mixroom-sse-' ||
    docker network ls --format '{{.Name}}' | grep -qx "$NET"; then
    echo "já existe algo mixroom-sse-*: remova antes de rodar" >&2
    exit 1
fi

SAMPLERS=()
stop_samplers() {
    for pid in "${SAMPLERS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
    SAMPLERS=()
}
cleanup() {
    stop_samplers
    docker rm -f mixroom-sse-db mixroom-sse-a mixroom-sse-b mixroom-sse-load >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

ENV=(-e DJANGO_SETTINGS_MODULE=sse_bench.settings -e BENCH_SECRET_KEY="$KEY"
    -e BENCH_HOSTS=mixroom-sse-a,mixroom-sse-b,testserver
    -e DB_HOST=mixroom-sse-db -e DB_PASSWORD="$PASS" -e BENCH_POOL="$POOL"
    -e PYTHONPATH=/app:/bench -e PYTHONDONTWRITEBYTECODE=1)
MOUNTS=(-v "$BACKEND":/app:ro -v "$HERE":/bench:ro -v "$OUT":/out -v "$OUT/venv":/venv)
RUN=(--network "$NET" --ulimit nofile=65536:65536 -w /app "${ENV[@]}" "${MOUNTS[@]}")

mkdir -p "$OUT/venv"
docker run --rm "${MOUNTS[@]}" "$PY" sh -c '
    [ -x /venv/bin/uvicorn ] && exit 0
    python -m venv /venv
    /venv/bin/pip install -q --require-hashes -r /app/requirements.txt -r /bench/requirements-bench.txt'
docker network create "$NET" >/dev/null

{
    echo "data: $(date -u +%F)"
    echo "commit: $(git -C "$HERE" rev-parse --short HEAD)"
    echo "núcleos: $(nproc)"
    echo "RAM: $(free -h | awk '/^Mem/{print $2}')"
    echo "kernel: $(uname -r)"
    echo "imagens: $PY $PG"
    echo "uvicorn: 1 worker por réplica, 2 réplicas, sem uvloop; CONN_MAX_AGE padrão; pool por réplica: $POOL (0 = sem)"
    echo "Postgres: imagem oficial, sem ajuste; a aplicação entra como superusuário"
    docker run --rm "${MOUNTS[@]}" "$PY" /venv/bin/pip freeze 2>/dev/null |
        grep -iE '^(django|uvicorn|psycopg|asgiref|h11)' | tr '\n' ' ' || true
    echo
} | tee "$OUT/ambiente.txt"

wait_for() {
    for _ in $(seq 60); do
        "$@" >/dev/null 2>&1 && return 0
        sleep 0.5
    done
    echo "não subiu: $*" >&2
    return 1
}

for close in $CLOSE; do
    for n in $NS; do
        for scenario in idle steady burst reconnect; do
            tag="close$close-n$n-$scenario"
            docker rm -f mixroom-sse-db mixroom-sse-a mixroom-sse-b >/dev/null 2>&1 || true
            docker run -d --name mixroom-sse-db --network "$NET" -e POSTGRES_USER=mixroom \
                -e POSTGRES_PASSWORD="$PASS" -e POSTGRES_DB=mixroom "$PG" >/dev/null
            # Pela rede: a subida inicial do Postgres só escuta no socket local.
            wait_for docker exec mixroom-sse-db pg_isready -h 127.0.0.1 -U mixroom
            echo "max_connections: $(docker exec mixroom-sse-db psql -U mixroom -tAc 'show max_connections')"
            timeout 600 docker run --rm --name mixroom-sse-load "${RUN[@]}" "$PY" \
                /venv/bin/python /bench/seed.py "$n" /out/sessoes.json
            for replica in a b; do
                docker run -d --name "mixroom-sse-$replica" "${RUN[@]}" -e BENCH_CLOSE_DB="$close" "$PY" \
                    /venv/bin/uvicorn sse_bench.asgi:application --host 0.0.0.0 --port 8000 \
                    --no-access-log --lifespan off >/dev/null
            done
            for replica in a b; do
                wait_for docker exec "mixroom-sse-$replica" python -c \
                    'import socket; socket.create_connection(("127.0.0.1", 8000), 1)'
            done

            # Conexões no banco, sem contar a do próprio psql (inclui as 2 de LISTEN).
            # `\watch` só funciona pela entrada padrão, não por `-c`.
            docker exec -i mixroom-sse-db psql -U mixroom -d mixroom -tA >"$OUT/$tag.pg" 2>&1 <<'SQL' &
select count(*) from pg_stat_activity where datname='mixroom' and pid<>pg_backend_pid() \watch 0.5
SQL
            SAMPLERS+=($!)
            (while :; do
                docker stats --no-stream --format '{{.Name}};{{.MemUsage}};{{.CPUPerc}}' \
                    mixroom-sse-a mixroom-sse-b mixroom-sse-load mixroom-sse-db 2>/dev/null || true
                for replica in a b; do
                    docker exec "mixroom-sse-$replica" grep Threads /proc/1/status 2>/dev/null |
                        sed "s/^/mixroom-sse-$replica;/" || true
                done
            done) >"$OUT/$tag.stats" &
            SAMPLERS+=($!)

            # A máquina é dividida com outras coisas: a carga de antes vai junto do resultado.
            echo "carga antes de $tag: $(cut -d' ' -f1-3 /proc/loadavg)" | tee -a "$OUT/ambiente.txt"
            timeout 600 docker run --rm --name mixroom-sse-load "${RUN[@]}" "$PY" \
                /venv/bin/python /bench/load.py /out/sessoes.json "$n" "$scenario" \
                mixroom-sse-a:8000,mixroom-sse-b:8000 | tee "$OUT/$tag.load" || echo "FALHOU $tag"
            stop_samplers
            for replica in a b; do
                docker logs "mixroom-sse-$replica" >"$OUT/$tag.$replica.log" 2>&1 || true
            done
            rm -f "$OUT/sessoes.json"
        done
    done
done

python3 -I "$HERE/resumo.py" "$OUT"

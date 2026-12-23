"""Gerador de carga: N conexões SSE e "prontos" pela rota real. Só biblioteca padrão.

Uso (pelo run.sh):
  python load.py <sessoes.json> <n> <idle|steady|burst|reconnect> <host:porta,host:porta>
Imprime uma linha `RESULT {json}`. O relógio do envio e o da chegada são o mesmo (este processo).
`reconnect` abre as N conexões de uma vez; os outros, no máximo 50 por vez.
`stale` conta as telas cuja última mensagem não bate com o último "pronto" aceito de alguém do lobby.
"""

import asyncio
import json
import secrets
import sys
import time

LOBBY_SIZE = 10
CONNECT_PARALLEL = 50
IDLE_SECONDS = 30
STEADY_SECONDS = 60
STEADY_PER_SECOND = 10
BURST_SECONDS = 5
GRACE_SECONDS = 15
CSRF = "b" * 32  # O mesmo valor no cookie e no cabeçalho é o que o Django confere sem `Origin`.


class State:
    def __init__(self) -> None:
        self.sent: dict[str, float] = {}
        self.arrived: dict[str, dict[int, float]] = {}
        self.ok: list[str] = []
        self.put_times: list[float] = []
        self.put_errors: dict[str, int] = {}
        self.connected = 0
        self.connect_errors: dict[str, int] = {}
        self.dropped = 0
        self.duplicates = 0
        self.last: dict[int, dict] = {}
        self.final: dict[str, bool] = {}


def count(errors: dict[str, int], key: str) -> None:
    errors[key] = errors.get(key, 0) + 1


async def subscribe(
    state: State, host: str, seat: dict[str, str], index: int, ready: asyncio.Event
) -> None:
    name, port = host.split(":")
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(name, int(port)), 30)
        writer.write(
            f"GET /api/lobbies/{seat['lobby']}/events/ HTTP/1.1\r\nHost: {host}\r\n"
            f"Cookie: sessionid={seat['session']}\r\n\r\n".encode()
        )
        status = await asyncio.wait_for(reader.readline(), 30)
        if b" 200 " not in status:
            count(state.connect_errors, status.decode(errors="replace").strip() or "sem resposta")
            ready.set()
            return
        while True:
            line = await asyncio.wait_for(reader.readline(), 30)
            if line.startswith(b": ok"):
                break
            if not line:
                raise ConnectionError("fechou antes do ok")
    except (OSError, TimeoutError) as error:
        count(state.connect_errors, type(error).__name__)
        ready.set()
        return
    state.connected += 1
    ready.set()
    while line := await reader.readline():
        if line.startswith(b"data: "):
            event = json.loads(line[6:])
            state.last[index] = event["lobby"]
            seen = state.arrived.setdefault(event["id"], {})
            if index in seen:
                state.duplicates += 1
            else:
                seen[index] = time.monotonic()
    state.dropped += 1


async def mark_ready(state: State, host: str, seat: dict[str, str], value: bool) -> None:
    name, port = host.split(":")
    bench_id = secrets.token_hex(8)
    body = json.dumps({"ready": value})
    request = (
        f"PUT /api/lobbies/{seat['lobby']}/ready/ HTTP/1.1\r\nHost: {host}\r\n"
        f"Cookie: sessionid={seat['session']}; csrftoken={CSRF}\r\nX-CSRFToken: {CSRF}\r\n"
        f"X-Bench-Id: {bench_id}\r\nContent-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n{body}"
    )
    started = time.monotonic()
    state.sent[bench_id] = started
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(name, int(port)), 30)
        writer.write(request.encode())
        response = await asyncio.wait_for(reader.read(), 60)
        writer.close()
    except (OSError, TimeoutError) as error:
        count(state.put_errors, type(error).__name__)
        return
    status = response.split(b"\r\n", 1)[0].decode(errors="replace")
    if " 200 " not in status:
        count(state.put_errors, status or "sem resposta")
        return
    state.put_times.append(time.monotonic() - started)
    state.ok.append(bench_id)
    state.final[seat["account"]] = value


def percentile(values: list[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    return round(ordered[int(fraction * (len(ordered) - 1))] * 1000, 1)


def delivered(state: State) -> int:
    return sum(len(state.arrived.get(bench_id, {})) for bench_id in state.ok)


def stale(state: State, seats: list[dict[str, str]]) -> int:
    """Telas que terminaram com um estado velho (ou sem mensagem nenhuma) de quem marcou."""
    changed: dict[str, list[str]] = {}
    for seat in seats:
        if seat["account"] in state.final:
            changed.setdefault(seat["lobby"], []).append(seat["account"])
    wrong = 0
    for index, seat in enumerate(seats):
        ready = {s["account_id"]: s["ready"] for s in state.last.get(index, {}).get("seats", [])}
        if any(ready.get(a) != state.final[a] for a in changed.get(seat["lobby"], [])):
            wrong += 1
    return wrong


async def main(path: str, n: int, scenario: str, hosts: list[str]) -> None:
    with open(path) as file:
        seats = json.load(file)[:n]
    state = State()
    parallel = n if scenario == "reconnect" else CONNECT_PARALLEL
    gate = asyncio.Semaphore(parallel)
    readers = []

    async def connect(index: int) -> None:
        async with gate:
            ready = asyncio.Event()
            host = hosts[index % len(hosts)]
            readers.append(asyncio.create_task(subscribe(state, host, seats[index], index, ready)))
            await ready.wait()

    started = time.monotonic()
    await asyncio.gather(*(connect(i) for i in range(n)))
    connect_seconds = round(time.monotonic() - started, 1)
    print(f"PHASE connected {state.connected}", flush=True)

    if scenario in ("idle", "reconnect"):
        await asyncio.sleep(IDLE_SECONDS)
        writes = []
    else:
        total = STEADY_SECONDS * STEADY_PER_SECOND if scenario == "steady" else n
        gap = 1 / STEADY_PER_SECOND if scenario == "steady" else BURST_SECONDS / n
        start = time.monotonic()
        writes = []
        for k in range(total):
            await asyncio.sleep(max(0, start + k * gap - time.monotonic()))
            # 7 não divide nenhum N usado: espalha pelos lobbies e passa por todos.
            index = (k * 7) % n
            host = hosts[k % len(hosts)]
            value = (k // n) % 2 == 0
            writes.append(asyncio.create_task(mark_ready(state, host, seats[index], value)))
        send_seconds = round(time.monotonic() - start, 1)
        await asyncio.gather(*writes)
        deadline = time.monotonic() + GRACE_SECONDS
        while delivered(state) < len(state.ok) * LOBBY_SIZE and time.monotonic() < deadline:
            await asyncio.sleep(0.2)

    latencies = [
        at - state.sent[bench_id]
        for bench_id in state.ok
        for at in state.arrived.get(bench_id, {}).values()
    ]
    result = {
        "scenario": scenario,
        "n": n,
        "connected": state.connected,
        "connect_seconds": connect_seconds,
        "connect_errors": state.connect_errors,
        "connect_parallel": parallel,
        "stale": stale(state, seats),
        "dropped": state.dropped,
        "puts": len(writes),
        "puts_ok": len(state.ok),
        "put_errors": state.put_errors,
        "send_seconds": send_seconds if writes else None,
        "expected": len(state.ok) * LOBBY_SIZE,
        "received": len(latencies),
        "duplicates": state.duplicates,
        "p50_ms": percentile(latencies, 0.50),
        "p95_ms": percentile(latencies, 0.95),
        "max_ms": percentile(latencies, 1.0),
        "put_p95_ms": percentile(state.put_times, 0.95),
    }
    print("RESULT " + json.dumps(result), flush=True)
    for task in readers:
        task.cancel()


asyncio.run(main(sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4].split(",")))

"""Gerador de carga do P-42: N telas SSE na rota real do produto.

Uso (pelo run.sh):
  python load.py <sessoes.json> <n> <idle|steady|frequent> <host:porta,host:porta>
Imprime uma linha `RESULT {json}`. O relógio do envio e o da chegada são o mesmo processo.
`steady`: 10 prontos/s por 60 s; `frequent`: 50 prontos/s por 60 s (com 50 lobbies, 1/s por lobby).
Cada snapshot é completo: a entrega de uma escrita é creditada na primeira vez que uma tela do
lobby vê a vaga com o valor oposto ao anterior, depois do envio e da resposta 200; se outra escrita
sobrescrever a vaga antes de uma tela ver, ela conta como não entregue no total (`received`/`expected`).
"""

import asyncio
import json
import math
import sys
import time

LOBBY_SIZE = 10
CONNECT_PARALLEL = 50
IDLE_SECONDS = 30
STEADY_SECONDS = 60
STEADY_PER_SECOND = 10
FREQUENT_SECONDS = 60
FREQUENT_PER_SECOND = 50
GRACE_SECONDS = 15
READ_TIMEOUT = 45
CSRF = "b" * 32  # O mesmo valor no cookie e no cabeçalho é o que o Django confere sem `Origin`.


class Write:
    def __init__(self, write_id: int, lobby: str, account: str, value: bool, at: float) -> None:
        self.id = write_id
        self.lobby = lobby
        self.account = account
        self.value = value
        self.at = at
        self.ok: bool | None = None


class State:
    def __init__(self) -> None:
        self.writes: dict[int, Write] = {}
        self.latest: dict[tuple[str, str], int] = {}
        self.arrived: dict[int, dict[int, float]] = {}
        self.pending: dict[int, dict[int, float]] = {}
        self.seat_values: dict[tuple[str, str], bool] = {}
        self.lobby_last_write_at: dict[str, float] = {}
        self.last_at: dict[int, float] = {}
        self.ok: list[int] = []
        self.put_times: list[float] = []
        self.put_errors: dict[str, int] = {}
        self.connected = 0
        self.connect_errors: dict[str, int] = {}
        self.dropped = 0
        self.last: dict[int, dict] = {}
        self.final: dict[str, bool] = {}
        self.next_write_id = 0


def count(errors: dict[str, int], key: str) -> None:
    errors[key] = errors.get(key, 0) + 1


def note_snapshot(state: State, index: int, lobby: dict) -> None:
    now = time.monotonic()
    state.last[index] = lobby
    state.last_at[index] = now
    lobby_id = lobby["id"]
    for seat in lobby.get("seats", []):
        write_id = state.latest.get((lobby_id, seat["account_id"]))
        if write_id is None:
            continue
        write = state.writes[write_id]
        if write.ok is False or seat["ready"] != write.value or now < write.at:
            continue
        target = state.arrived if write.ok is True else state.pending
        seen = target.setdefault(write_id, {})
        if index not in seen:
            seen[index] = now


async def read_event(reader: asyncio.StreamReader) -> dict | None:
    while True:
        line = await asyncio.wait_for(reader.readline(), READ_TIMEOUT)
        if not line:
            return None
        if line.startswith(b"data: "):
            raw = line[len(b"data: ") :].rstrip(b"\r\n")
            return json.loads(raw)


async def subscribe(
    state: State, host: str, seat: dict[str, str], index: int, ready: asyncio.Event
) -> None:
    name, port = host.split(":")
    writer = None
    connected = False
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(name, int(port)), 30)
        writer.write(
            f"GET /api/lobbies/{seat['lobby']}/events/ HTTP/1.1\r\n"
            f"Host: {host}\r\nCookie: sessionid={seat['session']}\r\n\r\n".encode()
        )
        status = await asyncio.wait_for(reader.readline(), 30)
        if b" 200 " not in status:
            count(state.connect_errors, status.decode(errors="replace").strip() or "sem resposta")
            return
        first = await read_event(reader)
        if first is None:
            raise ConnectionError("fechou antes do primeiro snapshot")
        lobby = first.get("lobby")
        if lobby is None:
            return
        state.connected += 1
        connected = True
        ready.set()
        note_snapshot(state, index, lobby)
        while True:
            event = await read_event(reader)
            if event is None:
                break
            lobby = event.get("lobby")
            if lobby is None:
                state.dropped += 1
                return
            note_snapshot(state, index, lobby)
        state.dropped += 1
    except asyncio.CancelledError:
        raise
    except Exception as error:  # conta qualquer falha inesperada; não prende o main em ready.wait
        if connected:
            state.dropped += 1
        else:
            count(state.connect_errors, type(error).__name__)
    finally:
        ready.set()
        if writer is not None:
            writer.close()


def _confirm(state: State, write_id: int) -> None:
    write = state.writes[write_id]
    write.ok = True
    pending = state.pending.pop(write_id, {})
    if pending:
        arrived = state.arrived.setdefault(write_id, {})
        for index, at in pending.items():
            arrived.setdefault(index, at)


async def mark_ready(state: State, host: str, seat: dict[str, str], value: bool) -> None:
    name, port = host.split(":")
    key = (seat["lobby"], seat["account"])
    if state.seat_values.get(key, False) == value:
        count(state.put_errors, "valor_repetido")
        return
    state.next_write_id += 1
    write_id = state.next_write_id
    started = time.monotonic()
    write = Write(write_id, seat["lobby"], seat["account"], value, started)
    state.writes[write_id] = write
    state.latest[key] = write_id
    body = json.dumps({"ready": value})
    request = (
        f"PUT /api/lobbies/{seat['lobby']}/ready/ HTTP/1.1\r\n"
        f"Host: {host}\r\n"
        f"Cookie: sessionid={seat['session']}; csrftoken={CSRF}\r\n"
        f"X-CSRFToken: {CSRF}\r\n"
        f"Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        f"Connection: close\r\n\r\n{body}"
    )
    writer = None
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(name, int(port)), 30)
        writer.write(request.encode())
        response = await asyncio.wait_for(reader.read(), 60)
    except (OSError, TimeoutError) as error:
        write.ok = False
        state.pending.pop(write_id, None)
        count(state.put_errors, type(error).__name__)
        return
    finally:
        if writer is not None:
            writer.close()
    status = response.split(b"\r\n", 1)[0].decode(errors="replace")
    if " 200 " not in status:
        write.ok = False
        state.pending.pop(write_id, None)
        count(state.put_errors, status or "sem resposta")
        return
    _confirm(state, write_id)
    state.seat_values[key] = value
    state.lobby_last_write_at[seat["lobby"]] = max(
        state.lobby_last_write_at.get(seat["lobby"], 0.0), write.at
    )
    state.put_times.append(time.monotonic() - started)
    state.ok.append(write_id)
    state.final[seat["account"]] = value


def percentile(values: list[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    return round(ordered[int(fraction * (len(ordered) - 1))] * 1000, 1)


def delivered(state: State) -> int:
    return sum(len(state.arrived.get(write_id, {})) for write_id in state.ok)


def stale(state: State, seats: list[dict[str, str]]) -> int:
    """Telas sem o estado final ou sem snapshot depois do envio da última escrita do lobby."""
    changed: dict[str, list[str]] = {}
    for seat in seats:
        if seat["account"] in state.final:
            changed.setdefault(seat["lobby"], []).append(seat["account"])
    wrong = 0
    for index, seat in enumerate(seats):
        last = state.last.get(index)
        ready = {s["account_id"]: s["ready"] for s in last.get("seats", [])} if last else {}
        last_write = state.lobby_last_write_at.get(seat["lobby"])
        missing_fresh = last_write is not None and state.last_at.get(index, 0.0) < last_write
        wrong_state = any(ready.get(a) != state.final[a] for a in changed.get(seat["lobby"], []))
        if missing_fresh or wrong_state:
            wrong += 1
    return wrong


async def main(path: str, n: int, scenario: str, hosts: list[str]) -> None:
    if n <= 0 or n % LOBBY_SIZE:
        raise SystemExit(f"n precisa ser múltiplo de {LOBBY_SIZE}: {n}")
    if scenario not in {"idle", "steady", "frequent"}:
        raise SystemExit(f"cenário desconhecido: {scenario}")
    with open(path) as file:
        seats = json.load(file)[:n]
    state = State()
    gate = asyncio.Semaphore(CONNECT_PARALLEL)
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

    writes = []
    send_seconds = None
    if scenario == "idle":
        await asyncio.sleep(IDLE_SECONDS)
    else:
        if scenario == "steady":
            total, per_second = STEADY_SECONDS * STEADY_PER_SECOND, STEADY_PER_SECOND
        else:
            total, per_second = FREQUENT_SECONDS * FREQUENT_PER_SECOND, FREQUENT_PER_SECOND
        start = time.monotonic()
        gap = 1 / per_second
        step = 7 if math.gcd(7, n) == 1 else 1
        for k in range(total):
            await asyncio.sleep(max(0, start + k * gap - time.monotonic()))
            index = (k * step) % n
            host = hosts[k % len(hosts)]
            value = (k // n) % 2 == 0
            writes.append(asyncio.create_task(mark_ready(state, host, seats[index], value)))
        send_seconds = round(time.monotonic() - start, 1)
        await asyncio.gather(*writes)
        deadline = time.monotonic() + GRACE_SECONDS
        while delivered(state) < len(state.ok) * LOBBY_SIZE and time.monotonic() < deadline:
            await asyncio.sleep(0.2)

    latencies = [
        at - state.writes[write_id].at
        for write_id in state.ok
        for at in state.arrived.get(write_id, {}).values()
    ]
    result = {
        "scenario": scenario,
        "n": n,
        "connected": state.connected,
        "connect_seconds": connect_seconds,
        "connect_errors": state.connect_errors,
        "connect_parallel": CONNECT_PARALLEL,
        "stale": stale(state, seats),
        "dropped": state.dropped,
        "puts": len(writes),
        "puts_ok": len(state.ok),
        "put_errors": state.put_errors,
        "send_seconds": send_seconds,
        "expected": len(state.ok) * LOBBY_SIZE,
        "received": len(latencies),
        "p50_ms": percentile(latencies, 0.50),
        "p95_ms": percentile(latencies, 0.95),
        "max_ms": percentile(latencies, 1.0),
        "put_p95_ms": percentile(state.put_times, 0.95),
    }
    print("RESULT " + json.dumps(result), flush=True)
    for task in readers:
        task.cancel()
    await asyncio.gather(*readers, return_exceptions=True)


asyncio.run(main(sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4].split(",")))

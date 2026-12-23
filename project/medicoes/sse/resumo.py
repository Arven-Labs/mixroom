"""Junta o resultado do gerador com as amostras de cada cenário numa tabela. Uso: resumo.py <pasta>."""

import json
import sys
from pathlib import Path


def mib(text: str) -> float:
    used = text.split("/")[0].strip()
    for unit, factor in (("GiB", 1024), ("MiB", 1), ("KiB", 1 / 1024)):
        if used.endswith(unit):
            return float(used.removesuffix(unit)) * factor
    return 0.0


def samples(path: Path) -> dict[str, dict[str, float]]:
    """O maior valor visto de cada medida, por contêiner."""
    top: dict[str, dict[str, float]] = {}
    for line in path.read_text().splitlines():
        parts = line.split(";")
        if len(parts) == 3:
            values = {"mem": mib(parts[1]), "cpu": float(parts[2].rstrip("%") or 0)}
        elif len(parts) == 2 and "Threads" in parts[1]:
            values = {"threads": float(parts[1].split()[-1])}
        else:
            continue
        row = top.setdefault(parts[0].removeprefix("mixroom-sse-"), {})
        for key, value in values.items():
            row[key] = max(row.get(key, 0), value)
    return top


out = Path(sys.argv[1])
print(
    "| close_db | N | cenário | conectadas | entregas | p50 ms | p95 ms | máx ms | PUT p95 ms |"
    " erros | telas velhas | conexões PG (maior amostra) | RAM réplica MiB (a/b) |"
    " CPU réplica % (a/b) | CPU gerador/PG % | threads (a/b) |"
)
print("|" + "---|" * 16)
for load in sorted(out.glob("*.load")):
    tag = load.stem
    close, n, scenario = tag.split("-")
    lines = [line for line in load.read_text().splitlines() if line.startswith("RESULT ")]
    if not lines:
        print(f"| {close[5:]} | {n[1:]} | {scenario} | sem resultado |" + " |" * 12)
        continue
    r = json.loads(lines[0].removeprefix("RESULT "))
    s = samples(out / f"{tag}.stats")
    pg = [int(x) for x in (out / f"{tag}.pg").read_text().split() if x.isdigit()]
    # O mesmo texto de erro aparece nos dois: sem o prefixo, um apagaria o outro.
    errors = {f"SSE {k}": v for k, v in r["connect_errors"].items()}
    errors |= {f"PUT {k}": v for k, v in r["put_errors"].items()}
    if r["dropped"]:
        errors["caíram"] = r["dropped"]
    if r["duplicates"]:
        errors["repetidas"] = r["duplicates"]

    def pair(key: str) -> str:
        return "/".join(f"{s.get(name, {}).get(key, 0):.0f}" for name in ("a", "b"))

    print(
        f"| {close[5:]} | {r['n']} | {scenario} | {r['connected']} |"
        f" {r['received']}/{r['expected']} | {r['p50_ms']} | {r['p95_ms']} | {r['max_ms']} |"
        f" {r['put_p95_ms']} | {errors or '-'} | {r['stale']} | {max(pg, default='?')} |"
        f" {pair('mem')} |"
        f" {pair('cpu')} | {s.get('load', {}).get('cpu', 0):.0f}/{s.get('db', {}).get('cpu', 0):.0f} |"
        f" {pair('threads')} |"
    )

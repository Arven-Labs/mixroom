"""Junta o resultado do gerador com as amostras de cada cenário numa tabela. Uso: resumo.py <pasta>."""

import json
import statistics
import sys
from pathlib import Path


def mib(text: str) -> float:
    used = text.split("/")[0].strip()
    for unit, factor in (("GiB", 1024), ("MiB", 1), ("KiB", 1 / 1024)):
        if used.endswith(unit):
            return float(used.removesuffix(unit)) * factor
    return 0.0


def samples(path: Path) -> dict[str, dict[str, float]]:
    """Por contêiner: maior memória/CPU/threads e CPU mediana das amostras."""
    values: dict[str, dict[str, list[float]]] = {}
    for line in path.read_text().splitlines():
        parts = line.split(";")
        if len(parts) == 3:
            row = values.setdefault(
                parts[0].removeprefix("mixroom-sse-real-"),
                {"mem": [], "cpu": [], "threads": []},
            )
            row["mem"].append(mib(parts[1]))
            row["cpu"].append(float(parts[2].rstrip("%") or 0))
        elif len(parts) == 2 and "Threads" in parts[1]:
            row = values.setdefault(
                parts[0].removeprefix("mixroom-sse-real-"),
                {"mem": [], "cpu": [], "threads": []},
            )
            row["threads"].append(float(parts[1].split()[-1]))
    top: dict[str, dict[str, float]] = {}
    for name, row in values.items():
        top[name] = {key: max(items) if items else 0.0 for key, items in row.items()}
        top[name]["cpu_med"] = statistics.median(row["cpu"]) if row["cpu"] else 0.0
    return top


out = Path(sys.argv[1])
print(
    "| N | cenário | conectadas | conexão s | entregas | PUTs ok/total | p50 ms | p95 ms | máx ms |"
    " PUT p95 ms | erros | telas velhas | conexões PG (maior amostra) | RAM réplica MiB máx (a/b) |"
    " CPU réplica % máx (a/b) | CPU réplica % mediana (a/b) | CPU gerador/PG % máx | threads máx (a/b) |"
)
print("|" + "---|" * 18)
for load in sorted(out.glob("*.load")):
    tag = load.stem
    n_text, scenario = tag.split("-", 1)
    lines = [line for line in load.read_text().splitlines() if line.startswith("RESULT ")]
    if not lines:
        print(f"| {n_text[1:]} | {scenario} | sem resultado |" + " |" * 15)
        continue
    r = json.loads(lines[0].removeprefix("RESULT "))
    s = samples(out / f"{tag}.stats")
    pg = [int(x) for x in (out / f"{tag}.pg").read_text().split() if x.isdigit()]
    # O mesmo texto de erro aparece nos dois: sem o prefixo, um apagaria o outro.
    errors = {f"SSE {k}": v for k, v in r["connect_errors"].items()}
    errors |= {f"PUT {k}": v for k, v in r["put_errors"].items()}
    if r["dropped"]:
        errors["caíram"] = r["dropped"]
    if r["expected"] > r["received"]:
        errors["faltando"] = r["expected"] - r["received"]

    def pair(key: str, digits: int = 0) -> str:
        return "/".join(f"{s.get(name, {}).get(key, 0):.{digits}f}" for name in ("a", "b"))

    print(
        f"| {r['n']} | {scenario} | {r['connected']} | {r['connect_seconds']} |"
        f" {r['received']}/{r['expected']} | {r['puts_ok']}/{r['puts']} |"
        f" {r['p50_ms']} | {r['p95_ms']} | {r['max_ms']} | {r['put_p95_ms']} |"
        f" {errors or '-'} | {r['stale']} | {max(pg, default='?')} |"
        f" {pair('mem')} | {pair('cpu')} | {pair('cpu_med', 1)} |"
        f" {s.get('load', {}).get('cpu', 0):.0f}/{s.get('db', {}).get('cpu', 0):.0f} |"
        f" {pair('threads')} |"
    )

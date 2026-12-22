"""Chamadas ao serviço disputando ao mesmo tempo, cada uma na sua conexão."""

import threading
from collections.abc import Callable

from django.db import connection


def run_together(*calls: Callable[[], object], refusals: tuple[type[Exception], ...]) -> list[str]:
    """`ok` ou o nome da recusa de cada chamada, em ordem alfabética."""
    barrier = threading.Barrier(len(calls))
    outcomes: list[str] = []

    def attempt(call: Callable[[], object]) -> None:
        try:
            # Conecta antes da barreira: senão a abertura da conexão pode pôr as threads em fila.
            connection.ensure_connection()
            barrier.wait(timeout=10)
            call()
            outcomes.append("ok")
        except refusals as error:
            outcomes.append(type(error).__name__)
        except Exception as error:
            outcomes.append(f"erro inesperado: {type(error).__name__}")
        finally:
            connection.close()

    threads = [threading.Thread(target=attempt, args=(call,)) for call in calls]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    return sorted(outcomes)

"""Chamadas ao serviço disputando ao mesmo tempo, cada uma na sua conexão."""

import threading
import time
import uuid
from collections.abc import Callable

from django.db import connection, transaction

from apps.communities import services as communities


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


def a_query_is_waiting(thread: threading.Thread) -> bool:
    """Verdadeiro quando alguma conexão deste banco está parada numa trava."""
    deadline = time.monotonic() + 5
    while thread.is_alive() and time.monotonic() < deadline:
        with connection.cursor() as cursor:
            # Dentro de uma transação o Postgres guarda a primeira leitura das atividades.
            cursor.execute("SELECT pg_stat_clear_snapshot()")
            cursor.execute(
                "SELECT count(*) FROM pg_stat_activity"
                " WHERE datname = current_database() AND wait_event_type = 'Lock'"
            )
            if cursor.fetchone()[0]:
                return True
        time.sleep(0.01)
    return False


def start_competing(
    call: Callable[[], object], refusals: tuple[type[Exception], ...] = ()
) -> tuple[threading.Thread, list[str]]:
    """Dispara `call` em outra conexão e espera ela terminar ou parar numa trava.

    Quem chama faz o `join` depois de responder: se a escrita ainda segura a trava que `call`
    espera, a outra thread só termina quando a transação da resposta confirmar. `refusals` são
    as recusas esperadas, anotadas pelo nome da exceção como em `run_together`.
    """
    outcomes: list[str] = []

    def attempt() -> None:
        try:
            call()
            outcomes.append("ok")
        except refusals as error:
            outcomes.append(type(error).__name__)
        except Exception as error:
            outcomes.append(f"erro inesperado: {type(error).__name__}")
        finally:
            connection.close()

    thread = threading.Thread(target=attempt)
    thread.start()
    waited = a_query_is_waiting(thread)
    if not waited and thread.is_alive():
        raise RuntimeError("a chamada concorrente não terminou nem espera uma trava")
    if not waited:
        thread.join(timeout=30)
    return thread, outcomes


def behind_the_community_lock(
    community_id: uuid.UUID, call: Callable[[], object], meanwhile: Callable[[], object]
) -> tuple[bool, list[str]]:
    """Segura a trava da comunidade, solta `call` e muda o mundo antes de liberar."""
    outcomes: list[str] = []

    def attempt() -> None:
        try:
            call()
            outcomes.append("ok")
        except Exception as error:
            outcomes.append(type(error).__name__)
        finally:
            connection.close()

    thread = threading.Thread(target=attempt)
    try:
        with transaction.atomic():
            communities.lock_community(community_id)
            thread.start()
            waited = a_query_is_waiting(thread)
            meanwhile()
    finally:
        # Mesmo se `meanwhile` falhar, a outra conexão termina antes de o banco ser limpo.
        thread.join(timeout=30)
    return waited, outcomes

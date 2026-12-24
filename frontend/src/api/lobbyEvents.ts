/** Borda de rede do SSE do lobby. O `code` e o `Retry-After` são lidos aqui, uma vez. */

import type { Falha } from "../features/lobby/tipos";
import { SseParser } from "../sse/parser";

export type ResultadoAbertura = { tipo: "aberto"; resposta: Response } | Falha;

const MAX_RETRY_AFTER_SEGUNDOS = 60;

export function classificarRecusa(
  status: number,
  codigo: string | null,
  retryAfterSegundos: number | null,
): Falha {
  if (status === 404) return { tipo: "terminal", codigo: "nao_encontrado" };
  if (status === 403 && codigo === "not_authenticated") {
    return { tipo: "terminal", codigo: "sessao" };
  }
  if (status === 429) {
    if (codigo === "throttled") {
      return { tipo: "aguardar", motivo: "throttled", retryAfterSegundos: retryAfterSegundos ? null : retryAfterSegundos };
    }
    if (codigo === "too_many_streams") {
      return { tipo: "aguardar", motivo: "cota", retryAfterSegundos: null };
    }
    return { tipo: "aguardar", motivo: "outro", retryAfterSegundos: null };
  }
  if (status === 503 && codigo === "realtime_unavailable") {
    return { tipo: "aguardar", motivo: "indisponivel", retryAfterSegundos: null };
  }
  if (status >= 500) return { tipo: "aguardar", motivo: "servidor", retryAfterSegundos: null };
  return { tipo: "terminal", codigo: "generico" };
}

export function lerRetryAfter(valor: string | null): number | null {
  if (valor === null) return null;
  const limpo = valor.trim();
  if (!/^\d+$/.test(limpo)) return null;
  const segundos = Number.parseInt(limpo, 10);
  if (!Number.isSafeInteger(segundos) || segundos <= 0) return null;
  // O backend emite até 60 s (`lobby_events: 30/min`); o teto evita esperar horas ou
  // estourar o temporizador se um proxy mandar um valor fora do contrato.
  return Math.min(segundos, MAX_RETRY_AFTER_SEGUNDOS);
}

async function lerCodigo(resposta: Response): Promise<string | null> {
  try {
    const corpo: unknown = await resposta.json();
    if (
      typeof corpo === "object" &&
      corpo !== null &&
      !Array.isArray(corpo) &&
      typeof (corpo as { code?: unknown }).code === "string"
    ) {
      return (corpo as { code: string }).code;
    }
  } catch {
    // Corpo ausente ou não-JSON (proxy, portal): classifica só pelo status.
  }
  return null;
}

export async function abrirEventosDoLobby(
  lobbyId: string,
  signal: AbortSignal,
): Promise<ResultadoAbertura> {
  let resposta: Response;
  try {
    resposta = await fetch(`/api/lobbies/${lobbyId}/events/`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch (erro) {
    if (signal.aborted) throw erro;
    return { tipo: "aguardar", motivo: "rede", retryAfterSegundos: null };
  }

  if (resposta.ok) {
    const tipo = (resposta.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (tipo !== "text/event-stream" || resposta.body === null) {
      return { tipo: "aguardar", motivo: "servidor", retryAfterSegundos: null };
    }
    return { tipo: "aberto", resposta };
  }

  const codigo = await lerCodigo(resposta);
  return classificarRecusa(resposta.status, codigo, lerRetryAfter(resposta.headers.get("Retry-After")));
}

export async function* lerEventos(
  resposta: Response,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const corpo = resposta.body;
  if (corpo === null) return;
  const leitor = corpo.getReader();
  const decodificador = new TextDecoder();
  const parser = new SseParser();
  const cancelar = () => {
    void leitor.cancel().catch(() => undefined);
  };

  if (signal.aborted) {
    await leitor.cancel().catch(() => undefined);
    leitor.releaseLock();
    return;
  }

  signal.addEventListener("abort", cancelar, { once: true });
  try {
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      if (signal.aborted) return;
      const texto = decodificador.decode(value, { stream: true });
      for (const frame of parser.push(texto)) {
        if (signal.aborted) return;
        yield frame;
      }
    }
    if (!signal.aborted) {
      const resto = decodificador.decode();
      if (resto !== "") {
        for (const frame of parser.push(resto)) {
          if (signal.aborted) return;
          yield frame;
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", cancelar);
    await leitor.cancel().catch(() => undefined);
    leitor.releaseLock();
  }
}

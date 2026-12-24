/** Borda de rede do SSE do lobby. O `code` e o `Retry-After` são lidos aqui, uma vez. */

import type { Falha } from "../features/lobby/tipos";

export type ResultadoAbertura = { tipo: "aberto"; resposta: Response } | Falha;

export function classificarRecusa(
  status: number,
  codigo: string | null,
  retryAfterSegundos: number | null,
): Falha {
  void status;
  void codigo;
  void retryAfterSegundos;
  return { tipo: "terminal", codigo: "generico" };
}

export function lerRetryAfter(valor: string | null): number | null {
  void valor;
  return null;
}

export async function abrirEventosDoLobby(
  lobbyId: string,
  signal: AbortSignal,
): Promise<ResultadoAbertura> {
  void lobbyId;
  void signal;
  return { tipo: "terminal", codigo: "generico" };
}

export async function* lerEventos(
  resposta: Response,
  signal: AbortSignal,
): AsyncGenerator<string> {
  void resposta;
  void signal;
  yield* [] as string[];
}

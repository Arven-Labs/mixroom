/** Escritas do lobby. */

import { ehUuid } from "../uuid";
import { lerCodigo } from "./codigo";
import { escrever, recusa } from "./escrita";

/** `falha` não diz se o servidor aplicou: a resposta pode ter se perdido. */
export type ResultadoDeAcao = { tipo: "ok" } | { tipo: "sessao" } | { tipo: "falha" };

async function semCorpo(resposta: Response): Promise<ResultadoDeAcao> {
  return resposta.ok ? { tipo: "ok" } : recusa(resposta);
}

export type ResultadoDeAbertura =
  | { tipo: "ok"; lobbyId: string }
  | { tipo: "sessao" }
  | { tipo: "ja_aberto" }
  | { tipo: "nao_encontrado" }
  | { tipo: "limite" }
  | { tipo: "falha" };

async function lerAbertura(resposta: Response): Promise<ResultadoDeAbertura> {
  if (resposta.ok) {
    const corpo: unknown = await resposta.json();
    // O id vai virar URL: sem ser UUID, não navega.
    const { id } = (corpo ?? {}) as { id?: unknown };
    return ehUuid(id) ? { tipo: "ok", lobbyId: id } : { tipo: "falha" };
  }
  if (resposta.status === 404) return { tipo: "nao_encontrado" };
  const codigo = await lerCodigo(resposta);
  if (resposta.status === 409 && codigo === "lobby_already_open") return { tipo: "ja_aberto" };
  if (resposta.status === 429 && codigo === "throttled") return { tipo: "limite" };
  if (resposta.status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

export function abrirLobby(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDeAbertura> {
  const caminho = `/api/communities/${communityId}/lobbies/`;
  return escrever(caminho, "POST", null, signal, lerAbertura);
}

export function marcarPronto(
  lobbyId: string,
  ready: boolean,
  signal: AbortSignal,
): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/ready/`, "PUT", { ready }, signal, semCorpo);
}

export function entrarNoLobby(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/join/`, "POST", null, signal, semCorpo);
}

export function sairDoLobby(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/leave/`, "POST", null, signal, semCorpo);
}

/** Refaz os dois times; o servidor só aceita de quem abriu (pertencimento contínuo) ou da dona. */
export function sortearTimes(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/teams/shuffle/`, "POST", null, signal, semCorpo);
}

/** `null` tira do time; o servidor só aceita de quem abriu (pertencimento contínuo) ou da dona. */
export function moverJogador(
  lobbyId: string,
  memberId: string,
  team: 1 | 2 | null,
  signal: AbortSignal,
): Promise<ResultadoDeAcao> {
  // O id vem do snapshot: sem ser UUID, não vira URL.
  if (!ehUuid(memberId)) return Promise.resolve({ tipo: "falha" });
  const caminho = `/api/lobbies/${lobbyId}/seats/${memberId}/team/`;
  return escrever(caminho, "PUT", { team }, signal, semCorpo);
}

/** Troca duas pessoas de time; o servidor só aceita de quem abriu (pertencimento contínuo) ou da dona. */
export function trocarJogadores(
  lobbyId: string,
  primeiro: string,
  segundo: string,
  signal: AbortSignal,
): Promise<ResultadoDeAcao> {
  // Os ids vêm do snapshot: sem serem UUID, não vão num POST com o meu token.
  if (!ehUuid(primeiro) || !ehUuid(segundo)) return Promise.resolve({ tipo: "falha" });
  const caminho = `/api/lobbies/${lobbyId}/seats/swap/`;
  return escrever(caminho, "POST", { a: primeiro, b: segundo }, signal, semCorpo);
}

/** Apaga o lobby para todos; o servidor só aceita de quem o abriu (pertencimento contínuo) ou da dona. */
export function encerrarLobby(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/close/`, "POST", null, signal, semCorpo);
}

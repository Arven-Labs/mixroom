/** Escritas do lobby. O token CSRF é pedido antes de cada uma: nada fica guardado. */

import { ehUuid } from "../uuid";
import { lerCodigo } from "./codigo";
import { comPrazo } from "./prazo";

/** `falha` não diz se o servidor aplicou: a resposta pode ter se perdido. */
export type ResultadoDeAcao = { tipo: "ok" } | { tipo: "sessao" } | { tipo: "falha" };

/** O que se sabe de uma recusa sem olhar o que se pediu. */
type Recusa = { tipo: "sessao" } | { tipo: "falha" };

async function recusa(resposta: Response): Promise<Recusa> {
  const codigo = await lerCodigo(resposta);
  if (resposta.status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

function lerToken(corpo: unknown): string | null {
  if (typeof corpo !== "object" || corpo === null) return null;
  const { token } = corpo as { token?: unknown };
  return typeof token === "string" && token !== "" ? token : null;
}

/**
 * O token e a escrita dividem um só prazo. Sem `corpo`, o pedido não tem `Content-Type`. `ler`
 * interpreta a resposta da escrita; o que falha antes dela é `sessao` ou `falha`.
 */
function escrever<T>(
  caminho: string,
  metodo: "POST" | "PUT",
  corpo: object | null,
  signal: AbortSignal,
  ler: (resposta: Response) => Promise<T>,
): Promise<T | Recusa> {
  return comPrazo<T | Recusa>(
    signal,
    async (sinal) => {
      const pedidoDoToken = await fetch("/api/csrf/", {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        signal: sinal,
      });
      if (!pedidoDoToken.ok) return recusa(pedidoDoToken);
      const token = lerToken((await pedidoDoToken.json()) as unknown);
      if (token === null) return { tipo: "falha" };

      const resposta = await fetch(caminho, {
        method: metodo,
        headers: {
          Accept: "application/json",
          ...(corpo === null ? {} : { "Content-Type": "application/json" }),
          "X-CSRFToken": token,
        },
        ...(corpo === null ? {} : { body: JSON.stringify(corpo) }),
        credentials: "same-origin",
        cache: "no-store",
        signal: sinal,
      });
      return ler(resposta);
    },
    { tipo: "falha" },
  );
}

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

/** Refaz os dois times; o servidor só aceita de quem abriu o lobby ou da dona. */
export function sortearTimes(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/teams/shuffle_/`, "POST", null, signal, semCorpo);
}

/** Apaga o lobby para todos; o servidor só aceita de quem o abriu ou da dona. */
export function encerrarLobby(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/close/`, "POST", null, signal, semCorpo);
}

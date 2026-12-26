/** Escritas do lobby. O token CSRF é pedido antes de cada uma: nada fica guardado. */

import { lerCodigo } from "./codigo";
import { comPrazo } from "./prazo";

/** `falha` não diz se o servidor aplicou: a resposta pode ter se perdido. */
export type ResultadoDeAcao = { tipo: "ok" } | { tipo: "sessao" } | { tipo: "falha" };

async function recusa(resposta: Response): Promise<ResultadoDeAcao> {
  const codigo = await lerCodigo(resposta);
  if (resposta.status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

function lerToken(corpo: unknown): string | null {
  if (typeof corpo !== "object" || corpo === null) return null;
  const { token } = corpo as { token?: unknown };
  return typeof token === "string" && token !== "" ? token : null;
}

/** O token e a escrita dividem um só prazo. Sem `corpo`, o pedido não tem `Content-Type`. */
function escrever(
  caminho: string,
  metodo: "POST" | "PUT",
  corpo: object | null,
  signal: AbortSignal,
): Promise<ResultadoDeAcao> {
  return comPrazo<ResultadoDeAcao>(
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
      return resposta.ok ? { tipo: "ok" } : recusa(resposta);
    },
    { tipo: "falha" },
  );
}

export function marcarPronto(
  lobbyId: string,
  ready: boolean,
  signal: AbortSignal,
): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/ready/`, "PUT", { ready }, signal);
}

export function entrarNoLobby(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/join/`, "POST", null, signal);
}

export function sairDoLobby(lobbyId: string, signal: AbortSignal): Promise<ResultadoDeAcao> {
  return escrever(`/api/lobbies/${lobbyId}/leave/`, "POST", null, signal);
}

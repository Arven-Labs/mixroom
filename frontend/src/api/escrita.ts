/** Escrita na API. O token CSRF é pedido antes de cada uma: nada fica guardado. */

import { lerCodigo } from "./codigo";
import { comPrazo } from "./prazo";

/** O que se sabe de uma recusa sem olhar o que se pediu. */
export type Recusa = { tipo: "sessao" } | { tipo: "falha" };

export async function recusa(resposta: Response): Promise<Recusa> {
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
export function escrever<T>(
  caminho: string,
  metodo: "POST" | "PUT" | "PATCH" | "DELETE",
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

import { vi } from "vitest";

import { MEMBRO_1, MEMBRO_2, MEMBRO_3, UUID_COMUNIDADE, respostaJson } from "./lobby";

export const UUID_ESCOLA = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
export const URL_LISTA = "/api/communities/";
export const URL_DETALHE = `/api/communities/${UUID_COMUNIDADE}/`;
export const URL_LOBBIES = `/api/communities/${UUID_COMUNIDADE}/lobbies/`;

export const URL_PARTIDAS = `/api/communities/${UUID_COMUNIDADE}/matches/`;

export const semPartidas = () => respostaJson(200, { matches: [], next_cursor: null });

export function resumo(id: string, name: string) {
  return { id, name, role: "member", member_id: MEMBRO_1 };
}

export function pagina(
  communities: unknown = [resumo(UUID_COMUNIDADE, "CS de sexta"), resumo(UUID_ESCOLA, "Escola")],
  next_cursor: unknown = null,
) {
  return { communities, next_cursor };
}

/** Três membros fora da ordem dos ids: o dono é o primeiro, "eu" sou o segundo. */
export function detalhe(sobrescritas: Record<string, unknown> = {}) {
  return {
    id: UUID_COMUNIDADE,
    name: "CS de sexta",
    role: "member",
    member_id: MEMBRO_1,
    members: [
      { member_id: MEMBRO_3, role: "owner", joined_at: "2026-12-01T00:00:00Z" },
      { member_id: MEMBRO_1, role: "member", joined_at: "2026-12-02T00:00:00Z" },
      { member_id: MEMBRO_2, role: "member", joined_at: "2026-12-03T00:00:00Z" },
    ],
    ...sobrescritas,
  };
}

export const URL_BANIDOS = `/api/communities/${UUID_COMUNIDADE}/bans/`;

export const semBanidos = () => respostaJson(200, []);

/**
 * `fetch` falso por URL. Cada chamada cria uma `Response` nova; URL não prevista é erro, menos a
 * das partidas e a dos banidos, que por padrão vêm vazias.
 */
export function prepararRotas(rotas: Record<string, () => Response>) {
  const todas: Record<string, () => Response> = {
    [URL_PARTIDAS]: semPartidas,
    [URL_BANIDOS]: semBanidos,
    ...rotas,
  };
  const fetchFalso = vi.fn<typeof fetch>((entrada) => {
    const rota = todas[String(entrada)];
    if (rota === undefined) {
      return Promise.reject(new Error(`URL não prevista no teste: ${String(entrada)}`));
    }
    return Promise.resolve(rota());
  });
  vi.stubGlobal("fetch", fetchFalso);
  return fetchFalso;
}

export const json =
  (status: number, corpo: unknown): (() => Response) =>
  () =>
    respostaJson(status, corpo);

/** `fetch` que nunca responde e rejeita quando o sinal é abortado, como o do navegador. */
export function prepararFetchPreso() {
  const sinais: AbortSignal[] = [];
  const fetchFalso = vi.fn<typeof fetch>((_entrada, init) => {
    const sinal = init?.signal;
    if (sinal) sinais.push(sinal);
    return new Promise<Response>((_resolver, rejeitar) => {
      sinal?.addEventListener("abort", () => rejeitar(new DOMException("Aborted", "AbortError")));
    });
  });
  vi.stubGlobal("fetch", fetchFalso);
  return { fetchFalso, sinais };
}

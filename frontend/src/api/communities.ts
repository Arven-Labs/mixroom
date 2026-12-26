/** Leituras de comunidade. A resposta é dado externo: só passa o que a tela usa, já validado. */

export type Papel = "owner" | "member";

export interface ResumoDeComunidade {
  id: string;
  name: string;
}

export interface Membro {
  member_id: string;
  role: Papel;
}

export interface Comunidade {
  name: string;
  /** O identificador de quem está olhando, nesta comunidade. */
  member_id: string;
  members: Membro[];
  lobbyId: string | null;
}

export type ResultadoLista =
  | { tipo: "ok"; comunidades: ResumoDeComunidade[] }
  | { tipo: "sessao" }
  | { tipo: "falha" };

export type ResultadoComunidade =
  | { tipo: "ok"; comunidade: Comunidade }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "falha" };

export async function listarComunidades(signal: AbortSignal): Promise<ResultadoLista> {
  void signal;
  return { tipo: "falha" };
}

export async function carregarComunidade(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoComunidade> {
  void communityId;
  void signal;
  return { tipo: "falha" };
}

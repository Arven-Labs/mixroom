/** Partidas. A resposta é dado externo: só passa o que a tela usa, já validado. */

import { ehUuid } from "../uuid";
import { lerCodigo } from "./codigo";
import { ehObjeto, ler, lerLista } from "./communities";
import { escrever } from "./escrita";
import { comPrazo } from "./prazo";

export interface Jogador {
  member_id: string;
  team: 1 | 2;
}

export interface Placar {
  time1: number;
  time2: number;
  mapa: string;
}

export interface Partida {
  id: string;
  comecouEm: Date;
  /** `null` é a partida em andamento. */
  placar: Placar | null;
  jogadores: Jogador[];
}

export type ResultadoDePartidas =
  | { tipo: "ok"; partidas: Partida[]; cortada: boolean }
  | { tipo: "sessao" }
  | { tipo: "falha" };

/** `falha` não diz se a partida começou: a resposta pode ter se perdido. */
export type ResultadoDeInicio =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "em_andamento" }
  | { tipo: "sem_times" }
  | { tipo: "falha" };

function lerData(valor: unknown): Date | null {
  if (typeof valor !== "string") return null;
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data;
}

const ehInteiro = (valor: unknown): valor is number => Number.isInteger(valor);

function lerJogador(item: unknown): Jogador | null {
  if (!ehObjeto(item) || !ehUuid(item.member_id)) return null;
  if (item.team !== 1 && item.team !== 2) return null;
  return { member_id: item.member_id, team: item.team };
}

function lerPartida(item: unknown): Partida | null {
  if (!ehObjeto(item) || typeof item.id !== "string") return null;
  const comecouEm = lerData(item.started_at);
  const jogadores = lerLista(item.players, lerJogador);
  if (comecouEm === null || jogadores === null) return null;
  const partida = { id: item.id, comecouEm, jogadores };
  if (item.ended_at === null) return { ...partida, placar: null };
  const { score1, score2, map } = item;
  if (lerData(item.ended_at) === null) return null;
  if (!ehInteiro(score1) || !ehInteiro(score2) || typeof map !== "string") return null;
  return { ...partida, placar: { time1: score1, time2: score2, mapa: map } };
}

export function carregarPartidas(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDePartidas> {
  return comPrazo<ResultadoDePartidas>(
    signal,
    async (sinal) => {
      const leitura = await ler(`/api/communities/${communityId}/matches/`, sinal);
      if (leitura.tipo === "sessao") return { tipo: "sessao" };
      if (leitura.tipo !== "ok" || !ehObjeto(leitura.corpo)) return { tipo: "falha" };
      const { matches, next_cursor } = leitura.corpo;
      const partidas = lerLista(matches, lerPartida);
      if (partidas === null) return { tipo: "falha" };
      if (next_cursor !== null && typeof next_cursor !== "string") return { tipo: "falha" };
      return { tipo: "ok", partidas, cortada: next_cursor !== null };
    },
    { tipo: "falha" },
  );
}

async function lerInicio(resposta: Response): Promise<ResultadoDeInicio> {
  // Só o 201: outro 2xx não é deste servidor (proxy, página de manutenção).
  if (resposta.status === 201) return { tipo: "ok" };
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  if (status === 409 && codigo === "match_in_progress") return { tipo: "em_andamento" };
  if (status === 409 && codigo === "teams_not_ready") return { tipo: "sem_times" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

/** Grava os times como estão no servidor; só de quem abriu o lobby ou da dona. */
export function iniciarPartida(
  lobbyId: string,
  signal: AbortSignal,
): Promise<ResultadoDeInicio> {
  return escrever(`/api/lobbies/${lobbyId}/matches/`, "POST", null, signal, lerInicio);
}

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
  /** `member_id` de quem iniciou. */
  iniciadaPor: string;
  /** Quem iniciou ainda tem pertencimento contínuo desde o início (P-32). */
  iniciadorAtivo: boolean;
  /** `null` é a partida em andamento. */
  placar: Placar | null;
  jogadores: Jogador[];
}

export type ResultadoDePartidas =
  | { tipo: "ok"; partidas: Partida[]; proximoCursor: string | null }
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
  if (!ehObjeto(item) || !ehUuid(item.id) || !ehUuid(item.started_by)) return null;
  if (typeof item.started_by_active !== "boolean") return null;
  const comecouEm = lerData(item.started_at);
  const jogadores = lerLista(item.players, lerJogador);
  if (comecouEm === null || jogadores === null) return null;
  const partida = {
    id: item.id,
    comecouEm,
    iniciadaPor: item.started_by,
    iniciadorAtivo: item.started_by_active,
    jogadores,
  };
  if (item.ended_at === null) return { ...partida, placar: null };
  const { score1, score2, map } = item;
  if (lerData(item.ended_at) === null) return null;
  if (!ehInteiro(score1) || !ehInteiro(score2) || typeof map !== "string") return null;
  return { ...partida, placar: { time1: score1, time2: score2, mapa: map } };
}

type Pagina = { partidas: Partida[]; proximoCursor: string | null };

function lerPagina(corpo: unknown): Pagina | null {
  if (!ehObjeto(corpo)) return null;
  const { matches, next_cursor } = corpo;
  const partidas = lerLista(matches, lerPartida);
  if (partidas === null) return null;
  if (next_cursor !== null && (typeof next_cursor !== "string" || next_cursor === "")) {
    return null;
  }
  return { partidas, proximoCursor: next_cursor };
}

function carregarPagina(
  url: string,
  signal: AbortSignal,
): Promise<ResultadoDePartidas> {
  return comPrazo<ResultadoDePartidas>(
    signal,
    async (sinal) => {
      const leitura = await ler(url, sinal);
      if (leitura.tipo === "sessao") return { tipo: "sessao" };
      if (leitura.tipo !== "ok") return { tipo: "falha" };
      const pagina = lerPagina(leitura.corpo);
      return pagina === null ? { tipo: "falha" } : { tipo: "ok", ...pagina };
    },
    { tipo: "falha" },
  );
}

export function carregarPartidas(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDePartidas> {
  return carregarPagina(`/api/communities/${communityId}/matches/`, signal);
}

/** Próxima página do histórico, a partir do cursor devolvido pela página anterior. */
export function carregarMaisPartidas(
  communityId: string,
  cursor: string,
  signal: AbortSignal,
): Promise<ResultadoDePartidas> {
  const url = `/api/communities/${communityId}/matches/?cursor=${encodeURIComponent(cursor)}`;
  return carregarPagina(url, signal);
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

/** `falha` não diz se o servidor encerrou: a resposta pode ter se perdido. */
export type ResultadoDeEncerramento =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "mapa_recusado" }
  | { tipo: "falha" };

async function lerEncerramento(
  resposta: Response,
  sucesso: 200 | 204,
): Promise<ResultadoDeEncerramento> {
  if (resposta.status === sucesso) return { tipo: "ok" };
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  // O placar já vai validado: o que sobra para o 400 é o nome do mapa. Cancelar não tem corpo.
  if (sucesso === 200 && status === 400 && codigo === "invalid_request") {
    return { tipo: "mapa_recusado" };
  }
  return { tipo: "falha" };
}

/** Encerra a partida (quem a iniciou com pertencimento contínuo, ou a dona); já encerrada, corrige, e só a dona. */
export function registrarResultado(
  matchId: string,
  { time1, time2, mapa }: Placar,
  signal: AbortSignal,
): Promise<ResultadoDeEncerramento> {
  const corpo = { score1: time1, score2: time2, map: mapa };
  return escrever(`/api/matches/${matchId}/result/`, "PUT", corpo, signal, (resposta) =>
    lerEncerramento(resposta, 200),
  );
}

/** Apaga a partida em andamento; só de quem a iniciou com pertencimento contínuo, ou da dona. */
export function cancelarPartida(
  matchId: string,
  signal: AbortSignal,
): Promise<ResultadoDeEncerramento> {
  return escrever(`/api/matches/${matchId}/cancel/`, "POST", null, signal, (resposta) =>
    lerEncerramento(resposta, 204),
  );
}

/** `falha` não diz se o servidor apagou: a resposta pode ter se perdido. */
export type ResultadoDeExclusao =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

async function lerExclusao(
  resposta: Response,
  sucesso: 200 | 204,
): Promise<ResultadoDeExclusao> {
  if (resposta.status === sucesso) return { tipo: "ok" };
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  if (status === 404 && codigo === "not_found") return { tipo: "nao_encontrado" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  if (status === 429 && codigo === "throttled") return { tipo: "muitas_tentativas" };
  return { tipo: "falha" };
}

/** Apaga uma partida encerrada; só a dona. */
export function apagarPartida(
  matchId: string,
  signal: AbortSignal,
): Promise<ResultadoDeExclusao> {
  return escrever(`/api/matches/${matchId}/`, "DELETE", null, signal, (resposta) =>
    lerExclusao(resposta, 204),
  );
}

/** Apaga o histórico encerrado da comunidade; a partida em andamento fica. Só a dona. */
export function limparHistorico(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDeExclusao> {
  const caminho = `/api/communities/${communityId}/matches/clear/`;
  return escrever(caminho, "POST", null, signal, (resposta) => lerExclusao(resposta, 200));
}

/** Grava os times como estão no servidor; só de quem abriu o lobby (pertencimento contínuo) ou da dona. */
export function iniciarPartida(
  lobbyId: string,
  signal: AbortSignal,
): Promise<ResultadoDeInicio> {
  return escrever(`/api/lobbies/${lobbyId}/matches/`, "POST", null, signal, lerInicio);
}

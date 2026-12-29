/** Comunidades. A resposta é dado externo: só passa o que a tela usa, já validado. */

import { ehUuid } from "../uuid";
import { lerCodigo } from "./codigo";
import { escrever } from "./escrita";
import { comPrazo } from "./prazo";

export type Papel = "owner" | "member";

export interface ResumoDeComunidade {
  id: string;
  name: string;
}

export interface Membro {
  member_id: string;
  role: Papel;
  /** Quando entrou: sem nomes, é o que distingue uma pessoa da outra. */
  entrouEm: Date;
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

/**
 * O teto de 20 comunidades por conta dá 2 páginas; o limite daqui só impede um laço sem fim.
 * Passar dele é falha, para a tela nunca mostrar uma lista cortada como se fosse inteira.
 */
const MAX_PAGINAS = 5;

type Leitura =
  | { tipo: "ok"; corpo: unknown }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "falha" };

/** Rejeita só quando `signal` é abortado; qualquer outra falha vira um resultado. */
export async function ler(url: string, signal: AbortSignal): Promise<Leitura> {
  try {
    const resposta = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (resposta.ok) return { tipo: "ok", corpo: (await resposta.json()) as unknown };
    const codigo = await lerCodigo(resposta);
    // `lerCodigo` engole o aborto.
    signal.throwIfAborted();
    if (resposta.status === 404) return { tipo: "nao_encontrado" };
    if (resposta.status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
    return { tipo: "falha" };
  } catch (erro) {
    if (signal.aborted) throw erro;
    return { tipo: "falha" };
  }
}

export function ehObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function lerResumo(item: unknown): ResumoDeComunidade | null {
  if (!ehObjeto(item) || !ehUuid(item.id) || typeof item.name !== "string") return null;
  return { id: item.id, name: item.name };
}

/** `null` se não for um texto de data. */
function lerData(valor: unknown): Date | null {
  if (typeof valor !== "string") return null;
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data;
}

function lerMembro(item: unknown): Membro | null {
  if (!ehObjeto(item) || !ehUuid(item.member_id)) return null;
  if (item.role !== "owner" && item.role !== "member") return null;
  const entrouEm = lerData(item.joined_at);
  if (entrouEm === null) return null;
  return { member_id: item.member_id, role: item.role, entrouEm };
}

/** `null` se não for lista ou se um item só for inválido. */
export function lerLista<T>(valor: unknown, lerItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(valor)) return null;
  const itens: T[] = [];
  for (const bruto of valor) {
    const item = lerItem(bruto);
    if (item === null) return null;
    itens.push(item);
  }
  return itens;
}

/** Com prazo, um só para todas as páginas: a lista também é a saída de uma criação sem resposta. */
export function listarComunidades(signal: AbortSignal): Promise<ResultadoLista> {
  return comPrazo<ResultadoLista>(signal, lerPaginas, { tipo: "falha" });
}

async function lerPaginas(signal: AbortSignal): Promise<ResultadoLista> {
  // Por id: sair e voltar entre duas páginas poria a mesma comunidade nas duas.
  const porId = new Map<string, ResumoDeComunidade>();
  let url = "/api/communities/";

  for (let pagina = 0; pagina < MAX_PAGINAS; pagina += 1) {
    const leitura = await ler(url, signal);
    if (leitura.tipo === "sessao") return { tipo: "sessao" };
    if (leitura.tipo !== "ok" || !ehObjeto(leitura.corpo)) return { tipo: "falha" };

    const comunidades = lerLista(leitura.corpo.communities, lerResumo);
    const cursor = leitura.corpo.next_cursor;
    if (comunidades === null) return { tipo: "falha" };
    for (const comunidade of comunidades) porId.set(comunidade.id, comunidade);

    if (cursor === null) return { tipo: "ok", comunidades: [...porId.values()] };
    if (typeof cursor !== "string") return { tipo: "falha" };
    url = `/api/communities/?cursor=${encodeURIComponent(cursor)}`;
  }
  return { tipo: "falha" };
}

/** `falha` não diz se o servidor criou: a resposta pode ter se perdido. */
export type ResultadoDeCriacao =
  | { tipo: "ok"; communityId: string }
  | { tipo: "sessao" }
  | { tipo: "nome_recusado" }
  | { tipo: "no_limite" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

async function lerCriacao(resposta: Response): Promise<ResultadoDeCriacao> {
  if (resposta.ok) {
    const corpo: unknown = await resposta.json();
    // O id vai virar URL: sem ser UUID, não navega.
    return ehObjeto(corpo) && ehUuid(corpo.id)
      ? { tipo: "ok", communityId: corpo.id }
      : { tipo: "falha" };
  }
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  if (status === 400 && codigo === "invalid_request") return { tipo: "nome_recusado" };
  if (status === 409 && codigo === "community_limit_reached") return { tipo: "no_limite" };
  if (status === 429 && codigo === "throttled") return { tipo: "muitas_tentativas" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

export function criarComunidade(nome: string, signal: AbortSignal): Promise<ResultadoDeCriacao> {
  return escrever("/api/communities/", "POST", { name: nome }, signal, lerCriacao);
}

export type ResultadoDeConvite =
  | { tipo: "ok"; codigoDoConvite: string; conviteId: string | null }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "no_limite" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

/** O formato de `INVITE_CODE_PATTERN` do backend. */
const PADRAO_DO_CONVITE = /^[A-Za-z0-9_-]{22}$/;

async function lerConvite(resposta: Response): Promise<ResultadoDeConvite> {
  if (resposta.ok) {
    const corpo: unknown = await resposta.json();
    const codigo = ehObjeto(corpo) ? corpo.invite_code : null;
    if (!ehObjeto(corpo) || typeof codigo !== "string" || !PADRAO_DO_CONVITE.test(codigo)) {
      return { tipo: "falha" };
    }
    // Sem id o código vale do mesmo jeito: só fica sem a marca na lista.
    return { tipo: "ok", codigoDoConvite: codigo, conviteId: ehUuid(corpo.id) ? corpo.id : null };
  }
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  if (status === 404 && codigo === "not_found") return { tipo: "nao_encontrado" };
  if (status === 409 && codigo === "invite_limit_reached") return { tipo: "no_limite" };
  if (status === 429 && codigo === "throttled") return { tipo: "muitas_tentativas" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

export function criarConvite(
  communityId: string,
  usos: number,
  dias: number,
  signal: AbortSignal,
): Promise<ResultadoDeConvite> {
  const caminho = `/api/communities/${communityId}/invites/`;
  const corpo = { max_uses: usos, expires_in_days: dias };
  return escrever(caminho, "POST", corpo, signal, lerConvite);
}

/** Um convite que ainda dá entrada. O código não volta: o servidor só guarda o hash. */
export interface Convite {
  id: string;
  venceEm: Date;
  usos: number;
  maxUsos: number;
}

export type ResultadoDeConvites =
  | { tipo: "ok"; convites: Convite[] }
  | { tipo: "sessao" }
  | { tipo: "falha" };

function lerAtivo(item: unknown): Convite | null {
  if (!ehObjeto(item) || !ehUuid(item.id) || typeof item.expires_at !== "string") return null;
  const venceEm = new Date(item.expires_at);
  const { uses, max_uses } = item;
  if (Number.isNaN(venceEm.getTime())) return null;
  if (!Number.isInteger(uses) || !Number.isInteger(max_uses)) return null;
  return { id: item.id, venceEm, usos: uses as number, maxUsos: max_uses as number };
}

export function carregarConvites(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDeConvites> {
  return comPrazo<ResultadoDeConvites>(
    signal,
    async (sinal) => {
      const leitura = await ler(`/api/communities/${communityId}/invites/`, sinal);
      if (leitura.tipo === "sessao") return { tipo: "sessao" };
      const convites = leitura.tipo === "ok" ? lerLista(leitura.corpo, lerAtivo) : null;
      return convites === null ? { tipo: "falha" } : { tipo: "ok", convites };
    },
    { tipo: "falha" },
  );
}

/** `falha` não diz se o servidor revogou: a resposta pode ter se perdido. */
export type ResultadoDeRevogacao =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "falha" };

async function lerRevogacao(resposta: Response): Promise<ResultadoDeRevogacao> {
  if (resposta.status === 204) return { tipo: "ok" };
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  // Revogar de novo dá 204: este 404 é de quem já não é membro.
  if (status === 404 && codigo === "not_found") return { tipo: "nao_encontrado" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

export function revogarConvite(
  communityId: string,
  conviteId: string,
  signal: AbortSignal,
): Promise<ResultadoDeRevogacao> {
  const caminho = `/api/communities/${communityId}/invites/${conviteId}/`;
  return escrever(caminho, "DELETE", null, signal, lerRevogacao);
}

/** `falha` não diz se a pessoa entrou: a resposta pode ter se perdido. */
export type ResultadoDeResgate =
  | { tipo: "ok"; communityId: string }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "vencido" }
  | { tipo: "revogado" }
  | { tipo: "esgotado" }
  | { tipo: "cheia" }
  | { tipo: "banido" }
  | { tipo: "no_limite" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

const RECUSAS_DO_CONVITE = new Map<string, ResultadoDeResgate>([
  ["404 not_found", { tipo: "nao_encontrado" }],
  ["409 invite_expired", { tipo: "vencido" }],
  ["409 invite_revoked", { tipo: "revogado" }],
  ["409 invite_exhausted", { tipo: "esgotado" }],
  ["409 community_full", { tipo: "cheia" }],
  ["409 banned", { tipo: "banido" }],
  ["409 community_limit_reached", { tipo: "no_limite" }],
  ["429 throttled", { tipo: "muitas_tentativas" }],
  ["403 not_authenticated", { tipo: "sessao" }],
]);

async function lerResgate(resposta: Response): Promise<ResultadoDeResgate> {
  if (resposta.ok) {
    const corpo: unknown = await resposta.json();
    // O id vai virar URL: sem ser UUID, não navega.
    return ehObjeto(corpo) && ehUuid(corpo.id)
      ? { tipo: "ok", communityId: corpo.id }
      : { tipo: "falha" };
  }
  const codigo = await lerCodigo(resposta);
  return RECUSAS_DO_CONVITE.get(`${resposta.status} ${codigo}`) ?? { tipo: "falha" };
}

/** O código vai só no corpo do pedido: nunca na URL. */
export function entrarComConvite(codigo: string, signal: AbortSignal): Promise<ResultadoDeResgate> {
  return escrever("/api/invites/redeem/", "POST", { invite_code: codigo }, signal, lerResgate);
}

/** `falha` não diz se a pessoa saiu: a resposta pode ter se perdido. */
export type ResultadoDeSaida =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

async function lerSaida(resposta: Response): Promise<ResultadoDeSaida> {
  if (resposta.status === 204) return { tipo: "ok" };
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  // Já não ser membro é o que se pedia.
  if (status === 404 && codigo === "not_found") return { tipo: "ok" };
  if (status === 429 && codigo === "throttled") return { tipo: "muitas_tentativas" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

export function sairDaComunidade(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDeSaida> {
  return escrever(`/api/communities/${communityId}/leave/`, "POST", null, signal, lerSaida);
}

/** As mesmas respostas de sair: 204, ou um 404 que já é o que se pedia. */
export type ResultadoDeModeracao = ResultadoDeSaida;

export function removerMembro(
  communityId: string,
  memberId: string,
  signal: AbortSignal,
): Promise<ResultadoDeModeracao> {
  const caminho = `/api/communities/${communityId}/members/${memberId}/`;
  return escrever(caminho, "DELETE", null, signal, lerSaida);
}

export function banirMembro(
  communityId: string,
  memberId: string,
  signal: AbortSignal,
): Promise<ResultadoDeModeracao> {
  const caminho = `/api/communities/${communityId}/bans/${memberId}/`;
  return escrever(caminho, "PUT", null, signal, lerSaida);
}

export function desbanirMembro(
  communityId: string,
  memberId: string,
  signal: AbortSignal,
): Promise<ResultadoDeModeracao> {
  const caminho = `/api/communities/${communityId}/bans/${memberId}/`;
  return escrever(caminho, "DELETE", null, signal, lerSaida);
}

export interface Banido {
  member_id: string;
  banidoEm: Date;
}

export type ResultadoDeBanidos =
  | { tipo: "ok"; banidos: Banido[] }
  | { tipo: "sessao" }
  | { tipo: "falha" };

function lerBanido(item: unknown): Banido | null {
  if (!ehObjeto(item) || !ehUuid(item.member_id)) return null;
  const banidoEm = lerData(item.banned_at);
  return banidoEm === null ? null : { member_id: item.member_id, banidoEm };
}

export function carregarBanidos(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDeBanidos> {
  return comPrazo<ResultadoDeBanidos>(
    signal,
    async (sinal) => {
      const leitura = await ler(`/api/communities/${communityId}/bans/`, sinal);
      if (leitura.tipo === "sessao") return { tipo: "sessao" };
      const banidos = leitura.tipo === "ok" ? lerLista(leitura.corpo, lerBanido) : null;
      return banidos === null ? { tipo: "falha" } : { tipo: "ok", banidos };
    },
    { tipo: "falha" },
  );
}

export type ResultadoMeuMembro =
  | { tipo: "ok"; memberId: string; dono: boolean }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "falha" };

/**
 * Quem sou eu nesta comunidade (o `member_id` dos assentos do lobby) e se sou a dona, com prazo.
 * O papel só decide o que desenhar; sem ele, vale como membro comum.
 */
export function carregarMeuMembro(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoMeuMembro> {
  return comPrazo<ResultadoMeuMembro>(
    signal,
    async (sinal) => {
      // O id vem do snapshot: sem ser UUID, não vira URL.
      if (!ehUuid(communityId)) return { tipo: "falha" };
      const leitura = await ler(`/api/communities/${communityId}/`, sinal);
      if (leitura.tipo !== "ok") return { tipo: leitura.tipo };
      if (!ehObjeto(leitura.corpo) || !ehUuid(leitura.corpo.member_id)) return { tipo: "falha" };
      const { member_id, role } = leitura.corpo;
      return { tipo: "ok", memberId: member_id, dono: role === "owner" };
    },
    { tipo: "falha" },
  );
}

/** O lobby aberto da comunidade (há no máximo um); `undefined` se a resposta é inválida. */
function lerLobbyId(corpo: unknown): string | null | undefined {
  if (!Array.isArray(corpo) || corpo.length > 1) return undefined;
  if (corpo.length === 0) return null;
  const lobby: unknown = corpo[0];
  return ehObjeto(lobby) && ehUuid(lobby.id) ? lobby.id : undefined;
}

/** Os dois pedidos dividem um só prazo: sem ele, a recarga pode ficar em "Carregando…". */
export function carregarComunidade(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoComunidade> {
  return comPrazo<ResultadoComunidade>(
    signal,
    (sinal) => lerComunidade(communityId, sinal),
    { tipo: "falha" },
  );
}

async function lerComunidade(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoComunidade> {
  const base = `/api/communities/${communityId}/`;
  const [detalhe, lobbies] = await Promise.all([
    ler(base, signal),
    ler(`${base}lobbies/`, signal),
  ]);

  // Sessão vence "não encontrada", que vence falha: não depende de qual pedido falhou.
  const tipos = [detalhe.tipo, lobbies.tipo];
  if (tipos.includes("sessao")) return { tipo: "sessao" };
  if (tipos.includes("nao_encontrado")) return { tipo: "nao_encontrado" };
  if (detalhe.tipo !== "ok" || lobbies.tipo !== "ok" || !ehObjeto(detalhe.corpo)) {
    return { tipo: "falha" };
  }

  const { name, member_id, members } = detalhe.corpo;
  const membros = lerLista(members, lerMembro);
  const lobbyId = lerLobbyId(lobbies.corpo);
  if (typeof name !== "string" || !ehUuid(member_id) || membros === null) return { tipo: "falha" };
  if (lobbyId === undefined) return { tipo: "falha" };
  return { tipo: "ok", comunidade: { name, member_id, members: membros, lobbyId } };
}

export type ResultadoDeRenomeacao =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "nome_recusado" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

async function lerRenomeacao(resposta: Response): Promise<ResultadoDeRenomeacao> {
  if (resposta.status === 200) return { tipo: "ok" };
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  if (status === 400 && codigo === "invalid_request") return { tipo: "nome_recusado" };
  if (status === 404 && codigo === "not_found") return { tipo: "nao_encontrado" };
  if (status === 429 && codigo === "throttled") return { tipo: "muitas_tentativas" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

export function renomearComunidade(
  communityId: string,
  nome: string,
  signal: AbortSignal,
): Promise<ResultadoDeRenomeacao> {
  const caminho = `/api/communities/${communityId}/`;
  return escrever(caminho, "PATCH", { name: nome }, signal, lerRenomeacao);
}

export type ResultadoDeExclusaoDeComunidade =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

async function lerExclusaoDeComunidade(
  resposta: Response,
): Promise<ResultadoDeExclusaoDeComunidade> {
  if (resposta.status === 204) return { tipo: "ok" };
  const codigo = await lerCodigo(resposta);
  const { status } = resposta;
  if (status === 404 && codigo === "not_found") return { tipo: "nao_encontrado" };
  if (status === 429 && codigo === "throttled") return { tipo: "muitas_tentativas" };
  if (status === 403 && codigo === "not_authenticated") return { tipo: "sessao" };
  return { tipo: "falha" };
}

export function excluirComunidade(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDeExclusaoDeComunidade> {
  const caminho = `/api/communities/${communityId}/`;
  return escrever(caminho, "DELETE", null, signal, lerExclusaoDeComunidade);
}

export type ResultadoDeRenomeacao =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "nome_recusado" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

export function renomearComunidade(
  communityId: string,
  nome: string,
  signal: AbortSignal,
): Promise<ResultadoDeRenomeacao> {
  void communityId;
  void nome;
  void signal;
  const falha: ResultadoDeRenomeacao = { tipo: "falha" };
  return Promise.resolve(falha);
}

export type ResultadoDeExclusaoDeComunidade =
  | { tipo: "ok" }
  | { tipo: "sessao" }
  | { tipo: "nao_encontrado" }
  | { tipo: "muitas_tentativas" }
  | { tipo: "falha" };

export function excluirComunidade(
  communityId: string,
  signal: AbortSignal,
): Promise<ResultadoDeExclusaoDeComunidade> {
  void communityId;
  void signal;
  const falha: ResultadoDeExclusaoDeComunidade = { tipo: "falha" };
  return Promise.resolve(falha);
}

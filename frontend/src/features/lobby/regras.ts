/** Transição pura do estado da tela do lobby: nada de React, DOM nem `fetch` aqui. */

import type { Falha, Lobby, Motivo } from "./tipos";

export type Fase = "conectando" | "aberto" | "reconectando" | "encerrado" | "erro";

export interface EstadoDoLobby {
  fase: Fase;
  lobby: Lobby | null;
  motivo: Motivo | null;
  retryAfterSegundos: number | null;
  erro: "nao_encontrado" | "sessao" | "generico" | null;
  tentativa: number;
}

export type Evento =
  | { tipo: "snapshot"; lobby: Lobby }
  | { tipo: "encerrado" }
  | { tipo: "fimDoStream" }
  | { tipo: "falha"; falha: Falha };

export type Acao =
  | { tipo: "seguir" }
  | { tipo: "conectar" }
  | { tipo: "aguardar"; ms: number }
  | { tipo: "parar" };

export const ESTADO_INICIAL: EstadoDoLobby = {
  fase: "conectando",
  lobby: null,
  motivo: null,
  retryAfterSegundos: null,
  erro: null,
  tentativa: 0,
};

export function transicao(
  estado: EstadoDoLobby,
  evento: Evento,
  aleatorio: () => number = Math.random,
): { estado: EstadoDoLobby; acao: Acao } {
  void evento;
  void aleatorio;
  return { estado, acao: { tipo: "seguir" } };
}

export function interpretarEventoDoLobby(dados: string): Evento | null {
  void dados;
  return null;
}

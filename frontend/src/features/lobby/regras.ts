/** Transição pura do estado da tela do lobby: nada de React, DOM nem `fetch` aqui. */

import type { AssentoDoLobby, Falha, Lobby, Motivo } from "./tipos";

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

const BASE_MS = 1000;
const TETO_BASE_MS = 30_000;

function esperaDeBackoff(tentativa: number, aleatorio: () => number): number {
  const base = Math.min(BASE_MS * 2 ** Math.max(tentativa - 1, 0), TETO_BASE_MS);
  return base + aleatorio() * (base / 2);
}

export function transicao(
  estado: EstadoDoLobby,
  evento: Evento,
  aleatorio: () => number = Math.random,
): { estado: EstadoDoLobby; acao: Acao } {
  if (estado.fase === "encerrado" || estado.fase === "erro") {
    return { estado, acao: { tipo: "parar" } };
  }

  switch (evento.tipo) {
    case "snapshot":
      return {
        estado: {
          ...estado,
          fase: "aberto",
          lobby: evento.lobby,
          motivo: null,
          retryAfterSegundos: null,
          erro: null,
          tentativa: 0,
        },
        acao: { tipo: "seguir" },
      };

    case "encerrado":
      return {
        estado: {
          ...estado,
          fase: "encerrado",
          lobby: null,
          motivo: null,
          retryAfterSegundos: null,
          erro: null,
        },
        acao: { tipo: "parar" },
      };

    case "fimDoStream": {
      const tentativa = estado.tentativa + 1;
      return {
        estado: {
          ...estado,
          fase: "reconectando",
          motivo: null,
          retryAfterSegundos: null,
          erro: null,
          tentativa,
        },
        acao: { tipo: "aguardar", ms: esperaDeBackoff(tentativa, aleatorio) },
      };
    }

    case "falha": {
      if (evento.falha.tipo === "terminal") {
        return {
          estado: {
            ...estado,
            fase: "erro",
            lobby: null,
            motivo: null,
            retryAfterSegundos: null,
            erro: evento.falha.codigo,
          },
          acao: { tipo: "parar" },
        };
      }

      const { motivo, retryAfterSegundos } = evento.falha;
      const tentativa = estado.tentativa + 1;
      if (motivo === "throttled" && retryAfterSegundos !== null && retryAfterSegundos > 0) {
        return {
          estado: {
            ...estado,
            fase: "reconectando",
            motivo,
            retryAfterSegundos,
            erro: null,
            tentativa,
          },
          acao: { tipo: "aguardar", ms: retryAfterSegundos * 1000 },
        };
      }
      return {
        estado: {
          ...estado,
          fase: "reconectando",
          motivo,
          retryAfterSegundos: null,
          erro: null,
          tentativa,
        },
        acao: { tipo: "aguardar", ms: esperaDeBackoff(tentativa, aleatorio) },
      };
    }
  }
}

function ehObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function ehAssento(valor: unknown): valor is AssentoDoLobby {
  if (!ehObjeto(valor)) return false;
  return (
    typeof valor.member_id === "string" &&
    typeof valor.ready === "boolean" &&
    (valor.team === null || valor.team === 1 || valor.team === 2) &&
    typeof valor.joined_at === "string"
  );
}

function ehLobby(valor: unknown): valor is Lobby {
  if (!ehObjeto(valor)) return false;
  return (
    typeof valor.id === "string" &&
    typeof valor.community_id === "string" &&
    typeof valor.created_by === "string" &&
    typeof valor.created_at === "string" &&
    Array.isArray(valor.seats) &&
    valor.seats.every(ehAssento)
  );
}

export function interpretarEventoDoLobby(dados: string): Evento | null {
  let valor: unknown;
  try {
    valor = JSON.parse(dados);
  } catch {
    return null;
  }
  if (!ehObjeto(valor) || !Object.hasOwn(valor, "lobby")) return null;
  if (valor.lobby === null) return { tipo: "encerrado" };
  if (!ehLobby(valor.lobby)) return null;
  return { tipo: "snapshot", lobby: valor.lobby };
}

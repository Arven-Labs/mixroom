/** Formato do lobby no contrato da API (`LobbySerializer`/`SeatSerializer`). */

/** Espelha `MAX_SEATS` de `backend/apps/lobbies/rules.py` (contrato do lobby). */
export const MAX_JOGADORES_NO_LOBBY = 10;

/** Espelha `MAX_TEAM` de `rules.py`. */
export const MAX_JOGADORES_POR_TIME = 5;

/** Espelha `MIN_TO_SHUFFLE` de `rules.py`. */
export const MIN_PARA_SORTEAR = 2;

export interface AssentoDoLobby {
  member_id: string;
  ready: boolean;
  team: 1 | 2 | null;
  joined_at: string;
}

export interface Lobby {
  id: string;
  community_id: string;
  created_by: string;
  created_by_active: boolean;
  created_at: string;
  seats: AssentoDoLobby[];
}

export type ErroTerminal = "nao_encontrado" | "sessao" | "generico";

export type Motivo =
  | "throttled"
  | "cota"
  | "indisponivel"
  | "rede"
  | "servidor"
  | "outro";

export type Falha =
  | { tipo: "terminal"; codigo: ErroTerminal }
  | { tipo: "aguardar"; motivo: Motivo; retryAfterSegundos: number | null };

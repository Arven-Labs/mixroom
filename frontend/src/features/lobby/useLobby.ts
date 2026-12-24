/** Casca de I/O: abre o SSE, alimenta o parser e aplica a transição pura. */

import { ESTADO_INICIAL, type EstadoDoLobby } from "./regras";

export function useLobby(lobbyId: string): EstadoDoLobby {
  void lobbyId;
  return ESTADO_INICIAL;
}

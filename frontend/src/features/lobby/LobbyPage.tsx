/** Tela do lobby: só apresentação; o estado vem de `useLobby`. */

import { useLobby } from "./useLobby";

export function LobbyPage({ lobbyId }: { lobbyId: string }) {
  void useLobby(lobbyId);
  return (
    <main className="tela">
      <h1>Lobby</h1>
    </main>
  );
}

import { LobbyPage } from "./features/lobby/LobbyPage";

const ROTA_LOBBY =
  /^\/lobbies\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

export function lobbyIdDaRota(pathname: string): string | null {
  const achado = ROTA_LOBBY.exec(pathname);
  return achado?.[1]?.toLowerCase() ?? null;
}

export default function App() {
  const lobbyId = lobbyIdDaRota(window.location.pathname);
  if (lobbyId === null) {
    return (
      <main className="tela">
        <p className="aviso">Página não encontrada.</p>
      </main>
    );
  }
  return <LobbyPage key={lobbyId} lobbyId={lobbyId} />;
}

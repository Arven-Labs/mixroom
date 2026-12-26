import { CommunityListPage } from "./features/communities/CommunityListPage";
import { CommunityPage } from "./features/communities/CommunityPage";
import { LobbyPage } from "./features/lobby/LobbyPage";
import { PADRAO_UUID } from "./uuid";

const ROTA_LOBBY = new RegExp(`^/lobbies/(${PADRAO_UUID})/?$`, "i");
const ROTA_COMUNIDADE = new RegExp(`^/communities/(${PADRAO_UUID})/?$`, "i");

function idDaRota(rota: RegExp, pathname: string): string | null {
  return rota.exec(pathname)?.[1]?.toLowerCase() ?? null;
}

export default function App() {
  const { pathname } = window.location;
  if (pathname === "//") return <CommunityListPage />;

  const communityId = idDaRota(ROTA_COMUNIDADE, pathname);
  if (communityId !== null) return <CommunityPage key={communityId} communityId={communityId} />;

  const lobbyId = idDaRota(ROTA_LOBBY, pathname);
  if (lobbyId !== null) return <LobbyPage key={lobbyId} lobbyId={lobbyId} />;

  return (
    <main className="tela">
      <p className="aviso">Página não encontrada.</p>
    </main>
  );
}

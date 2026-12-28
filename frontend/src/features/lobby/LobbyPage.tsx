/** Tela do lobby: só apresentação; o estado vem de `useLobby`. */

import type { ErroTerminal } from "./tipos";
import { MinhaVaga } from "./MinhaVaga";
import type { EstadoDoLobby } from "./regras";
import { useLobby } from "./useLobby";

function textoDeEspera(estado: EstadoDoLobby): string {
  switch (estado.motivo) {
    case "throttled":
      return estado.retryAfterSegundos !== null
        ? `Muitas tentativas de conexão. Nova tentativa em ${estado.retryAfterSegundos} s.`
        : "Muitas tentativas de conexão. Tentando de novo…";
    case "cota":
      return "Limite de transmissões abertas atingido. Nova tentativa em breve.";
    case "indisponivel":
      return "Tempo real indisponível no servidor. Tentando de novo…";
    case "rede":
      return "Sem conexão com o servidor. Tentando de novo…";
    case "servidor":
      return "Erro no servidor. Tentando de novo…";
    case "outro":
      return "Não foi possível conectar ao lobby. Tentando de novo…";
    case null:
      return "Conexão interrompida. Reconectando…";
  }
}

function textoDeStatus(estado: EstadoDoLobby): string | null {
  if (estado.fase === "conectando") return "Conectando ao lobby…";
  if (estado.fase === "reconectando") return textoDeEspera(estado);
  return null;
}

function textoDeErro(erro: ErroTerminal | null): string {
  if (erro === "nao_encontrado") {
    return "Lobby não encontrado ou você não é membro da comunidade.";
  }
  if (erro === "sessao") return "Sessão não ativa. Entre novamente.";
  return "Não foi possível carregar o lobby.";
}

function Conteudo({ lobbyId, estado }: { lobbyId: string; estado: EstadoDoLobby }) {
  if (estado.fase === "encerrado") {
    return (
      <p role="status" className="aviso">
        Lobby encerrado.
      </p>
    );
  }

  if (estado.fase === "erro") {
    return (
      <p role="alert" className="aviso">
        {textoDeErro(estado.erro)}
      </p>
    );
  }

  const status = textoDeStatus(estado);
  return (
    <>
      <header className="cabecalho">
        <h1>Lobby</h1>
        {status !== null ? (
          <p role="status" aria-live="polite" className="status">
            {status}
          </p>
        ) : null}
      </header>
      {estado.lobby !== null ? (
        <MinhaVaga
          key={estado.lobby.community_id}
          lobbyId={lobbyId}
          lobby={estado.lobby}
          conectado={estado.fase === "aberto"}
        />
      ) : null}
    </>
  );
}

export function LobbyPage({ lobbyId }: { lobbyId: string }) {
  const estado = useLobby(lobbyId);
  return (
    <main className="tela">
      <nav className="voltar">
        <a href="/">Minhas comunidades</a>
      </nav>
      <Conteudo lobbyId={lobbyId} estado={estado} />
    </main>
  );
}

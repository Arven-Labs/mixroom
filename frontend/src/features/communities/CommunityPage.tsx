import { useCallback, useEffect, useRef, useState } from "react";

import { carregarComunidade, type Comunidade } from "../../api/communities";
import { abrirLobby, type ResultadoDeAbertura } from "../../api/lobbyActions";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";
import { useCarga } from "./useCarga";

const AVISOS_DE_ABERTURA = {
  falha: "Não foi possível confirmar. Tente de novo.",
  limite: "Muitas tentativas. Espere um minuto e tente de novo.",
};

/** `aoMudar` recarrega a página quando o servidor diz que ela está velha. */
function AbrirLobby({ communityId, aoMudar }: { communityId: string; aoMudar: () => void }) {
  const [emVoo, setEmVoo] = useState(false);
  const [semSessao, setSemSessao] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  const abrir = async () => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    setAviso(null);

    let resultado: ResultadoDeAbertura;
    try {
      resultado = await abrirLobby(communityId, controlador.signal);
    } catch {
      return; // só rejeita quando o componente saiu da tela
    }
    if (controlador.signal.aborted) return;
    // Também no sucesso: o "voltar" do navegador pode restaurar esta tela como está.
    setEmVoo(false);

    if (resultado.tipo === "ok") window.location.assign(`/lobbies/${resultado.lobbyId}`);
    else if (resultado.tipo === "sessao") setSemSessao(true);
    else if (resultado.tipo === "ja_aberto" || resultado.tipo === "nao_encontrado") aoMudar();
    else setAviso(AVISOS_DE_ABERTURA[resultado.tipo]);
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} />;

  return (
    <>
      {aviso !== null ? <Aviso texto={aviso} /> : null}
      <button type="button" className="botao" disabled={emVoo} onClick={() => void abrir()}>
        Abrir lobby
      </button>
    </>
  );
}

function Detalhe({
  communityId,
  comunidade,
  aoMudar,
}: {
  communityId: string;
  comunidade: Comunidade;
  aoMudar: () => void;
}) {
  return (
    <>
      <header className="cabecalho">
        <h1>{comunidade.name}</h1>
      </header>
      {comunidade.lobbyId !== null ? (
        <p className="lobby-aberto">
          <a className="botao" href={`/lobbies/${comunidade.lobbyId}`}>
            Ver lobby aberto
          </a>
        </p>
      ) : (
        <>
          <p className="vazio">Nenhum lobby aberto no momento.</p>
          <AbrirLobby communityId={communityId} aoMudar={aoMudar} />
        </>
      )}
      {comunidade.lobbyId !== null ? (
        <AbrirLobby communityId={communityId} aoMudar={aoMudar} />
      ) : null}
      <h2>Membros</h2>
      <ul className="lista">
        {comunidade.members.map((membro, indice) => (
          <li key={membro.member_id} className="lista__item">
            <span className="assento__nome">Membro {indice + 1}</span>
            {membro.role === "owner" ? <span className="assento__marca">Responsável</span> : null}
            {membro.member_id === comunidade.member_id ? (
              <span className="assento__marca">Você</span>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

function Conteudo({
  communityId,
  aoTentarDeNovo,
}: {
  communityId: string;
  aoTentarDeNovo: () => void;
}) {
  const carregar = useCallback(
    (signal: AbortSignal) => carregarComunidade(communityId, signal),
    [communityId],
  );
  const resultado = useCarga(carregar);

  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (resultado.tipo === "nao_encontrado") {
    return <Aviso texto="Comunidade não encontrada ou você não é membro." />;
  }
  if (resultado.tipo === "falha") {
    return (
      <Aviso texto="Não foi possível carregar a comunidade." aoTentarDeNovo={aoTentarDeNovo} />
    );
  }
  return (
    <Detalhe
      communityId={communityId}
      comunidade={resultado.comunidade}
      aoMudar={aoTentarDeNovo}
    />
  );
}

export function CommunityPage({ communityId }: { communityId: string }) {
  const [tentativa, setTentativa] = useState(0);
  return (
    <main className="tela">
      <nav className="voltar">
        <a href="/">Minhas comunidades</a>
      </nav>
      <Conteudo
        key={tentativa}
        communityId={communityId}
        aoTentarDeNovo={() => setTentativa((atual) => atual + 1)}
      />
    </main>
  );
}

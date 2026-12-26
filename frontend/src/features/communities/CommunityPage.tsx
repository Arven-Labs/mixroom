import { useCallback, useState } from "react";

import { carregarComunidade, type Comunidade } from "../../api/communities";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";
import { useCarga } from "./useCarga";

function Detalhe({ comunidade }: { comunidade: Comunidade }) {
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
        <p className="vazio">Nenhum lobby aberto no momento.</p>
      )}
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
    return <Aviso texto="Comunidade não encontrada ou você não é membro." aoTentarDeNovo={aoTentarDeNovo} />;
  }
  if (resultado.tipo === "falha") {
    return (
      <Aviso texto="Não foi possível carregar a comunidade." aoTentarDeNovo={aoTentarDeNovo} />
    );
  }
  return <Detalhe comunidade={resultado.comunidade} />;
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

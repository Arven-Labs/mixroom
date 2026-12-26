import { useState } from "react";

import { listarComunidades, type ResumoDeComunidade } from "../../api/communities";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";
import { useCarga } from "./useCarga";

function Lista({ comunidades }: { comunidades: ResumoDeComunidade[] }) {
  if (comunidades.length === 0) {
    return <p className="vazio">Você ainda não participa de nenhuma comunidade.</p>;
  }
  return (
    <ul className="lista">
      {comunidades.map((comunidade) => (
        <li key={comunidade.id}>
          <a className="lista__item lista__link" href={`/communities/${comunidade.id}`}>
            {comunidade.name}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Conteudo({ aoTentarDeNovo }: { aoTentarDeNovo: () => void }) {
  const resultado = useCarga(listarComunidades);

  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} aoTentarDeNovo={aoTentarDeNovo} />;
  if (resultado.tipo === "falha") {
    return (
      <Aviso texto="Não foi possível carregar as comunidades." aoTentarDeNovo={aoTentarDeNovo} />
    );
  }
  return <Lista comunidades={resultado.comunidades} />;
}

export function CommunityListPage() {
  const [tentativa, setTentativa] = useState(0);
  return (
    <main className="tela">
      <header className="cabecalho">
        <h1>Minhas comunidades</h1>
      </header>
      <Conteudo key={tentativa} aoTentarDeNovo={() => setTentativa((atual) => atual + 1)} />
    </main>
  );
}

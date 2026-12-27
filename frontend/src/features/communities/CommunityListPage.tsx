import { useEffect, useState, type ReactNode } from "react";

import { listarComunidades, type ResumoDeComunidade } from "../../api/communities";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";
import { CriarComunidade, type AvisoDeCriacao } from "./CriarComunidade";
import { EntrarComConvite, useResgate } from "./EntrarComConvite";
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

/** `formulario` só aparece com a lista carregada. */
function Conteudo({
  aoTentarDeNovo,
  formulario,
}: {
  aoTentarDeNovo: () => void;
  formulario: ReactNode;
}) {
  const resultado = useCarga(listarComunidades);

  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (resultado.tipo === "falha") {
    return (
      <Aviso texto="Não foi possível carregar as comunidades." aoTentarDeNovo={aoTentarDeNovo} />
    );
  }
  return (
    <>
      <Lista comunidades={resultado.comunidades} />
      {formulario}
    </>
  );
}

export function CommunityListPage() {
  const [tentativa, setTentativa] = useState(0);
  // Fora de `Conteudo`, que a `key` remonta: o nome e o aviso sobrevivem à recarga.
  const [nome, setNome] = useState("");
  const [aviso, setAviso] = useState<AvisoDeCriacao | null>(null);
  const resgate = useResgate();
  const recarregar = () => setTentativa((atual) => atual + 1);

  // O "voltar" pode restaurar a página da memória, com a lista de antes de criar: quem não vê a
  // comunidade nova tende a criar outra, e não há como apagar.
  useEffect(() => {
    const aoRestaurar = (evento: PageTransitionEvent) => {
      if (evento.persisted) setTentativa((atual) => atual + 1);
    };
    window.addEventListener("pageshow", aoRestaurar);
    return () => window.removeEventListener("pageshow", aoRestaurar);
  }, []);

  return (
    <main className="tela">
      <header className="cabecalho">
        <h1>Minhas comunidades</h1>
      </header>
      <Conteudo
        key={tentativa}
        aoTentarDeNovo={recarregar}
        formulario={
          <>
            <CriarComunidade
              nome={nome}
              aoMudarNome={setNome}
              aviso={aviso}
              aoAvisar={setAviso}
              aoRecarregar={recarregar}
            />
            <EntrarComConvite resgate={resgate} />
          </>
        }
      />
    </main>
  );
}

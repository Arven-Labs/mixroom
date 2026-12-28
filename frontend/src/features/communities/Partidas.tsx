/** Partidas na página da comunidade: a em andamento no alto e o histórico no fim. */

import { useCallback, useEffect, useId, useState } from "react";

import type { Membro } from "../../api/communities";
import { carregarPartidas, type Partida, type ResultadoDePartidas } from "../../api/matches";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";

/** `null` enquanto carrega, inclusive depois de `tentarDeNovo`. */
export function usePartidas(communityId: string) {
  const [tentativa, setTentativa] = useState(0);
  const [resposta, setResposta] = useState<{
    tentativa: number;
    resultado: ResultadoDePartidas;
  } | null>(null);

  useEffect(() => {
    const controlador = new AbortController();
    const guardar = (resultado: ResultadoDePartidas) => {
      if (!controlador.signal.aborted) setResposta({ tentativa, resultado });
    };
    carregarPartidas(communityId, controlador.signal).then(guardar, () =>
      guardar({ tipo: "falha" }),
    );
    return () => controlador.abort();
  }, [communityId, tentativa]);

  const tentarDeNovo = useCallback(() => setTentativa((atual) => atual + 1), []);
  const resultado = resposta?.tentativa === tentativa ? resposta.resultado : null;
  return { resultado, tentarDeNovo };
}

const doisDigitos = (numero: number) => String(numero).padStart(2, "0");

function quando(data: Date): string {
  const dia = `${doisDigitos(data.getDate())}/${doisDigitos(data.getMonth() + 1)}`;
  const hora = `${doisDigitos(data.getHours())}:${doisDigitos(data.getMinutes())}`;
  return `${dia}/${data.getFullYear()} às ${hora}`;
}

/** O número é o da lista de membros desta carga; quem saiu vai para o fim. */
function time(partida: Partida, numero: 1 | 2, membros: Membro[]): string {
  const posicoes = partida.jogadores
    .filter((jogador) => jogador.team === numero)
    .map((jogador) => membros.findIndex((membro) => membro.member_id === jogador.member_id))
    .map((indice) => (indice === -1 ? Infinity : indice + 1))
    .sort((a, b) => a - b);
  const nomes = posicoes.map((posicao) =>
    posicao === Infinity ? "Ex-membro" : `Membro ${posicao}`,
  );
  return `Time ${numero}: ${nomes.join(", ")}`;
}

function Times({ partida, membros }: { partida: Partida; membros: Membro[] }) {
  return (
    <>
      <p className="partida__time">{time(partida, 1, membros)}</p>
      <p className="partida__time">{time(partida, 2, membros)}</p>
    </>
  );
}

interface Props {
  resultado: ResultadoDePartidas | null;
  membros: Membro[];
}

export function PartidaEmAndamento({ resultado, membros }: Props) {
  const titulo = useId();
  if (resultado?.tipo !== "ok") return null;
  const aberta = resultado.partidas.find((partida) => partida.placar === null);
  if (aberta === undefined) return null;
  return (
    <section className="partida" aria-labelledby={titulo}>
      <h2 id={titulo}>Em andamento</h2>
      <p className="assento__nome">{quando(aberta.comecouEm)}</p>
      <Times partida={aberta} membros={membros} />
    </section>
  );
}

export function Historico({
  resultado,
  membros,
  aoTentarDeNovo,
}: Props & { aoTentarDeNovo: () => void }) {
  const titulo = useId();
  return (
    <section aria-labelledby={titulo}>
      <h2 id={titulo}>Partidas</h2>
      <Lista resultado={resultado} membros={membros} aoTentarDeNovo={aoTentarDeNovo} />
    </section>
  );
}

function Lista({ resultado, membros, aoTentarDeNovo }: Props & { aoTentarDeNovo: () => void }) {
  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (resultado.tipo === "falha") {
    return <Aviso texto="Não foi possível carregar as partidas." aoTentarDeNovo={aoTentarDeNovo} />;
  }
  const encerradas = resultado.partidas.flatMap((partida) =>
    partida.placar === null ? [] : [{ partida, placar: partida.placar }],
  );
  return (
    <>
      {encerradas.length === 0 ? (
        <p className="vazio">Nenhuma partida encerrada ainda.</p>
      ) : (
        <ul className="lista">
          {encerradas.map(({ partida, placar }) => (
            <li key={partida.id} className="lista__item partida__item">
              <p className="assento__nome">{quando(partida.comecouEm)}</p>
              <p className="partida__placar">
                {placar.time1} x {placar.time2} · {placar.mapa}
              </p>
              <Times partida={partida} membros={membros} />
            </li>
          ))}
        </ul>
      )}
      {resultado.cortada ? <p className="vazio">Mostrando as 50 mais recentes.</p> : null}
    </>
  );
}

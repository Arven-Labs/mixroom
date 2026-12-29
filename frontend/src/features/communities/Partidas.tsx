/** Partidas na página da comunidade: a em andamento no alto e o histórico no fim. */

import { type ReactNode, useId } from "react";

import type { Membro } from "../../api/communities";
import type { Partida, Placar, ResultadoDePartidas } from "../../api/matches";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";

const doisDigitos = (numero: number) => String(numero).padStart(2, "0");

export function quando(data: Date): string {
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

/** A falha da carga também aparece aqui: é o alto da página, onde chega quem iniciou. */
export function PartidaEmAndamento({
  resultado,
  membros,
  aoTentarDeNovo,
  bloqueado,
  acoes,
}: Props & {
  aoTentarDeNovo: () => void;
  bloqueado: boolean;
  /** O que a pessoa pode fazer com a partida aberta. */
  acoes: (partida: Partida) => ReactNode;
}) {
  const titulo = useId();
  if (resultado?.tipo === "falha") {
    return (
      <Aviso
        texto="Não foi possível carregar as partidas."
        aoTentarDeNovo={aoTentarDeNovo}
        bloqueado={bloqueado}
      />
    );
  }
  if (resultado?.tipo !== "ok") return null;
  const aberta = resultado.partidas.find((partida) => partida.placar === null);
  if (aberta === undefined) return null;
  return (
    <section className="partida" aria-labelledby={titulo}>
      <h2 id={titulo}>Em andamento</h2>
      <p className="assento__nome">{quando(aberta.comecouEm)}</p>
      <Times partida={aberta} membros={membros} />
      {acoes(aberta)}
    </section>
  );
}

/** Some na falha: o aviso fica no alto. */
export function Historico({
  resultado,
  membros,
  acoes,
  limpar,
}: Props & { acoes: AcoesDaEncerrada; limpar?: ReactNode }) {
  const titulo = useId();
  if (resultado?.tipo === "falha") return null;
  return (
    <section aria-labelledby={titulo}>
      <h2 id={titulo}>Partidas</h2>
      <Lista resultado={resultado} membros={membros} acoes={acoes} limpar={limpar} />
    </section>
  );
}

type Vinda = Exclude<ResultadoDePartidas, { tipo: "falha" }> | null;

/** O que a pessoa pode fazer com uma partida encerrada; `idDaData` é o elemento com a data dela. */
type AcoesDaEncerrada = (partida: Partida, placar: Placar, idDaData: string) => ReactNode;

function Lista({
  resultado,
  membros,
  acoes,
  limpar,
}: {
  resultado: Vinda;
  membros: Membro[];
  acoes: AcoesDaEncerrada;
  limpar?: ReactNode;
}) {
  const prefixo = useId();
  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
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
              <p id={`${prefixo}-${partida.id}`} className="assento__nome">
                {quando(partida.comecouEm)}
              </p>
              <p className="partida__placar">
                {placar.time1} x {placar.time2} · {placar.mapa}
              </p>
              <Times partida={partida} membros={membros} />
              {acoes(partida, placar, `${prefixo}-${partida.id}`)}
            </li>
          ))}
        </ul>
      )}
      {resultado.cortada ? <p className="vazio">Mostrando as 50 mais recentes.</p> : null}
      {encerradas.length > 0 && !resultado.cortada ? limpar : null}
    </>
  );
}

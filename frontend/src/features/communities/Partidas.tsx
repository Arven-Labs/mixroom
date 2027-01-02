/** Partidas na página da comunidade: a em andamento no alto e o histórico no fim. */

import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import type { Membro } from "../../api/communities";
import { carregarMaisPartidas, type Partida, type Placar, type ResultadoDePartidas } from "../../api/matches";
import { idDaSecao } from "../focoNaSecao";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";

const doisDigitos = (numero: number) => String(numero).padStart(2, "0");

export function quando(data: Date): string {
  const dia = `${doisDigitos(data.getDate())}/${doisDigitos(data.getMonth() + 1)}`;
  const hora = `${doisDigitos(data.getHours())}:${doisDigitos(data.getMinutes())}`;
  return `${dia}/${data.getFullYear()} às ${hora}`;
}

/** Com segundos: distingue linhas que a lista mostra uma ao lado da outra (membros, banidos). */
export function quandoComSegundos(data: Date): string {
  return `${quando(data)}:${doisDigitos(data.getSeconds())}`;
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
  communityId,
  resultado,
  membros,
  acoes,
  limpar,
}: Props & { communityId: string; acoes: AcoesDaEncerrada; limpar?: ReactNode }) {
  const titulo = idDaSecao("partidas");
  if (resultado?.tipo === "falha") return null;
  return (
    <section aria-labelledby={titulo}>
      <h2 id={titulo} tabIndex={-1}>
        Partidas
      </h2>
      <Lista
        communityId={communityId}
        resultado={resultado}
        membros={membros}
        acoes={acoes}
        limpar={limpar}
      />
    </section>
  );
}

type Vinda = Exclude<ResultadoDePartidas, { tipo: "falha" }> | null;

/** O que a pessoa pode fazer com uma partida encerrada; `idDaData` é o elemento com a data dela. */
type AcoesDaEncerrada = (partida: Partida, placar: Placar, idDaData: string) => ReactNode;

function Lista({
  communityId,
  resultado,
  membros,
  acoes,
  limpar,
}: {
  communityId: string;
  resultado: Vinda;
  membros: Membro[];
  acoes: AcoesDaEncerrada;
  limpar?: ReactNode;
}) {
  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  return (
    <ListaComMais
      communityId={communityId}
      inicial={resultado}
      membros={membros}
      acoes={acoes}
      limpar={limpar}
    />
  );
}

type EstadoDeMais = "ocioso" | "carregando" | "falha" | "sessao";

function ListaComMais({
  communityId,
  inicial,
  membros,
  acoes,
  limpar,
}: {
  communityId: string;
  inicial: Extract<ResultadoDePartidas, { tipo: "ok" }>;
  membros: Membro[];
  acoes: AcoesDaEncerrada;
  limpar?: ReactNode;
}) {
  const prefixo = useId();
  const [extras, setExtras] = useState<Partida[]>([]);
  const [cursor, setCursor] = useState<string | null>(inicial.proximoCursor);
  const [estado, setEstado] = useState<EstadoDeMais>("ocioso");
  const pedidoEmVoo = useRef<AbortController | null>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const [focarAviso, setFocarAviso] = useState(false);
  /** A primeira partida da última carga que levou o foco. */
  const [primeiraNova, setPrimeiraNova] = useState<string | null>(null);
  const itemNovo = useRef<HTMLLIElement>(null);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  // Sem rolar: mesma escolha do foco depois de salvar um resultado.
  useEffect(() => {
    if (primeiraNova !== null) itemNovo.current?.focus({ preventScroll: true });
  }, [primeiraNova]);

  const carregarMais = () => {
    if (cursor === null || pedidoEmVoo.current !== null) return;
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    // Um leitor de tela pode acionar o botão sem levar o foco até ele.
    const focoNoPedido = document.activeElement;
    setEstado("carregando");
    void carregarMaisPartidas(communityId, cursor, controlador.signal).then(
      (resultado) => {
        if (controlador.signal.aborted) return;
        pedidoEmVoo.current = null;
        // O resultado só toma o foco de quem não o levou a outro lugar durante a carga.
        const foco = document.activeElement;
        const livre = [null, document.body, botao.current, focoNoPedido].includes(foco);
        setFocarAviso(livre);
        if (resultado.tipo === "ok") {
          const nova = resultado.partidas.find((partida) => partida.placar !== null);
          if (livre && nova !== undefined) setPrimeiraNova(nova.id);
          setExtras((atuais) => [...atuais, ...resultado.partidas]);
          setCursor(resultado.proximoCursor);
          setEstado("ocioso");
        } else if (resultado.tipo === "sessao") {
          setEstado("sessao");
        } else {
          setEstado("falha");
        }
      },
      () => {
        // Só rejeita quando a tela sai (aborto); nada a mostrar.
      },
    );
  };

  const encerradas = [...inicial.partidas, ...extras].flatMap((partida) =>
    partida.placar === null ? [] : [{ partida, placar: partida.placar }],
  );

  const controle =
    estado === "falha" ? (
      <Aviso
        texto="Não foi possível carregar as partidas mais antigas."
        aoTentarDeNovo={carregarMais}
        focar={focarAviso}
      />
    ) : estado === "sessao" ? (
      <Aviso texto={SESSAO_INATIVA} focar={focarAviso} />
    ) : cursor === null ? null : (
      <button
        ref={botao}
        type="button"
        className="botao"
        disabled={estado === "carregando"}
        onClick={carregarMais}
      >
        {estado === "carregando" ? "Carregando…" : "Ver mais antigas"}
      </button>
    );

  return (
    <>
      {encerradas.length === 0 ? (
        <p className="vazio">Nenhuma partida encerrada ainda.</p>
      ) : (
        <ul className="lista">
          {encerradas.map(({ partida, placar }) => (
            <li
              key={partida.id}
              ref={partida.id === primeiraNova ? itemNovo : undefined}
              tabIndex={partida.id === primeiraNova ? -1 : undefined}
              className="lista__item partida__item"
            >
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
      {controle}
      {encerradas.length > 0 ? limpar : null}
    </>
  );
}

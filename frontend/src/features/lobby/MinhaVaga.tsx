/**
 * Minhas ações no lobby e o quadro, com os botões de mover para quem manda nele. O estado
 * mostrado é sempre o do snapshot, nunca o da resposta.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { carregarMeuMembro } from "../../api/communities";
import {
  encerrarLobby,
  entrarNoLobby,
  marcarPronto,
  moverJogador,
  sairDoLobby,
  sortearTimes,
  trocarJogadores,
  type ResultadoDeAcao,
} from "../../api/lobbyActions";
import { iniciarPartida, type ResultadoDeInicio } from "../../api/matches";
import { Aviso, SESSAO_INATIVA } from "../communities/Avisos";
import { useCarga } from "../communities/useCarga";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Quadro, type AssentoNumerado } from "./Quadro";
import {
  MAX_JOGADORES_NO_LOBBY,
  MAX_JOGADORES_POR_TIME,
  MIN_PARA_SORTEAR,
  type AssentoDoLobby,
  type Lobby,
} from "./tipos";

interface Props {
  lobbyId: string;
  lobby: Lobby;
  conectado: boolean;
}

/** O que o snapshot diz de mim; é o que uma ação tenta mudar. */
type Situacao = "pronto" | "aguardando" | "fora" | "cheio";

function situacaoDe(lobby: Lobby, memberId: string): Situacao {
  const assento = lobby.seats.find((candidato) => candidato.member_id === memberId);
  if (assento !== undefined) return assento.ready ? "pronto" : "aguardando";
  return lobby.seats.length >= MAX_JOGADORES_NO_LOBBY ? "cheio" : "fora";
}

const FALTA_TIME = "Cada time precisa de pelo menos um jogador.";

type Time = AssentoDoLobby["team"];

const DESTINOS: { time: Time; nome: string }[] = [
  { time: 1, nome: "Time 1" },
  { time: 2, nome: "Time 2" },
  { time: null, nome: "Sem time" },
];

function timeCheio(lobby: Lobby, time: Time): boolean {
  if (time === null) return false;
  return lobby.seats.filter((assento) => assento.team === time).length >= MAX_JOGADORES_POR_TIME;
}

type Movimento = { mover: string; para: Time };
type Troca = { trocar: { mover: string; alvo: string; de: 1 | 2; para: 1 | 2 } };
type TrocaEmCurso = { mover: string; destino: 1 | 2 };
type CandidatoDaTroca = { assento: AssentoDoLobby; numero: number };

function chaveDaEscolha(mover: string, destino: 1 | 2): string {
  return `troca-${mover}-${destino}`;
}

function escolhaDeTroca(
  lobby: Lobby,
  troca: TrocaEmCurso,
): { numero: number; de: 1 | 2; candidatos: CandidatoDaTroca[] } | null {
  const indice = lobby.seats.findIndex((candidato) => candidato.member_id === troca.mover);
  const assento = indice < 0 ? undefined : lobby.seats[indice];
  if (assento === undefined) return null;
  const de = assento.team;
  if (de === null || de === troca.destino || !timeCheio(lobby, troca.destino)) return null;
  const candidatos = lobby.seats
    .map((outro, posicao) => ({ assento: outro, numero: posicao + 1 }))
    .filter(({ assento: outro }) => outro.team === troca.destino);
  return { numero: indice + 1, de, candidatos };
}

/**
 * O que um clique pede: os dois valores do meu "pronto", entrar, sair, sortear, iniciar,
 * encerrar, mover alguém de time ou trocar duas pessoas.
 */
type Pedido =
  | "pronto"
  | "aguardando"
  | "entrar"
  | "sair"
  | "sortear"
  | "iniciar"
  | "encerrar"
  | Movimento
  | Troca;

/** A partida pede pelo menos um jogador em cada time. */
function faltaTime(lobby: Lobby): boolean {
  return ![1, 2].every((time) => lobby.seats.some((assento) => assento.team === time));
}

/** O snapshot já não deixa nada a confirmar. Outra mudança minha não conta. */
function atendido(pedido: Pedido, situacao: Situacao, lobby: Lobby): boolean {
  if (typeof pedido === "object") {
    if ("trocar" in pedido) {
      const { mover, alvo, de, para } = pedido.trocar;
      const um = lobby.seats.find((candidato) => candidato.member_id === mover);
      const dois = lobby.seats.find((candidato) => candidato.member_id === alvo);
      // Sem os dois, com qualquer um fora do lugar de antes ou com o destino menos que
      // cheio, repetir não é o que se quer.
      return (
        um === undefined ||
        dois === undefined ||
        um.team !== de ||
        dois.team !== para ||
        !timeCheio(lobby, para)
      );
    }
    // Também não há o que repetir se o jogador saiu ou se o destino encheu.
    const assento = lobby.seats.find((candidato) => candidato.member_id === pedido.mover);
    return assento === undefined || assento.team === pedido.para || timeCheio(lobby, pedido.para);
  }
  // Nenhum snapshot atende: o lobby encerrado tira a tela inteira, e times novos não provam
  // que foi o meu sorteio.
  if (pedido === "encerrar" || pedido === "sortear") return false;
  // Sem os dois times o botão fica apagado com o motivo: não há o que repetir.
  if (pedido === "iniciar") return faltaTime(lobby);
  const sentado = situacao === "pronto" || situacao === "aguardando";
  if (pedido === "entrar") return sentado || situacao === "cheio";
  if (pedido === "sair") return !sentado;
  return !sentado || situacao === pedido;
}

// Não desmonta quando o meu assento aparece ou some: o pedido em voo sobrevive ao snapshot.
function Acoes({
  lobbyId,
  lobby,
  conectado,
  memberId,
  dono,
}: Props & { memberId: string; dono: boolean }) {
  const [emVoo, setEmVoo] = useState(false);
  const [confirmando, setConfirmando] = useState<"iniciar" | "encerrar" | null>(null);
  const [troca, setTroca] = useState<TrocaEmCurso | null>(null);
  const foco = useFocoNaConfirmacao(
    confirmando ?? (troca === null ? null : chaveDaEscolha(troca.mover, troca.destino)),
  );
  const [semSessao, setSemSessao] = useState(false);
  // O pedido de um clique que falhou.
  const [semConfirmacao, setSemConfirmacao] = useState<Pedido | null>(null);
  // O servidor disse que a comunidade já tem uma partida. O snapshot não traz partidas.
  const [jaHaPartida, setJaHaPartida] = useState(false);
  // A falha do início foi a de time sem ninguém.
  const [semTimes, setSemTimes] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);
  const situacao = situacaoDe(lobby, memberId);
  // O id já passou por `ehUuid` em `carregarMeuMembro`: sem isso estas ações não existem.
  const comunidade = `/communities/${lobby.community_id}`;

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  // O snapshot atende o pedido (antes ou depois do erro): o aviso é descartado de vez.
  if (semConfirmacao !== null && atendido(semConfirmacao, situacao, lobby)) {
    setSemConfirmacao(null);
  }
  // Um time esvaziou com a confirmação aberta: ela fecha e não volta sozinha.
  if (confirmando === "iniciar" && faltaTime(lobby)) foco.fechar(() => setConfirmando(null));
  // A escolha da troca perdeu o sentido: fecha e devolve o foco ao gatilho, se ainda existir.
  const escolha = troca === null ? null : escolhaDeTroca(lobby, troca);
  if (troca !== null && escolha === null) foco.fechar(() => setTroca(null));

  const limparAvisos = () => {
    setSemConfirmacao(null);
    setJaHaPartida(false);
    setSemTimes(false);
  };

  const agir = async (
    pedido: Pedido,
    pedir: (sinal: AbortSignal) => Promise<ResultadoDeAcao | ResultadoDeInicio>,
  ) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    limparAvisos();
    setConfirmando(null);
    setTroca(null);

    let resultado: ResultadoDeAcao | ResultadoDeInicio;
    try {
      resultado = await pedir(controlador.signal);
    } catch {
      return; // só rejeita quando o componente saiu da tela
    }
    if (controlador.signal.aborted) return;
    // Também no sucesso: o "voltar" do navegador pode restaurar esta tela como está.
    setEmVoo(false);
    if (resultado.tipo === "sessao") setSemSessao(true);
    else if (resultado.tipo === "em_andamento") setJaHaPartida(true);
    else if (resultado.tipo !== "ok") {
      setSemTimes(resultado.tipo === "sem_times");
      setSemConfirmacao(pedido);
    } else if (pedido === "iniciar") window.location.assign(comunidade);
  };

  const abrirConfirmacao = (qual: "iniciar" | "encerrar") => {
    limparAvisos();
    setConfirmando(qual);
    setTroca(null);
  };

  const abrirTroca = (mover: string, destino: 1 | 2) => {
    limparAvisos();
    setConfirmando(null);
    setTroca({ mover, destino });
  };

  if (semSessao) {
    return (
      <>
        <Aviso texto={SESSAO_INATIVA} focar />
        <Quadro lobby={lobby} />
      </>
    );
  }

  const desabilitado = emVoo || !conectado;
  const sentado = situacao === "pronto" || situacao === "aguardando";
  const mando = dono || (lobby.created_by === memberId && lobby.created_by_active);
  const faltaGente = lobby.seats.length < MIN_PARA_SORTEAR;
  const avisoDeFalha =
    semConfirmacao !== null ? (
      <Aviso texto={semTimes ? FALTA_TIME : "Não foi possível confirmar. Tente de novo."} />
    ) : null;
  const falhouMover = typeof semConfirmacao === "object" && semConfirmacao !== null;
  const pedidoDeTroca = troca !== null && escolha !== null ? { troca, escolha } : null;

  const botoesDeMover = (assento: AssentoNumerado) => (
    <div className="assento__mover" tabIndex={-1}>
      {DESTINOS.filter(({ time }) => time !== assento.team).map(({ time, nome }) => {
        const cheio = time === 1 || time === 2 ? timeCheio(lobby, time) : false;
        const trocavel = cheio && assento.team !== null;
        return (
          <button
            key={nome}
            {...(time === 1 || time === 2
              ? { id: foco.idDoGatilho(chaveDaEscolha(assento.member_id, time)) }
              : {})}
            type="button"
            className="botao"
            aria-label={`Mover Jogador ${assento.numero} para ${nome}`}
            disabled={desabilitado || (cheio && !trocavel)}
            onClick={(evento) => {
              // O cartão sai da coluna e outro sobe para o lugar: o 2º clique de um clique
              // duplo cairia nele.
              if (evento.detail > 1) return;
              if (trocavel && (time === 1 || time === 2)) {
                abrirTroca(assento.member_id, time);
                return;
              }
              void agir({ mover: assento.member_id, para: time }, (sinal) =>
                moverJogador(lobbyId, assento.member_id, time, sinal),
              );
            }}
          >
            {nome}
          </button>
        );
      })}
    </div>
  );

  return (
    <>
      <div className="acoes">
        {sentado ? (
          <>
            <button
              key="pronto"
              type="button"
              className="botao"
              disabled={desabilitado}
              onClick={() =>
                void agir(situacao === "pronto" ? "aguardando" : "pronto", (sinal) =>
                  marcarPronto(lobbyId, situacao !== "pronto", sinal),
                )
              }
            >
              {situacao === "pronto" ? "Cancelar pronto" : "Estou pronto"}
            </button>
            <button
              key="sair"
              type="button"
              className="botao"
              disabled={desabilitado}
              onClick={() => void agir("sair", (sinal) => sairDoLobby(lobbyId, sinal))}
            >
              Sair do lobby
            </button>
            {lobby.seats.length === 1 ? (
              <p className="vazio">Se você sair, o lobby será encerrado.</p>
            ) : null}
          </>
        ) : null}
        {situacao === "fora" ? (
          <button
            key="entrar"
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={() => void agir("entrar", (sinal) => entrarNoLobby(lobbyId, sinal))}
          >
            Entrar no lobby
          </button>
        ) : null}
        {situacao === "cheio" ? <p className="vazio">Lobby cheio.</p> : null}
      </div>
      {mando ? (
        <div className="acoes">
          <button
            type="button"
            className="botao"
            disabled={desabilitado || faltaGente}
            onClick={() => void agir("sortear", (sinal) => sortearTimes(lobbyId, sinal))}
          >
            Sortear times
          </button>
          {faltaGente ? (
            <p className="vazio">O sorteio precisa de {MIN_PARA_SORTEAR} jogadores.</p>
          ) : null}
        </div>
      ) : null}
      {mando ? (
        <div className="acoes" tabIndex={-1}>
          {confirmando === "iniciar" ? (
            <>
              <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
                Os times são gravados como estão agora.
              </p>
              <button
                key="confirmar"
                type="button"
                className="botao"
                disabled={desabilitado}
                aria-describedby={foco.idFrase}
                onClick={(evento) => {
                  // O 2º clique de um clique duplo em "Iniciar partida" poderia cair aqui.
                  if (evento.detail > 1) return;
                  foco.fechar(() => void agir("iniciar", (sinal) => iniciarPartida(lobbyId, sinal)));
                }}
              >
                Confirmar início
              </button>
              <button
                key="cancelar"
                type="button"
                className="botao"
                aria-describedby={foco.idFrase}
                onClick={() => foco.fechar(() => setConfirmando(null))}
              >
                Cancelar
              </button>
            </>
          ) : (
            <>
              <button
                key="iniciar"
                id={foco.idDoGatilho("iniciar")}
                type="button"
                className="botao"
                disabled={desabilitado || faltaTime(lobby)}
                onClick={() => abrirConfirmacao("iniciar")}
              >
                Iniciar partida
              </button>
              {faltaTime(lobby) ? <p className="vazio">{FALTA_TIME}</p> : null}
            </>
          )}
        </div>
      ) : null}
      {mando ? (
        <div className="acoes" tabIndex={-1}>
          {confirmando === "encerrar" ? (
            <>
              <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
                Encerrar apaga o lobby para todos.
              </p>
              <button
                key="confirmar"
                type="button"
                className="botao"
                disabled={desabilitado}
                aria-describedby={foco.idFrase}
                onClick={(evento) => {
                  // "Confirmar" cobre a borda de baixo do "Encerrar lobby": o 2º clique de um
                  // clique duplo cairia aqui. `detail` é 1 num clique e 0 pelo teclado.
                  if (evento.detail > 1) return;
                  foco.fechar(() => void agir("encerrar", (sinal) => encerrarLobby(lobbyId, sinal)));
                }}
              >
                Confirmar encerramento
              </button>
              <button
                key="cancelar"
                type="button"
                className="botao"
                aria-describedby={foco.idFrase}
                onClick={() => foco.fechar(() => setConfirmando(null))}
              >
                Cancelar
              </button>
            </>
          ) : (
            <button
              key="encerrar"
              id={foco.idDoGatilho("encerrar")}
              type="button"
              className="botao"
              // Com a confirmação de início aberta, "Confirmar encerramento" nasceria no
              // lugar deste botão, e um 2º toque apagaria o lobby.
              disabled={desabilitado || confirmando === "iniciar"}
              onClick={() => abrirConfirmacao("encerrar")}
            >
              Encerrar lobby
            </button>
          )}
        </div>
      ) : null}
      {/* Abaixo dos botões de ação: acima deles, o aviso os empurraria e o clique repetido
          cairia em outro. A falha de um movimento vai depois do quadro, pelo mesmo motivo com
          os botões dos cartões, presa no rodapé para não nascer fora da tela. */}
      {falhouMover ? null : avisoDeFalha}
      {jaHaPartida ? (
        <p role="alert" className="aviso">
          Já há uma partida em andamento nesta comunidade. Veja na{" "}
          <a href={comunidade}>página da comunidade</a>.
        </p>
      ) : null}
      <Quadro lobby={lobby} controles={mando ? botoesDeMover : undefined} />
      {/* Depois do quadro: abrir a escolha não empurra os cards para baixo. */}
      {mando && pedidoDeTroca !== null ? (
        <div className="acoes">
          <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
            Escolha quem troca de time com Jogador {pedidoDeTroca.escolha.numero}.
          </p>
          {pedidoDeTroca.escolha.candidatos.map(({ assento: candidato, numero }) => (
            <button
              key={candidato.member_id}
              type="button"
              className="botao"
              aria-label={`Trocar Jogador ${pedidoDeTroca.escolha.numero} com Jogador ${numero}`}
              disabled={desabilitado}
              onClick={(evento) => {
                if (evento.detail > 1) return;
                const { troca: aberta, escolha: atual } = pedidoDeTroca;
                foco.fechar(() =>
                  void agir(
                    {
                      trocar: {
                        mover: aberta.mover,
                        alvo: candidato.member_id,
                        de: atual.de,
                        para: aberta.destino,
                      },
                    },
                    (sinal) => trocarJogadores(lobbyId, aberta.mover, candidato.member_id, sinal),
                  ),
                );
              }}
            >
              Jogador {numero}
            </button>
          ))}
          <button
            key="cancelar"
            type="button"
            className="botao"
            onClick={() => foco.fechar(() => setTroca(null))}
          >
            Cancelar
          </button>
        </div>
      ) : null}
      {falhouMover ? <div className="aviso-fixo">{avisoDeFalha}</div> : null}
    </>
  );
}

function ComMeuMembro({
  aoTentarDeNovo,
  focarSessao,
  ...props
}: Props & { aoTentarDeNovo: () => void; focarSessao: boolean }) {
  const communityId = props.lobby.community_id;
  const carregar = useCallback(
    (sinal: AbortSignal) => carregarMeuMembro(communityId, sinal),
    [communityId],
  );
  const meu = useCarga(carregar);

  if (meu?.tipo === "ok") return <Acoes {...props} memberId={meu.memberId} dono={meu.dono} />;

  return (
    <>
      {meu?.tipo === "sessao" ? <Aviso texto={SESSAO_INATIVA} focar={focarSessao && false} /> : null}
      {meu?.tipo === "falha" ? (
        <Aviso
          texto="Não foi possível verificar se você está neste lobby."
          aoTentarDeNovo={aoTentarDeNovo}
        />
      ) : null}
      <Quadro lobby={props.lobby} />
    </>
  );
}

export function MinhaVaga(props: Props) {
  const [tentativa, setTentativa] = useState(0);
  return (
    <ComMeuMembro
      key={tentativa}
      {...props}
      aoTentarDeNovo={() => setTentativa(tentativa + 1)}
      // Só a retentativa substitui o botão que tinha o foco; a carga inicial não rouba foco.
      focarSessao={tentativa > 0}
    />
  );
}

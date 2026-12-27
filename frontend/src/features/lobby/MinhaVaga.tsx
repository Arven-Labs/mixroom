/** Minhas ações no lobby. O estado mostrado é sempre o do snapshot, nunca o da resposta. */

import { useCallback, useEffect, useRef, useState } from "react";

import { carregarMeuMembro } from "../../api/communities";
import {
  encerrarLobby,
  entrarNoLobby,
  marcarPronto,
  sairDoLobby,
  sortearTimes,
  type ResultadoDeAcao,
} from "../../api/lobbyActions";
import { Aviso, SESSAO_INATIVA } from "../communities/Avisos";
import { useCarga } from "../communities/useCarga";
import { MAX_JOGADORES_NO_LOBBY, MIN_PARA_SORTEAR, type Lobby } from "./tipos";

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

/** O que um clique pede: os dois valores do meu "pronto", entrar, sair, sortear ou encerrar. */
type Pedido = "pronto" | "aguardando" | "entrar" | "sair" | "sortear" | "encerrar";

/** O snapshot já não deixa nada a confirmar. Outra mudança minha não conta. */
function atendido(pedido: Pedido, situacao: Situacao): boolean {
  // Nenhum snapshot atende: o lobby encerrado tira a tela inteira, e times novos não provam
  // que foi o meu sorteio.
  if (pedido === "encerrar" || pedido === "sortear") return false;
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
  const [confirmando, setConfirmando] = useState(false);
  const [semSessao, setSemSessao] = useState(false);
  // O pedido de um clique que falhou.
  const [semConfirmacao, setSemConfirmacao] = useState<Pedido | null>(null);
  const pedidoEmVoo = useRef<AbortController | null>(null);
  const situacao = situacaoDe(lobby, memberId);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  // O snapshot atende o pedido (antes ou depois do erro): o aviso é descartado de vez.
  if (semConfirmacao !== null && atendido(semConfirmacao, situacao)) setSemConfirmacao(null);

  const agir = async (
    pedido: Pedido,
    pedir: (sinal: AbortSignal) => Promise<ResultadoDeAcao>,
  ) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    setSemConfirmacao(null);
    setConfirmando(false);

    let resultado: ResultadoDeAcao;
    try {
      resultado = await pedir(controlador.signal);
    } catch {
      return; // só rejeita quando o componente saiu da tela
    }
    if (controlador.signal.aborted) return;
    setEmVoo(false);
    if (resultado.tipo === "sessao") setSemSessao(true);
    if (resultado.tipo === "falha") setSemConfirmacao(pedido);
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} />;

  const desabilitado = emVoo || !conectado;
  const sentado = situacao === "pronto" || situacao === "aguardando";
  const mando = dono || lobby.created_by === memberId;
  const faltaGente = lobby.seats.length < MIN_PARA_SORTEAR;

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
      {lobby.created_by === memberId || (mando && lobby.seats.length > 99) ? (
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
        <div className="acoes">
          {confirmando ? (
            <>
              <p className="vazio acoes__frase">Encerrar apaga o lobby para todos.</p>
              <button
                key="confirmar"
                type="button"
                className="botao"
                disabled={desabilitado}
                onClick={(evento) => {
                  // "Confirmar" cobre a borda de baixo do "Encerrar lobby": o 2º clique de um
                  // clique duplo cairia aqui. `detail` é 1 num clique e 0 pelo teclado.
                  if (evento.detail > 1) return;
                  void agir("encerrar", (sinal) => encerrarLobby(lobbyId, sinal));
                }}
              >
                Confirmar encerramento
              </button>
              <button
                key="cancelar"
                type="button"
                className="botao"
                onClick={() => setConfirmando(false)}
              >
                Cancelar
              </button>
            </>
          ) : (
            <button
              key="encerrar"
              type="button"
              className="botao"
              disabled={desabilitado}
              onClick={() => {
                setSemConfirmacao(null);
                setConfirmando(true);
              }}
            >
              Encerrar lobby
            </button>
          )}
        </div>
      ) : null}
      {/* Abaixo dos botões: acima, o aviso os empurraria e o clique repetido cairia em outro. */}
      {semConfirmacao !== null ? (
        <Aviso texto="Não foi possível confirmar. Tente de novo." />
      ) : null}
    </>
  );
}

function ComMeuMembro({
  aoTentarDeNovo,
  ...props
}: Props & { aoTentarDeNovo: () => void }) {
  const communityId = props.lobby.community_id;
  const carregar = useCallback(
    (sinal: AbortSignal) => carregarMeuMembro(communityId, sinal),
    [communityId],
  );
  const meu = useCarga(carregar);

  if (meu === null || meu.tipo === "nao_encontrado") return null;
  if (meu.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (meu.tipo === "falha") {
    return (
      <Aviso
        texto="Não foi possível verificar se você está neste lobby."
        aoTentarDeNovo={aoTentarDeNovo}
      />
    );
  }

  return <Acoes {...props} memberId={meu.memberId} dono={meu.dono} />;
}

export function MinhaVaga(props: Props) {
  const [tentativa, setTentativa] = useState(0);
  return (
    <ComMeuMembro key={tentativa} {...props} aoTentarDeNovo={() => setTentativa(tentativa + 1)} />
  );
}

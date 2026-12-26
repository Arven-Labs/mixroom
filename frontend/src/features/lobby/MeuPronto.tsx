/** O botão do meu "pronto". O estado mostrado é sempre o do snapshot, nunca o da resposta. */

import { useCallback, useEffect, useRef, useState } from "react";

import { carregarMeuMembro } from "../../api/communities";
import { marcarPronto, type ResultadoDeAcao } from "../../api/lobbyActions";
import { Aviso, SESSAO_INATIVA } from "../communities/Avisos";
import { useCarga } from "../communities/useCarga";
import type { AssentoDoLobby, Lobby } from "./tipos";

interface Props {
  lobbyId: string;
  lobby: Lobby;
  conectado: boolean;
}

function Botao({
  lobbyId,
  assento,
  conectado,
}: {
  lobbyId: string;
  assento: AssentoDoLobby;
  conectado: boolean;
}) {
  const [emVoo, setEmVoo] = useState(false);
  const [semSessao, setSemSessao] = useState(false);
  // O valor pedido por um clique que falhou.
  const [pedidoSemConfirmacao, setPedidoSemConfirmacao] = useState<boolean | null>(null);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  // O snapshot já mostra o pedido (antes ou depois do erro): o aviso é descartado de vez.
  if (pedidoSemConfirmacao === assento.ready) setPedidoSemConfirmacao(null);

  const marcar = async (ready: boolean) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    setPedidoSemConfirmacao(null);

    let resultado: ResultadoDeAcao;
    try {
      resultado = await marcarPronto(lobbyId, ready, controlador.signal);
    } catch {
      return; // só rejeita quando o componente saiu da tela
    }
    if (controlador.signal.aborted) return;
    setEmVoo(false);
    if (resultado.tipo === "sessao") setSemSessao(true);
    if (resultado.tipo === "falha") setPedidoSemConfirmacao(ready);
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} />;

  return (
    <>
      {pedidoSemConfirmacao !== null ? (
        <Aviso texto="Não foi possível confirmar. Tente de novo." />
      ) : null}
      <button
        type="button"
        className="botao"
        disabled={emVoo || !conectado}
        onClick={() => void marcar(!assento.ready)}
      >
        {assento.ready ? "Cancelar pronto" : "Estou pronto"}
      </button>
    </>
  );
}

function ComMeuMembro({
  lobbyId,
  lobby,
  conectado,
  aoTentarDeNovo,
}: Props & { aoTentarDeNovo: () => void }) {
  const carregar = useCallback(
    (sinal: AbortSignal) => carregarMeuMembro(lobby.community_id, sinal),
    [lobby.community_id],
  );
  const meu = useCarga(carregar);

  if (meu === null) return null;
  if (meu.tipo === "nao_encontrado") return <Aviso texto={SESSAO_INATIVA} />;
  if (meu.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (meu.tipo === "falha") {
    return (
      <Aviso
        texto="Não foi possível verificar se você está neste lobby."
        aoTentarDeNovo={aoTentarDeNovo}
      />
    );
  }

  const assento = lobby.seats.find((candidato) => candidato.member_id === meu.memberId);
  if (assento === undefined) return null;
  return <Botao lobbyId={lobbyId} assento={assento} conectado={conectado} />;
}

export function MeuPronto(props: Props) {
  const [tentativa, setTentativa] = useState(0);
  return (
    <ComMeuMembro key={tentativa} {...props} aoTentarDeNovo={() => setTentativa(tentativa + 1)} />
  );
}

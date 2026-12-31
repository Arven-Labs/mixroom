/** Apagar uma partida encerrada do histórico, para a responsável, em dois passos. */

import { useState } from "react";

import { apagarPartida } from "../../api/matches";
import type { SecaoDaPagina } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, SESSAO_INATIVA } from "./Avisos";
import { AVISOS_DA_EXCLUSAO, useExclusao } from "./useExclusao";

export function AvisoDaExclusao({
  aviso,
  aoAtualizar,
  bloqueado,
}: {
  aviso: keyof typeof AVISOS_DA_EXCLUSAO | null;
  aoAtualizar: () => void;
  bloqueado: boolean;
}) {
  if (aviso === null) return null;
  return aviso === "falha" ? (
    <Aviso
      texto={AVISOS_DA_EXCLUSAO[aviso]}
      aoTentarDeNovo={aoAtualizar}
      rotulo="Atualizar"
      bloqueado={bloqueado}
    />
  ) : (
    <Aviso texto={AVISOS_DA_EXCLUSAO[aviso]} />
  );
}

interface Props {
  matchId: string;
  /** A data da partida: diz de qual botão se trata. */
  descritoPor: string;
  bloqueado: boolean;
  aoEnviar: (emVoo: boolean) => void;
  aoMudar: (secao?: SecaoDaPagina) => void;
}

export function ApagarPartida({
  matchId,
  descritoPor,
  bloqueado,
  aoEnviar,
  aoMudar,
}: Props) {
  const [confirmando, setConfirmando] = useState(false);
  const foco = useFocoNaConfirmacao(confirmando ? "apagar" : null);
  const descricao = `${foco.idFrase} ${descritoPor}`;
  const { emVoo, aviso, setAviso, semSessao, confirmar } = useExclusao({
    aoEnviar,
    aoMudar,
  });
  const desabilitado = emVoo || bloqueado;
  const pedir = (sinal: AbortSignal) => apagarPartida(matchId, sinal);

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} focar />;

  return (
    <>
      {confirmando ? (
        <div className="acoes">
          <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
            A partida sai do histórico e não dá para desfazer.
          </p>
          <button
            key="confirmar"
            type="button"
            className="botao"
            disabled={desabilitado}
            aria-describedby={descricao}
            onClick={(evento) =>
              confirmar(evento.detail, pedir, () =>
                foco.fechar(() => {
                  setConfirmando(false);
                  setAviso(null);
                }),
              )
            }
          >
            Confirmar exclusão
          </button>
          <button
            key="cancelar"
            type="button"
            className="botao"
            aria-describedby={descricao}
            onClick={() => foco.fechar(() => setConfirmando(false))}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <div className="acoes acoes--gatilho" tabIndex={-1}>
          <button
            key="apagar"
            id={foco.idDoGatilho("apagar")}
            type="button"
            className="botao"
            disabled={desabilitado}
            aria-describedby={descritoPor}
            onClick={() => {
              setAviso(null);
              setConfirmando(true);
            }}
          >
            Apagar partida
          </button>
        </div>
      )}
      <AvisoDaExclusao aviso={aviso} aoAtualizar={aoMudar} bloqueado={desabilitado} />
    </>
  );
}

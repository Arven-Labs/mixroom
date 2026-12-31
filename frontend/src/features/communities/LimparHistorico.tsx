/** Limpar o histórico encerrado da comunidade, para a responsável, em dois passos. */

import { useState } from "react";

import { limparHistorico } from "../../api/matches";
import type { SecaoDaPagina } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, SESSAO_INATIVA } from "./Avisos";
import { AvisoDaExclusao } from "./ApagarPartida";
import { useExclusao } from "./useExclusao";

interface Props {
  communityId: string;
  bloqueado: boolean;
  aoEnviar: (emVoo: boolean) => void;
  aoMudar: (secao?: SecaoDaPagina) => void;
}

export function LimparHistorico({
  communityId,
  bloqueado,
  aoEnviar,
  aoMudar,
}: Props) {
  const [confirmando, setConfirmando] = useState(false);
  const foco = useFocoNaConfirmacao(confirmando ? "limpeza" : null);
  const { emVoo, aviso, setAviso, semSessao, confirmar } = useExclusao({
    aoEnviar,
    aoMudar,
  });
  const desabilitado = emVoo || bloqueado;
  const pedir = (sinal: AbortSignal) => limparHistorico(communityId, sinal);

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} focar />;

  return (
    <>
      {confirmando ? (
        <div className="acoes">
          <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
            Todas as partidas encerradas saem do histórico, inclusive as que não estão na tela. A
            partida em andamento fica. Não dá para desfazer.
          </p>
          <button
            key="confirmar"
            type="button"
            className="botao"
            disabled={desabilitado}
            aria-describedby={foco.idFrase}
            onClick={(evento) =>
              confirmar(evento.detail, pedir, () =>
                foco.fechar(() => {
                  setConfirmando(false);
                  setAviso(null);
                }),
              )
            }
          >
            Confirmar limpeza
          </button>
          <button
            key="cancelar"
            type="button"
            className="botao"
            aria-describedby={foco.idFrase}
            onClick={() => foco.fechar(() => setConfirmando(false))}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <div className="acoes acoes--gatilho" tabIndex={-1}>
          <button
            key="limpar"
            id={foco.idDoGatilho("limpeza")}
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={() => {
              setAviso(null);
              setConfirmando(true);
            }}
          >
            Limpar histórico
          </button>
        </div>
      )}
      <AvisoDaExclusao aviso={aviso} aoAtualizar={aoMudar} bloqueado={desabilitado} />
    </>
  );
}

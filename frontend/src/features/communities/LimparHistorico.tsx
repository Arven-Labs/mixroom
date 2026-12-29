/** Limpar o histórico encerrado da comunidade, para a responsável, em dois passos. */

import { useState } from "react";

import { limparHistorico } from "../../api/matches";
import { Aviso, SESSAO_INATIVA } from "./Avisos";
import { AvisoDaExclusao } from "./ApagarPartida";
import { useExclusao } from "./useExclusao";

interface Props {
  communityId: string;
  bloqueado: boolean;
  aoEnviar: (emVoo: boolean) => void;
  aoMudar: () => void;
}

export function LimparHistorico({
  communityId,
  bloqueado,
  aoEnviar,
  aoMudar,
}: Props) {
  const [confirmando, setConfirmando] = useState(false);
  const { emVoo, aviso, setAviso, semSessao, confirmar } = useExclusao({
    aoEnviar,
    aoMudar,
  });
  const desabilitado = emVoo || bloqueado;
  const pedir = (sinal: AbortSignal) => limparHistorico(communityId, sinal);

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} />;

  return (
    <>
      {confirmando ? (
        <div className="acoes">
          <p className="vazio acoes__frase">
            Todas as partidas encerradas saem do histórico, inclusive as que não estão na tela. A
            partida em andamento fica. Não dá para desfazer.
          </p>
          <button
            key="confirmar"
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={(evento) =>
              confirmar(evento.detail, pedir, () => {
                setConfirmando(false);
                setAviso(null);
              })
            }
          >
            Confirmar limpeza
          </button>
          <button
            key="cancelar"
            type="button"
            className="botao"
            onClick={() => setConfirmando(false)}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          key="limpar"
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
      )}
      <AvisoDaExclusao aviso={aviso} aoAtualizar={aoMudar} bloqueado={desabilitado} />
    </>
  );
}

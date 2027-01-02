/** Registrar o resultado ou cancelar a partida em andamento: uma confirmação por vez. */

import { useState } from "react";

import { cancelarPartida, registrarResultado } from "../../api/matches";
import type { AoMudar } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, SESSAO_INATIVA } from "./Avisos";
import { AvisoDoEnvio, CamposDoResultado, type Digitado } from "./CamposDoResultado";
import { lerPlacar } from "./placar";
import { useEnvioDoResultado } from "./useEnvioDoResultado";

interface Props {
  matchId: string;
  /** Outra escrita em voo: trocar de página ou recarregar agora cortaria este envio. */
  bloqueado: boolean;
  /** E o contrário: enquanto este envio está em voo, as outras escritas da página esperam. */
  aoEnviar: (emVoo: boolean) => void;
  /** Recarrega a página: a partida mudou ou não se sabe se mudou. */
  aoMudar: AoMudar;
}

type Passo = "botoes" | "formulario" | "resultado" | "cancelamento";

export function EncerrarPartida({ matchId, bloqueado, aoEnviar, aoMudar }: Props) {
  const [passo, setPasso] = useState<Passo>("botoes");
  const [digitado, setDigitado] = useState<Digitado>({ time1: "", time2: "", mapa: "" });
  const { emVoo, aviso, setAviso, semSessao, confirmar } = useEnvioDoResultado({
    aoEnviar,
    aoMudar,
  });
  const foco = useFocoNaConfirmacao(passo === "botoes" ? null : passo);

  const idMapa = `${foco.idFrase}-mapa`;

  const placar = lerPlacar(digitado.time1, digitado.time2, digitado.mapa);
  const desabilitado = emVoo || bloqueado;

  const ir = (proximo: Passo) => {
    setAviso(null);
    setPasso(proximo);
  };

  // Em voo, os dois botões ficam à vista, apagados.
  const passos = {
    aoComecar: () =>
      passo === "resultado"
        ? foco.fechar(() => ir("botoes"), "formulario")
        : foco.fechar(() => ir("botoes")),
    aoRecusarMapa: () => foco.abrirEm(idMapa, () => setPasso("formulario")),
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} focar />;

  const voltar = (para: Passo, descrito = false) => (
    <button
      key="voltar"
      type="button"
      className="botao"
      {...(descrito ? { "aria-describedby": foco.idFrase } : {})}
      onClick={() => foco.fechar(() => ir(para))}
    >
      Voltar
    </button>
  );

  return (
    <>
      {passo === "botoes" ? (
        <div className="acoes" tabIndex={-1}>
          <button
            key="registrar"
            id={foco.idDoGatilho("formulario")}
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={() => ir("formulario")}
          >
            Registrar resultado
          </button>
          <button
            key="cancelar"
            id={foco.idDoGatilho("cancelamento")}
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={() => ir("cancelamento")}
          >
            Cancelar partida
          </button>
        </div>
      ) : null}
      {passo === "formulario" ? (
        <CamposDoResultado
          digitado={digitado}
          aoDigitar={(campo, valor) => {
            // A recusa era do nome anterior.
            if (campo === "mapa" && aviso === "mapa_recusado") setAviso(null);
            setDigitado((atual) => ({ ...atual, [campo]: valor }));
          }}
          podeContinuar={!desabilitado && placar !== null}
          aoContinuar={() => ir("resultado")}
          voltar={voltar("botoes")}
          idFoco={foco.idFrase}
          idContinuar={foco.idDoGatilho("resultado")}
          idMapa={idMapa}
          mapaRecusado={aviso === "mapa_recusado"}
        />
      ) : null}
      {passo === "resultado" && placar !== null ? (
        <div className="acoes">
          <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
            {placar.time1} x {placar.time2} em {placar.mapa}. Depois de salvar, só a responsável
            pode corrigir.
          </p>
          <button
            key="confirmar"
            type="button"
            className="botao"
            disabled={desabilitado}
            aria-describedby={foco.idFrase}
            onClick={(evento) =>
              confirmar(
                evento.detail,
                (sinal) => registrarResultado(matchId, placar, sinal),
                passos,
              )
            }
          >
            Confirmar resultado
          </button>
          {voltar("formulario", true)}
        </div>
      ) : null}
      {passo === "cancelamento" ? (
        <div className="acoes">
          <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
            A partida é apagada e não entra no histórico.
          </p>
          <button
            key="confirmar-cancelamento"
            type="button"
            className="botao"
            disabled={desabilitado}
            aria-describedby={foco.idFrase}
            onClick={(evento) =>
              confirmar(evento.detail, (sinal) => cancelarPartida(matchId, sinal), passos)
            }
          >
            Confirmar cancelamento
          </button>
          {voltar("botoes", true)}
        </div>
      ) : null}
      <AvisoDoEnvio
        aviso={aviso}
        aoAtualizar={aoMudar}
        bloqueado={desabilitado}
        idMapa={idMapa}
      />
    </>
  );
}

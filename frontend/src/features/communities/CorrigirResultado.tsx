/** A responsável corrige o resultado de uma partida do histórico. */

import { useState } from "react";

import { registrarResultado, type Placar } from "../../api/matches";
import type { AoMudar } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, SESSAO_INATIVA } from "./Avisos";
import { AvisoDoEnvio, CamposDoResultado, type Digitado } from "./CamposDoResultado";
import { lerPlacar } from "./placar";
import { useEnvioDoResultado } from "./useEnvioDoResultado";

interface Props {
  matchId: string;
  /** O resultado que o servidor tem, pela última carga. */
  atual: Placar;
  /** A data da partida: diz de qual botão se trata. */
  descritoPor: string;
  bloqueado: boolean;
  aoEnviar: (emVoo: boolean) => void;
  aoMudar: AoMudar;
}

type Passo = "botao" | "formulario" | "confirmacao";

export function CorrigirResultado({
  matchId,
  atual,
  descritoPor,
  bloqueado,
  aoEnviar,
  aoMudar,
}: Props) {
  const [passo, setPasso] = useState<Passo>("botao");
  const doServidor = { time1: String(atual.time1), time2: String(atual.time2), mapa: atual.mapa };
  const [digitado, setDigitado] = useState<Digitado>(doServidor);
  const { emVoo, aviso, setAviso, semSessao, confirmar } = useEnvioDoResultado({
    aoEnviar,
    aoMudar,
  });
  const foco = useFocoNaConfirmacao(passo === "botao" ? null : passo);
  const descricao = `${foco.idFrase} ${descritoPor}`;
  const idMapa = `${foco.idFrase}-mapa`;

  const placar = lerPlacar(digitado.time1, digitado.time2, digitado.mapa);
  const mudou =
    placar !== null &&
    (placar.time1 !== atual.time1 || placar.time2 !== atual.time2 || placar.mapa !== atual.mapa);
  const desabilitado = emVoo || bloqueado;

  const ir = (proximo: Passo) => {
    setAviso(null);
    setPasso(proximo);
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} focar />;

  const voltar = (para: Passo, antes?: () => void, descrito = false) => (
    <button
      key="voltar"
      type="button"
      className="botao"
      {...(descrito ? { "aria-describedby": descricao } : {})}
      onClick={() => {
        antes?.();
        foco.fechar(() => ir(para));
      }}
    >
      Voltar
    </button>
  );

  return (
    <>
      {passo === "botao" ? (
        <div className="acoes acoes--gatilho" tabIndex={-1}>
          <button
            key="corrigir"
            id={foco.idDoGatilho("formulario")}
            type="button"
            className="botao"
            aria-describedby={descritoPor}
            disabled={desabilitado}
            onClick={() => ir("formulario")}
          >
            Corrigir resultado
          </button>
        </div>
      ) : null}
      {passo === "formulario" ? (
        <CamposDoResultado
          digitado={digitado}
          aoDigitar={(campo, valor) => {
            // A recusa era do nome anterior.
            if (campo === "mapa" && aviso === "mapa_recusado") setAviso(null);
            setDigitado((antes) => ({ ...antes, [campo]: valor }));
          }}
          podeContinuar={!desabilitado && mudou}
          aoContinuar={() => ir("confirmacao")}
          // Desistir esquece o digitado: reabrir mostra o resultado da última carga.
          voltar={voltar("botao", () => setDigitado(doServidor))}
          idFoco={foco.idFrase}
          idContinuar={foco.idDoGatilho("confirmacao")}
          idMapa={idMapa}
          mapaRecusado={aviso === "mapa_recusado"}
        />
      ) : null}
      {passo === "confirmacao" && placar !== null ? (
        <div className="acoes">
          <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
            Trocar {atual.time1} x {atual.time2} em {atual.mapa} por {placar.time1} x{" "}
            {placar.time2} em {placar.mapa}?
          </p>
          <button
            key="confirmar"
            type="button"
            className="botao"
            aria-describedby={descricao}
            disabled={desabilitado}
            onClick={(evento) =>
              confirmar(evento.detail, (sinal) => registrarResultado(matchId, placar, sinal), {
                aoComecar: () => foco.fechar(() => ir("botao"), "formulario"),
                aoRecusarMapa: () => foco.abrirEm(idMapa, () => setPasso("formulario")),
              })
            }
          >
            Confirmar correção
          </button>
          {voltar("formulario", undefined, true)}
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

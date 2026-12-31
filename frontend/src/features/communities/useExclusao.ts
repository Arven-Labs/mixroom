import { useEffect, useRef, useState } from "react";

import type { ResultadoDeExclusao } from "../../api/matches";
import type { SecaoDaPagina } from "../focoNaSecao";
import { MUITAS_TENTATIVAS } from "./Avisos";

type Falha = Exclude<ResultadoDeExclusao["tipo"], "ok" | "sessao" | "nao_encontrado">;

export const AVISOS_DA_EXCLUSAO: Record<Falha, string> = {
  muitas_tentativas: MUITAS_TENTATIVAS,
  falha: "Não foi possível confirmar. Atualize e confira o histórico.",
};

type Pedir = (sinal: AbortSignal) => Promise<ResultadoDeExclusao>;

/**
 * O envio confirmado de apagar uma partida ou limpar o histórico. O estado mora no componente;
 * `aoMudar` recarrega a página em sucesso e em 404 (já apagado ou página velha), com o foco no
 * cabeçalho da seção de Partidas.
 */
export function useExclusao({
  aoEnviar,
  aoMudar,
}: {
  aoEnviar: (emVoo: boolean) => void;
  aoMudar: (secao?: SecaoDaPagina) => void;
}) {
  const [emVoo, setEmVoo] = useState(false);
  const [aviso, setAviso] = useState<Falha | null>(null);
  const [semSessao, setSemSessao] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => {
    const aoSair = () => pedidoEmVoo.current?.abort();
    window.addEventListener("pagehide", aoSair);
    return () => {
      window.removeEventListener("pagehide", aoSair);
      pedidoEmVoo.current?.abort();
    };
  }, []);

  const enviar = async (pedir: Pedir) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    aoEnviar(true);
    setAviso(null);

    let resultado: ResultadoDeExclusao;
    try {
      resultado = await pedir(controlador.signal);
    } catch {
      resultado = { tipo: "falha" };
    }
    if (controlador.signal.aborted) return;
    pedidoEmVoo.current = null;
    setEmVoo(false);
    aoEnviar(false);

    if (resultado.tipo === "ok" || resultado.tipo === "nao_encontrado") aoMudar("partidas");
    else if (resultado.tipo === "sessao") setSemSessao(true);
    else setAviso(resultado.tipo);
  };

  // O 2º clique de um clique duplo no botão anterior poderia cair na confirmação.
  const confirmar = (detail: number, pedir: Pedir, aoComecar: () => void) => {
    if (detail > 1) return;
    aoComecar();
    void enviar(pedir);
  };

  return { emVoo, aviso, setAviso, semSessao, confirmar };
}

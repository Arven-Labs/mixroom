/** O envio confirmado de uma escrita de partida: registrar, cancelar ou corrigir. */

import { useEffect, useRef, useState } from "react";

import type { ResultadoDeEncerramento } from "../../api/matches";
import type { SecaoDaPagina } from "../focoNaSecao";

type Pedir = (sinal: AbortSignal) => Promise<ResultadoDeEncerramento>;

interface Passos {
  /** A confirmação sai da tela assim que o envio começa. */
  aoComecar: () => void;
  aoRecusarMapa?: () => void;
}

export function useEnvioDoResultado({
  aoEnviar,
  aoMudar,
}: {
  aoEnviar: (emVoo: boolean) => void;
  aoMudar: (secao?: SecaoDaPagina) => void;
}) {
  const [emVoo, setEmVoo] = useState(false);
  const [aviso, setAviso] = useState<"mapa_recusado" | "falha" | null>(null);
  const [semSessao, setSemSessao] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  const enviar = async (pedir: Pedir, passos: Passos) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    passos.aoComecar();
    setEmVoo(true);
    aoEnviar(true);

    let resultado: ResultadoDeEncerramento;
    try {
      resultado = await pedir(controlador.signal);
    } catch {
      return; // só rejeita quando o componente saiu da tela
    }
    if (controlador.signal.aborted) return;
    setEmVoo(false);
    aoEnviar(false);

    if (resultado.tipo === "ok") aoMudar("partidas");
    else if (resultado.tipo === "sessao") setSemSessao(true);
    else {
      // O digitado fica: é só corrigir o nome.
      if (resultado.tipo === "mapa_recusado") passos.aoRecusarMapa?.();
      setAviso(resultado.tipo);
    }
  };

  // O 2º clique de um clique duplo no botão anterior poderia cair na confirmação.
  const confirmar = (detail: number, pedir: Pedir, passos: Passos) => {
    if (detail > 1) return;
    void enviar(pedir, passos);
  };

  return { emVoo, aviso, setAviso, semSessao, confirmar };
}

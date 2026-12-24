/** Casca de I/O: abre o SSE, alimenta o parser e aplica a transição pura. */

import { useEffect, useState } from "react";

import { abrirEventosDoLobby, lerEventos } from "../../api/lobbyEvents";
import {
  ESTADO_INICIAL,
  interpretarEventoDoLobby,
  transicao,
  type Acao,
  type EstadoDoLobby,
  type Evento,
} from "./regras";

/**
 * Mantém o estado da tela de um lobby. Trocar de lobby exige remontar o componente (`key`):
 * cada montagem abre uma conexão nova e a desmontagem aborta o pedido e cancela o timer.
 */
export function useLobby(lobbyId: string): EstadoDoLobby {
  const [estado, setEstado] = useState<EstadoDoLobby>(ESTADO_INICIAL);

  useEffect(() => {
    const controlador = new AbortController();
    let ativo = true;
    let estadoLocal = ESTADO_INICIAL;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const aplicar = (evento: Evento): Acao => {
      const resultado = transicao(estadoLocal, evento);
      estadoLocal = resultado.estado;
      if (ativo) setEstado(resultado.estado);
      return resultado.acao;
    };

    const agendar = (acao: Acao): void => {
      if (!ativo || acao.tipo !== "aguardar") return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!ativo) return;
        void conectar();
      }, acao.ms);
    };

    const conectar = async (): Promise<void> => {
      if (!ativo || controlador.signal.aborted) return;

      let resultado;
      try {
        resultado = await abrirEventosDoLobby(lobbyId, controlador.signal);
      } catch {
        if (!ativo || controlador.signal.aborted) return;
        agendar(
          aplicar({
            tipo: "falha",
            falha: { tipo: "aguardar", motivo: "rede", retryAfterSegundos: null },
          }),
        );
        return;
      }
      if (!ativo || controlador.signal.aborted) return;

      if (resultado.tipo !== "aberto") {
        agendar(aplicar({ tipo: "falha", falha: resultado }));
        return;
      }

      try {
        let parou = false;
        for await (const dados of lerEventos(resultado.resposta, controlador.signal)) {
          if (!ativo || controlador.signal.aborted) return;
          const evento = interpretarEventoDoLobby(dados);
          if (evento === null) continue;
          const acao = aplicar(evento);
          if (acao.tipo === "parar") {
            parou = true;
            break;
          }
        }
        if (parou || !ativo || controlador.signal.aborted) return;
        agendar(aplicar({ tipo: "fimDoStream" }));
      } catch {
        if (!ativo || controlador.signal.aborted) return;
        agendar(
          aplicar({
            tipo: "falha",
            falha: { tipo: "aguardar", motivo: "servidor", retryAfterSegundos: null },
          }),
        );
      }
    };

    void conectar();

    return () => {
      ativo = false;
      controlador.abort();
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
  }, [lobbyId]);

  return estado;
}

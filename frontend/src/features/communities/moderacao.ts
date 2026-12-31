import { useCallback, useEffect, useRef, useState } from "react";

import {
  banirMembro,
  desbanirMembro,
  removerMembro,
  type ResultadoDeModeracao,
} from "../../api/communities";
import type { SecaoDaPagina } from "../focoNaSecao";
import { MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";

export type Acao = "remover" | "banir" | "desbanir";

type Falha = Exclude<ResultadoDeModeracao["tipo"], "ok">;

export const AVISOS_DA_MODERACAO: Record<Falha, string> = {
  muitas_tentativas: MUITAS_TENTATIVAS,
  sessao: SESSAO_INATIVA,
  falha: "Não foi possível confirmar. Tente de novo.",
};

const PEDIDOS = { remover: removerMembro, banir: banirMembro, desbanir: desbanirMembro };

/**
 * A lista que prova cada ação. Sumir dos membros não prova banimento: a pessoa pode ter saído
 * sozinha.
 */
const EFEITOS = {
  remover: { lista: "membros", presente: false },
  banir: { lista: "banidos", presente: true },
  desbanir: { lista: "banidos", presente: false },
};

/** O aviso aparece na seção de onde partiu a ação. */
const secaoDe = (acao: Acao) => (acao === "desbanir" ? "banidos" : "membros");

type Secao = ReturnType<typeof secaoDe>;

interface Aviso {
  tipo: Falha;
  secao: Secao;
}

interface Envio {
  acao: Acao;
  memberId: string;
}

/**
 * Remover, banir e desbanir. Mora na página para o aviso do `pageshow` sobreviver à recarga do
 * "voltar". `aoMudar(secao)` recarrega a página e leva o foco ao cabeçalho da seção. Quem autoriza
 * cada ação é o servidor.
 */
export function useModeracao(
  communityId: string,
  efeitos: { aoMudar: (secao?: SecaoDaPagina) => void },
) {
  const [aviso, setAviso] = useState<Aviso | null>(null);
  const [emVoo, setEmVoo] = useState(false);
  const pedidoEmVoo = useRef<(Envio & { controlador: AbortController }) | null>(null);
  // Envio interrompido pelo "voltar": o servidor pode tê-lo aplicado.
  const semResposta = useRef<Envio | null>(null);

  useEffect(() => {
    const aoSair = () => {
      pedidoEmVoo.current?.controlador.abort();
      setAviso(null);
    };
    // Repetir é seguro: as três ações dão o mesmo resultado na segunda vez.
    const aoRestaurar = (evento: PageTransitionEvent) => {
      if (!evento.persisted || pedidoEmVoo.current === null) return;
      const { controlador, acao, memberId } = pedidoEmVoo.current;
      controlador.abort();
      pedidoEmVoo.current = null;
      semResposta.current = { acao, memberId };
      setEmVoo(false);
      setAviso({ tipo: "falha", secao: secaoDe(acao) });
    };
    window.addEventListener("pagehide", aoSair);
    window.addEventListener("pageshow", aoRestaurar);
    return () => {
      window.removeEventListener("pagehide", aoSair);
      window.removeEventListener("pageshow", aoRestaurar);
      pedidoEmVoo.current?.controlador.abort();
    };
  }, []);

  const agir = async (acao: Acao, memberId: string) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = { controlador, acao, memberId };
    semResposta.current = null;
    setEmVoo(true);
    setAviso(null);

    let resultado: ResultadoDeModeracao;
    try {
      resultado = await PEDIDOS[acao](communityId, memberId, controlador.signal);
    } catch {
      resultado = { tipo: "falha" };
    }
    // Quem aborta já deixou a tela como deve ficar.
    if (controlador.signal.aborted) return;
    pedidoEmVoo.current = null;
    setEmVoo(false);

    if (resultado.tipo === "ok") efeitos.aoMudar(secaoDe("remover"));
    else setAviso({ tipo: resultado.tipo, secao: secaoDe(acao) });
  };

  /**
   * Cada lista carregada confere: se ela mostra o efeito do envio sem resposta, o aviso sai.
   * Mantê-lo convidaria a repetir noutra linha, que a recarga renumerou.
   */
  const conferir = useCallback((secao: Secao, ids: string[]) => {
    const pendente = semResposta.current;
    if (pendente === null) return;
    const efeito = EFEITOS[pendente.acao];
    if (efeito.lista !== secao || ids.includes(pendente.memberId) !== efeito.presente) return;
    semResposta.current = null;
    setAviso(null);
  }, []);

  const limparAviso = useCallback(() => setAviso(null), []);

  return { aviso, emVoo, agir, conferir, limparAviso };
}

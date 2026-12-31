import { useCallback, useEffect, useId, useRef, useState } from "react";

import { sairDaComunidade, type ResultadoDeSaida } from "../../api/communities";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";

type AvisoDeSaida = Exclude<ResultadoDeSaida["tipo"], "ok">;

const AVISOS: Record<AvisoDeSaida, string> = {
  muitas_tentativas: MUITAS_TENTATIVAS,
  sessao: SESSAO_INATIVA,
  falha: "Não foi possível confirmar. Tente de novo.",
};

/**
 * O estado do "Sair da comunidade". Mora na página para o aviso do `pageshow` sobreviver à
 * recarga do "voltar", que desmonta o botão.
 */
export function useSaida(communityId: string) {
  const [aviso, setAviso] = useState<AvisoDeSaida | null>(null);
  const [emVoo, setEmVoo] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => {
    // O pedido é abortado já na saída; a referência fica, para o `pageshow` avisar. O aviso que
    // estava na tela é antigo e não volta com a página restaurada.
    const aoSair = () => {
      pedidoEmVoo.current?.abort();
      setAviso(null);
    };
    // Repetir é seguro: quem já saiu recebe "não encontrada", que vale como saída.
    const aoRestaurar = (evento: PageTransitionEvent) => {
      if (!evento.persisted || pedidoEmVoo.current === null) return;
      pedidoEmVoo.current.abort();
      pedidoEmVoo.current = null;
      setEmVoo(false);
      setAviso("falha");
    };
    window.addEventListener("pagehide", aoSair);
    window.addEventListener("pageshow", aoRestaurar);
    return () => {
      window.removeEventListener("pagehide", aoSair);
      window.removeEventListener("pageshow", aoRestaurar);
      pedidoEmVoo.current?.abort();
    };
  }, []);

  const sair = async () => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);

    let resultado: ResultadoDeSaida;
    try {
      resultado = await sairDaComunidade(communityId, controlador.signal);
    } catch {
      resultado = { tipo: "falha" };
    }
    // Quem aborta já deixou a tela como deve ficar.
    if (controlador.signal.aborted) return;
    pedidoEmVoo.current = null;
    setEmVoo(false);

    // Substitui a entrada: o "voltar" não deve cair na comunidade que a pessoa deixou.
    if (resultado.tipo === "ok") window.location.replace("/");
    else setAviso(resultado.tipo);
  };

  const limparAviso = useCallback(() => setAviso(null), []);

  return { aviso, emVoo, sair, limparAviso };
}

/** Dois passos: para voltar é preciso um convite ainda válido, e o assento no lobby se perde. */
export function SairDaComunidade({
  aviso,
  emVoo,
  sair,
  limparAviso,
  bloqueado,
}: ReturnType<typeof useSaida> & {
  /** O lobby está abrindo: se ele abrir, a página troca e corta a saída. */
  bloqueado: boolean;
}) {
  const [confirmando, setConfirmando] = useState(false);
  const id = useId();
  const foco = useFocoNaConfirmacao(confirmando ? "saida" : null);
  const idDoGatilho = `${id}-sair`;

  return (
    <>
      <div className="acoes">
        {confirmando ? (
          <>
            <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
              Para voltar, você vai precisar de um convite.
            </p>
            <button
              key="confirmar"
              type="button"
              className="botao"
              disabled={bloqueado}
              aria-describedby={foco.idFrase}
              onClick={(evento) => {
                // O 2º clique de um clique duplo em "Sair" poderia cair aqui. `detail` é 1 num
                // clique e 0 pelo teclado.
                if (evento.detail > 1) return;
                setConfirmando(false);
                void sair();
              }}
            >
              Confirmar saída
            </button>
            <button
              key="cancelar"
              type="button"
              className="botao"
              aria-describedby={foco.idFrase}
              onClick={() => foco.cancelar(() => setConfirmando(false))}
            >
              Cancelar
            </button>
          </>
        ) : (
          <button
            key="sair"
            id={idDoGatilho}
            type="button"
            className="botao"
            disabled={emVoo || bloqueado}
            onClick={() => {
              foco.abrir(idDoGatilho);
              limparAviso();
              setConfirmando(true);
            }}
          >
            Sair da comunidade
          </button>
        )}
      </div>
      {aviso !== null ? <Aviso texto={AVISOS[aviso]} /> : null}
    </>
  );
}

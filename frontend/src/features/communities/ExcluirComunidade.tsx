/** Excluir a comunidade inteira, para a responsável, em dois passos. */

import { useEffect, useRef, useState } from "react";

import {
  excluirComunidade,
  type ResultadoDeExclusaoDeComunidade,
} from "../../api/communities";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";

type AvisoDeExclusao = Exclude<
  ResultadoDeExclusaoDeComunidade["tipo"],
  "ok" | "nao_encontrado" | "sessao"
>;

const AVISOS: Record<AvisoDeExclusao, string> = {
  muitas_tentativas: MUITAS_TENTATIVAS,
  falha: "Não foi possível confirmar. Tente de novo.",
};

const FRASE =
  "A comunidade, membros, ex-membros, convites, lobby aberto e todas as partidas (inclusive a em andamento) serão apagados. Não dá para desfazer.";

interface Props {
  communityId: string;
  /** Outra escrita em voo: confirmar ou reabrir agora cortaria a outra (ou a esta). */
  bloqueado: boolean;
  aoEnviar: (emVoo: boolean) => void;
}

export function ExcluirComunidade({ communityId, bloqueado, aoEnviar }: Props) {
  const [confirmando, setConfirmando] = useState(false);
  const [emVoo, setEmVoo] = useState(false);
  const [aviso, setAviso] = useState<AvisoDeExclusao | null>(null);
  const [semSessao, setSemSessao] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);
  const foco = useFocoNaConfirmacao(confirmando ? "exclusao" : null);

  useEffect(() => {
    const aoSair = () => pedidoEmVoo.current?.abort();
    window.addEventListener("pagehide", aoSair);
    return () => {
      window.removeEventListener("pagehide", aoSair);
      pedidoEmVoo.current?.abort();
    };
  }, []);

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} focar />;

  const desabilitado = emVoo || bloqueado;

  const excluir = async () => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    aoEnviar(true);
    setAviso(null);

    let resultado: ResultadoDeExclusaoDeComunidade;
    try {
      resultado = await excluirComunidade(communityId, controlador.signal);
    } catch {
      resultado = { tipo: "falha" };
    }
    if (controlador.signal.aborted) return;
    pedidoEmVoo.current = null;
    setEmVoo(false);
    aoEnviar(false);

    if (resultado.tipo === "ok" || resultado.tipo === "nao_encontrado") {
      // Substitui a entrada: o "voltar" não deve reabrir a comunidade que não existe mais.
      window.location.replace("/");
    } else if (resultado.tipo === "sessao") {
      setSemSessao(true);
    } else {
      setAviso(resultado.tipo);
    }
  };

  return (
    <>
      {confirmando ? (
        <div className="acoes">
          <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
            {FRASE}
          </p>
          <button
            key="confirmar"
            type="button"
            className="botao"
            disabled={desabilitado}
            aria-describedby={foco.idFrase}
            onClick={(evento) => {
              // O 2º clique de um clique duplo em "Excluir comunidade" poderia cair aqui.
              if (evento.detail > 1) return;
              foco.fechar(() => {
                setConfirmando(false);
                void excluir();
              });
            }}
          >
            Confirmar exclusão
          </button>
          <button
            key="cancelar"
            type="button"
            className="botao"
            disabled={desabilitado}
            aria-describedby={foco.idFrase}
            onClick={() => foco.fechar(() => setConfirmando(false))}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <div className="acoes acoes--gatilho" tabIndex={-1}>
          <button
            key="excluir"
            id={foco.idDoGatilho("exclusao")}
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={() => {
              setAviso(null);
              setConfirmando(true);
            }}
          >
            Excluir comunidade
          </button>
        </div>
      )}
      {aviso !== null ? <Aviso texto={AVISOS[aviso]} /> : null}
    </>
  );
}

/** Renomear a comunidade, para a responsável. */

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  renomearComunidade,
  type ResultadoDeRenomeacao,
} from "../../api/communities";
import type { SecaoDaPagina } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";
import { MAX_NOME_DE_COMUNIDADE } from "./limites";

type AvisoDeRenomear = Exclude<
  ResultadoDeRenomeacao["tipo"],
  "ok" | "nao_encontrado" | "sessao"
>;

const AVISOS: Record<AvisoDeRenomear, string> = {
  nome_recusado: `Esse nome não foi aceito. Use até ${MAX_NOME_DE_COMUNIDADE} caracteres visíveis.`,
  muitas_tentativas: MUITAS_TENTATIVAS,
  falha: "Não foi possível confirmar. Tente de novo.",
};

interface Props {
  communityId: string;
  nomeAtual: string;
  /** Outra escrita em voo: abrir, salvar ou cancelar agora cortaria a outra (ou a esta). */
  bloqueado: boolean;
  aoEnviar: (emVoo: boolean) => void;
  aoMudar: (secao?: SecaoDaPagina) => void;
}

export function RenomearComunidade({
  communityId,
  nomeAtual,
  bloqueado,
  aoEnviar,
  aoMudar,
}: Props) {
  const [aberto, setAberto] = useState(false);
  const [nome, setNome] = useState(nomeAtual);
  const [emVoo, setEmVoo] = useState(false);
  const [aviso, setAviso] = useState<AvisoDeRenomear | null>(null);
  const [semSessao, setSemSessao] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);
  const foco = useFocoNaConfirmacao(aberto ? "renomear" : null);

  useEffect(() => {
    const aoSair = () => pedidoEmVoo.current?.abort();
    window.addEventListener("pagehide", aoSair);
    return () => {
      window.removeEventListener("pagehide", aoSair);
      pedidoEmVoo.current?.abort();
    };
  }, []);

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} focar />;

  const bloqueadoNoEnvio = emVoo || bloqueado;

  const salvar = async (evento: FormEvent) => {
    evento.preventDefault();
    if (bloqueadoNoEnvio || nome.trim() === "") return;
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    aoEnviar(true);
    setAviso(null);

    let resultado: ResultadoDeRenomeacao;
    try {
      resultado = await renomearComunidade(communityId, nome, controlador.signal);
    } catch {
      resultado = { tipo: "falha" };
    }
    if (controlador.signal.aborted) return;
    pedidoEmVoo.current = null;
    setEmVoo(false);
    aoEnviar(false);

    if (resultado.tipo === "ok" || resultado.tipo === "nao_encontrado") {
      setAberto(false);
      aoMudar(resultado.tipo === "ok" ? undefined : undefined);
    } else if (resultado.tipo === "sessao") {
      setSemSessao(true);
    } else {
      setAviso(resultado.tipo);
    }
  };

  if (!aberto) {
    return (
      <div className="acoes acoes--gatilho" tabIndex={-1}>
        <button
          id={foco.idDoGatilho("renomear")}
          type="button"
          className="botao"
          disabled={bloqueado}
          onClick={() => {
            setAviso(null);
            setNome(nomeAtual);
            setAberto(true);
          }}
        >
          Renomear comunidade
        </button>
      </div>
    );
  }

  return (
    <form className="formulario" onSubmit={(evento) => void salvar(evento)}>
      <label className="formulario__rotulo" htmlFor={foco.idFrase}>
        Nome da comunidade
      </label>
      <input
        id={foco.idFrase}
        className="formulario__campo"
        type="text"
        autoComplete="off"
        maxLength={MAX_NOME_DE_COMUNIDADE}
        value={nome}
        disabled={emVoo}
        onChange={(evento) => setNome(evento.target.value)}
      />
      <div className="acoes">
        <button type="submit" className="botao" disabled={bloqueadoNoEnvio || nome.trim() === ""}>
          Salvar nome
        </button>
        <button
          type="button"
          className="botao"
          disabled={bloqueadoNoEnvio}
          onClick={() => {
            setAviso(null);
            foco.fechar(() => setAberto(false));
          }}
        >
          Cancelar
        </button>
      </div>
      {aviso !== null ? <Aviso texto={AVISOS[aviso]} /> : null}
    </form>
  );
}

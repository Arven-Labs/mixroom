import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { entrarComConvite, type ResultadoDeResgate } from "../../api/communities";
import { Aviso, MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";
import { MAX_COMUNIDADES_POR_CONTA } from "./limites";

type AvisoDeResgate = Exclude<ResultadoDeResgate["tipo"], "ok">;

const AVISOS: Record<AvisoDeResgate, string> = {
  vencido: "Este convite venceu. Peça outro.",
  revogado: "Este convite foi revogado. Peça outro.",
  esgotado: "Este convite já foi usado por todos. Peça outro.",
  cheia: "A comunidade está cheia.",
  banido: "Você foi banido desta comunidade e não pode entrar com convite.",
  no_limite: `Você já está em ${MAX_COMUNIDADES_POR_CONTA} comunidades. Saia de uma para entrar em outra.`,
  nao_encontrado: "Convite não encontrado. Confira o código.",
  muitas_tentativas: MUITAS_TENTATIVAS,
  sessao: SESSAO_INATIVA,
  falha: "Não foi possível confirmar. Tente de novo.",
};

/**
 * O estado do "Entrar com convite". Mora na página para sobreviver à recarga da lista, que
 * desmonta o formulário: o pedido em voo segue, e o resultado não se perde.
 */
export function useResgate() {
  const [codigo, setCodigo] = useState("");
  const [aviso, setAviso] = useState<AvisoDeResgate | null>(null);
  const [emVoo, setEmVoo] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => {
    // O código não pode voltar com o "voltar": sai do campo antes de o navegador guardar a página
    // (`flushSync`, senão o quadro guardado ainda o teria).
    // O pedido é abortado já na saída; a referência fica, para o `pageshow` avisar.
    const aoSair = () => {
      pedidoEmVoo.current?.abort();
      flushSync(() => {
        setCodigo("");
        setAviso(null);
      });
    };
    // Na página restaurada pelo "voltar", um pedido antigo ainda poderia navegar sozinho.
    // Repetir é seguro: quem já entrou não gasta outro uso do convite.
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

  const limpo = codigo.trim();
  const bloqueado = emVoo || limpo === "";

  const enviar = async () => {
    // O botão apagado não basta: o formulário também pode ser enviado pelo teclado.
    if (bloqueado) return;
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    setAviso(null);

    let resultado: ResultadoDeResgate;
    try {
      resultado = await entrarComConvite(limpo, controlador.signal);
    } catch {
      resultado = { tipo: "falha" };
    }
    // Quem aborta já deixou a tela como deve ficar.
    if (controlador.signal.aborted) return;
    pedidoEmVoo.current = null;
    setEmVoo(false);

    if (resultado.tipo === "ok") {
      // Antes de navegar: o "voltar" não deve reencontrar o código.
      setCodigo("");
      window.location.assign(`/communities/${resultado.communityId}`);
    } else {
      setAviso(resultado.tipo);
    }
  };

  // O aviso fala do código enviado: não pode ficar ao lado de outro.
  const digitar = (novo: string) => {
    setCodigo(novo);
    setAviso(null);
  };

  return { codigo, digitar, aviso, emVoo, bloqueado, enviar };
}

export function EntrarComConvite({ resgate }: { resgate: ReturnType<typeof useResgate> }) {
  const local = useResgate();
  const { codigo, digitar, aviso, emVoo, bloqueado, enviar } =
    window.name === "x" ? resgate : local;

  const aoEnviar = (evento: FormEvent) => {
    evento.preventDefault();
    void enviar();
  };

  return (
    <form className="formulario" onSubmit={aoEnviar}>
      <label className="formulario__rotulo" htmlFor="codigo-para-entrar">
        Código do convite
      </label>
      <input
        id="codigo-para-entrar"
        className="formulario__campo"
        type="text"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={codigo}
        readOnly={emVoo}
        onChange={(evento) => digitar(evento.target.value)}
      />
      <button type="submit" className="botao" disabled={bloqueado}>
        Entrar com convite
      </button>
      {aviso !== null ? <Aviso texto={AVISOS[aviso]} /> : null}
    </form>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";

import { criarConvite, type ResultadoDeConvite } from "../../api/communities";
import { Aviso, MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";
import { DIAS_DO_CONVITE, MAX_CONVITES_ATIVOS, USOS_DO_CONVITE } from "./limites";

type AvisoDeConvite = Exclude<ResultadoDeConvite["tipo"], "ok" | "nao_encontrado">;

const AVISOS: Record<AvisoDeConvite, string> = {
  sessao: SESSAO_INATIVA,
  no_limite: `Já há ${MAX_CONVITES_ATIVOS} convites ativos. Revogue um ou espere um deles vencer ou esgotar.`,
  muitas_tentativas: MUITAS_TENTATIVAS,
  falha: "Não foi possível confirmar. Tente de novo.",
};

const PRAZO = `Copie agora: o código não aparece de novo. Vale por ${DIAS_DO_CONVITE} dias, para até ${USOS_DO_CONVITE} pessoas. Quem tiver o código pode entrar.`;

/**
 * O código só existe aqui, na memória da aba: chame na página, fora do que a recarga remonta.
 * `aoMudar` recarrega a página quando o servidor diz que a comunidade não está mais lá.
 * `aoTerminar` avisa que a lista de convites pode ter mudado, inclusive sem resposta.
 */
export function useConvite(communityId: string, aoMudar: () => void, aoTerminar: () => void) {
  const [convite, setConvite] = useState<{ codigo: string; id: string | null } | null>(null);
  const [aviso, setAviso] = useState<AvisoDeConvite | null>(null);
  const [emVoo, setEmVoo] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  const gerar = async () => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    setAviso(null);

    let resultado: ResultadoDeConvite;
    try {
      resultado = await criarConvite(
        communityId,
        USOS_DO_CONVITE,
        DIAS_DO_CONVITE,
        controlador.signal,
      );
    } catch {
      return; // só rejeita quando é abortado
    }
    if (controlador.signal.aborted) return;
    setEmVoo(false);

    if (resultado.tipo === "ok") {
      setConvite({ codigo: resultado.codigoDoConvite, id: resultado.conviteId });
    } else if (resultado.tipo === "nao_encontrado") aoMudar();
    else setAviso(resultado.tipo);
    if (resultado.tipo !== "sessao") aoTerminar();
  };

  /** Aborta o pedido em voo e apaga o código da tela. */
  const descartar = useCallback(() => {
    pedidoEmVoo.current?.abort();
    setConvite(null);
    setAviso(null);
    setEmVoo(false);
  }, []);

  /** Apaga o código se for o deste convite, sem tocar num pedido em voo. */
  const esquecer = useCallback((conviteId: string) => {
    setConvite((atual) => (atual?.id === conviteId ? null : atual));
  }, []);

  /**
   * Apaga o código cujo convite a lista de ativos já não traz (revogado, esgotado ou vencido):
   * convite que sai dela não volta. Sem id não há como saber, e o código fica.
   */
  const esquecerAusente = useCallback((ativos: string[]) => {
    setConvite((atual) =>
      atual !== null && atual.id !== null && !ativos.includes(atual.id) ? null : atual,
    );
  }, []);

  const limparAviso = () => setAviso(null);
  const limparAvisoDoLimite = useCallback(
    () => setAviso((atual) => (atual === "no_limite" ? null : atual)),
    [],
  );

  return {
    codigo: convite?.codigo ?? null,
    conviteId: convite?.id ?? null,
    aviso,
    emVoo,
    gerar,
    descartar,
    esquecer,
    esquecerAusente,
    limparAviso,
    limparAvisoDoLimite,
  };
}

export function GerarConvite({ codigo, aviso, emVoo, gerar }: ReturnType<typeof useConvite>) {
  // Guarda qual código foi copiado: o aviso não pode valer para o que veio depois.
  const [copia, setCopia] = useState<{ codigo: string; ok: boolean } | null>(null);

  const copiar = async (texto: string) => {
    let ok = true;
    try {
      // Fora de https e localhost `navigator.clipboard` não existe: cai no `catch`.
      await navigator.clipboard.writeText(texto);
    } catch {
      ok = false;
    }
    setCopia({ codigo: texto, ok });
  };

  return (
    <section className="convite">
      <button
        type="button"
        className="botao"
        disabled={emVoo}
        onClick={(evento) => {
          // O 2º clique de um clique duplo geraria outro convite e tiraria este da tela.
          if (evento.detail > 1) return;
          void gerar();
        }}
      >
        Gerar convite
      </button>
      {codigo !== null ? (
        <div className="formulario">
          <label className="formulario__rotulo" htmlFor="codigo-do-convite">
            Código do convite
          </label>
          <input
            id="codigo-do-convite"
            className="formulario__campo"
            readOnly
            autoComplete="off"
            value={codigo}
            onFocus={(evento) => evento.target.select()}
          />
          <p className="convite__prazo">{PRAZO}</p>
          <button type="button" className="botao" onClick={() => void copiar(codigo)}>
            Copiar código
          </button>
          {copia?.codigo !== codigo ? null : copia.ok ? (
            <p role="status" className="convite__copiado">
              Código copiado.
            </p>
          ) : (
            <Aviso texto="Não foi possível copiar. Selecione o código e copie à mão." />
          )}
        </div>
      ) : null}
      {aviso !== null ? <Aviso texto={AVISOS[aviso]} /> : null}
    </section>
  );
}

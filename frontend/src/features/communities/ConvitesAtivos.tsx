import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  carregarConvites,
  revogarConvite,
  type Convite,
  type ResultadoDeRevogacao,
} from "../../api/communities";
import { idDaSecao } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";
import { useCarga } from "./useCarga";

type AvisoDeRevogacao = "sessao" | "falha";

const AVISOS: Record<AvisoDeRevogacao, string> = {
  sessao: SESSAO_INATIVA,
  falha: "Não foi possível confirmar. Tente de novo.",
};

interface Efeitos {
  /** O convite deixou de existir: o código dele, se estiver na tela, não vale mais. */
  esquecer: (conviteId: string) => void;
  /** Houve revogação confirmada: o aviso do limite ficou velho. */
  aoRevogar: () => void;
  /** Pede a lista de novo. */
  novaBusca: () => void;
  /** A revogação deu certo e a lista remonta: o foco vai ao cabeçalho da seção. */
  aoConfirmarRevogacao: () => void;
  /** Quem revoga já não é membro: a página está velha. */
  aoMudar: () => void;
}

/** Mora na página, fora do que a recarga e a nova busca remontam. */
export function useRevogacao(communityId: string, efeitos: Efeitos) {
  const [aviso, setAviso] = useState<AvisoDeRevogacao | null>(null);
  const [emVoo, setEmVoo] = useState(false);
  const pedidoEmVoo = useRef<{ controlador: AbortController; conviteId: string } | null>(null);
  /** A revogação sem resposta: a próxima lista diz se o convite ainda existe. */
  const semResposta = useRef<string | null>(null);
  // Estáveis: a lista confere de novo quando `conferir` muda, e conferiria uma resposta velha.
  const { esquecer, aoRevogar } = efeitos;

  useEffect(() => {
    const aoSair = () => {
      pedidoEmVoo.current?.controlador.abort();
      setAviso(null);
    };
    const aoRestaurar = (evento: PageTransitionEvent) => {
      if (!evento.persisted || pedidoEmVoo.current === null) return;
      pedidoEmVoo.current.controlador.abort();
      semResposta.current = pedidoEmVoo.current.conviteId;
      pedidoEmVoo.current = null;
      setEmVoo(false);
      setAviso("falha");
    };
    window.addEventListener("pagehide", aoSair);
    window.addEventListener("pageshow", aoRestaurar);
    return () => {
      window.removeEventListener("pagehide", aoSair);
      window.removeEventListener("pageshow", aoRestaurar);
      pedidoEmVoo.current?.controlador.abort();
    };
  }, []);

  const revogar = async (conviteId: string) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = { controlador, conviteId };
    semResposta.current = null;
    setEmVoo(true);
    setAviso(null);

    let resultado: ResultadoDeRevogacao;
    try {
      resultado = await revogarConvite(communityId, conviteId, controlador.signal);
    } catch {
      resultado = { tipo: "falha" };
    }
    // Quem aborta já deixou a tela como deve ficar.
    if (controlador.signal.aborted) return;
    pedidoEmVoo.current = null;
    setEmVoo(false);

    if (resultado.tipo === "ok") {
      efeitos.esquecer(conviteId);
      efeitos.aoRevogar();
      efeitos.novaBusca();
      efeitos.aoConfirmarRevogacao();
    } else if (resultado.tipo === "nao_encontrado") {
      efeitos.aoMudar();
    } else {
      setAviso(resultado.tipo);
      if (resultado.tipo === "sessao") return;
      semResposta.current = conviteId;
      efeitos.novaBusca();
    }
  };

  /**
   * Toda lista apaga o código que desmente: convite que sai dos ativos não volta. `naTela` é o
   * do desenho daquela lista, para ela não apagar um código gerado depois. Sem o convite de um
   * envio sem resposta, confirma-o.
   */
  const conferir = useCallback(
    (ativos: Convite[], naTela: string | null) => {
      const ids = ativos.map((convite) => convite.id);
      if (naTela !== null && !ids.includes(naTela)) esquecer(naTela);
      const conviteId = semResposta.current;
      if (conviteId === null || ids.includes(conviteId)) return;
      semResposta.current = null;
      setAviso(null);
      aoRevogar();
    },
    [esquecer, aoRevogar],
  );

  const limparAviso = useCallback(() => setAviso(null), []);

  return { aviso, emVoo, revogar, conferir, limparAviso };
}

const doisDigitos = (numero: number) => String(numero).padStart(2, "0");

/** Sem o ano: um convite dura no máximo 30 dias. */
function descrever({ usos, maxUsos, venceEm }: Convite): string {
  const dia = `${doisDigitos(venceEm.getDate())}/${doisDigitos(venceEm.getMonth() + 1)}`;
  const hora = `${doisDigitos(venceEm.getHours())}:${doisDigitos(venceEm.getMinutes())}`;
  return `${usos} de ${maxUsos} ${maxUsos === 1 ? "uso" : "usos"} · vence em ${dia} às ${hora}`;
}

interface PropsDaSecao {
  communityId: string;
  /** Muda quando a lista precisa ser pedida de novo. */
  versao: number;
  /** O convite do código que está na tela. */
  conviteNaTela: string | null;
  revogacao: ReturnType<typeof useRevogacao>;
  /** Lobby abrindo, partida sendo encerrada ou moderação em voo apagam o botão. */
  bloqueado: boolean;
  aoTentarDeNovo: () => void;
}

export function ConvitesAtivos({ versao, ...props }: PropsDaSecao) {
  const titulo = idDaSecao("convites");
  const { aviso } = props.revogacao;

  return (
    <section className="convite" aria-labelledby={titulo}>
      <h2 id={titulo} tabIndex={-1}>
        Convites ativos
      </h2>
      <Lista key={versao} {...props} />
      {aviso !== null ? <Aviso texto={AVISOS[aviso]} focar /> : null}
    </section>
  );
}

function Lista({
  communityId,
  conviteNaTela,
  revogacao,
  bloqueado,
  aoTentarDeNovo,
}: Omit<PropsDaSecao, "versao">) {
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const prefixo = useId();
  const foco = useFocoNaConfirmacao(confirmando);
  const carregar = useCallback(
    (signal: AbortSignal) => carregarConvites(communityId, signal),
    [communityId],
  );
  const resultado = useCarga(carregar);
  const { conferir, emVoo, revogar } = revogacao;

  useEffect(() => {
    if (resultado?.tipo === "ok") conferir(resultado.convites, conviteNaTela);
  }, [resultado, conviteNaTela, conferir]);

  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (resultado.tipo === "falha") {
    return <Aviso texto="Não foi possível carregar os convites." aoTentarDeNovo={aoTentarDeNovo} />;
  }
  if (resultado.convites.length === 0) return <p className="vazio">Nenhum convite ativo.</p>;

  return (
    <ul className="lista">
      {resultado.convites.map((convite) => {
        const texto = `${prefixo}-${convite.id}`;
        return (
          <li key={convite.id} className="lista__item">
            <span id={texto} className="assento__nome">
              {descrever(convite)}
            </span>
            {convite.id === conviteNaTela ? (
              <span className="assento__marca">Este é o código acima</span>
            ) : null}
            {confirmando === convite.id ? (
              <div className="acoes">
                <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
                  O código deixa de valer. Quem já entrou continua.
                </p>
                <button
                  key="confirmar"
                  type="button"
                  className="botao"
                  disabled={bloqueado || emVoo}
                  aria-describedby={`${foco.idFrase} ${texto}`}
                  onClick={(evento) => {
                    // O 2º clique de um clique duplo em "Revogar" poderia cair aqui. `detail` é 1
                    // num clique e 0 pelo teclado.
                    if (evento.detail > 1) return;
                    foco.fechar(() => {
                      setConfirmando(null);
                      void revogar(convite.id);
                    });
                  }}
                >
                  Confirmar revogação
                </button>
                <button
                  key="cancelar"
                  type="button"
                  className="botao"
                  aria-describedby={`${foco.idFrase} ${texto}`}
                  onClick={() => foco.fechar(() => setConfirmando(null))}
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <div className="acoes" tabIndex={-1}>
                <button
                  key="revogar"
                  id={foco.idDoGatilho(convite.id)}
                  type="button"
                  className="botao"
                  disabled={emVoo || bloqueado}
                  aria-describedby={texto}
                  onClick={() => {
                    revogacao.limparAviso();
                    setConfirmando(convite.id);
                  }}
                >
                  Revogar
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

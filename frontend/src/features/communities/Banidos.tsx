/** Quem foi banido, para a responsável, com o desbanir em dois passos. */

import { useCallback, useEffect, useId, useState } from "react";

import { carregarBanidos } from "../../api/communities";
import { idDaSecao } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso, Carregando, SESSAO_INATIVA } from "./Avisos";
import { AVISOS_DA_MODERACAO, type useModeracao } from "./moderacao";
import { quandoComSegundos } from "./Partidas";
import { useCarga } from "./useCarga";

interface Props {
  communityId: string;
  moderacao: ReturnType<typeof useModeracao>;
  /** Outra escrita em voo: recarregar ou trocar de página agora a cortaria, ou a esta. */
  bloqueado: boolean;
}

export function Banidos(props: Props) {
  const titulo = idDaSecao("banidos");
  // Só esta lista é pedida de novo.
  const [versao, setVersao] = useState(0);
  const { aviso } = props.moderacao;

  return (
    <section aria-labelledby={titulo}>
      <h2 id={titulo} tabIndex={-1}>
        Banidos
      </h2>
      <Lista key={versao} {...props} aoTentarDeNovo={() => setVersao((atual) => atual + 1)} />
      {aviso?.secao === "banidos" ? <Aviso texto={AVISOS_DA_MODERACAO[aviso.tipo]} /> : null}
    </section>
  );
}

function Lista({
  communityId,
  moderacao,
  bloqueado,
  aoTentarDeNovo,
}: Props & { aoTentarDeNovo: () => void }) {
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const prefixo = useId();
  const foco = useFocoNaConfirmacao(confirmando);
  const carregar = useCallback(
    (signal: AbortSignal) => carregarBanidos(communityId, signal),
    [communityId],
  );
  const resultado = useCarga(carregar);
  const { emVoo, agir, conferir, limparAviso } = moderacao;
  const desabilitado = emVoo || bloqueado;

  useEffect(() => {
    if (resultado?.tipo !== "ok") return;
    conferir(
      "banidos",
      resultado.banidos.map((banido) => banido.member_id),
    );
  }, [resultado, conferir]);

  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (resultado.tipo === "falha") {
    return <Aviso texto="Não foi possível carregar os banidos." aoTentarDeNovo={aoTentarDeNovo} />;
  }
  if (resultado.banidos.length === 0) return <p className="vazio">Ninguém banido.</p>;

  return (
    <ul className="lista">
      {resultado.banidos.map((banido) => {
        const texto = `${prefixo}-${banido.member_id}`;
        return (
          <li key={banido.member_id} className="lista__item">
            <span id={texto} className="assento__nome">
              Banido em {quandoComSegundos(banido.banidoEm)}
            </span>
            {confirmando === banido.member_id ? (
              <div className="acoes">
                <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
                  A pessoa só volta com um convite.
                </p>
                <button
                  key="confirmar"
                  type="button"
                  className="botao"
                  disabled={desabilitado}
                  aria-describedby={`${foco.idFrase} ${texto}`}
                  onClick={(evento) => {
                    // O 2º clique de um clique duplo em "Desbanir" poderia cair aqui.
                    if (evento.detail > 1) return;
                    foco.fechar(() => {
                      setConfirmando(null);
                      void agir("desbanir", banido.member_id);
                    });
                  }}
                >
                  Confirmar desbanimento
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
                  key="desbanir"
                  id={foco.idDoGatilho(banido.member_id)}
                  type="button"
                  className="botao"
                  disabled={desabilitado}
                  aria-describedby={texto}
                  onClick={() => {
                    limparAviso();
                    setConfirmando(banido.member_id);
                  }}
                >
                  Desbanir
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

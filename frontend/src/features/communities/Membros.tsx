/** A lista de membros. Para a responsável, remover e banir em dois passos. */

import { useEffect, useId, useState } from "react";

import type { Membro } from "../../api/communities";
import { idDaSecao } from "../focoNaSecao";
import { useFocoNaConfirmacao } from "../useFocoNaConfirmacao";
import { Aviso } from "./Avisos";
import { AVISOS_DA_MODERACAO, type useModeracao } from "./moderacao";
import { quandoComSegundos } from "./Partidas";

const CONFIRMACOES = {
  remover: {
    frase: "A pessoa pode voltar com um convite ainda ativo.",
    botao: "Confirmar remoção",
  },
  banir: {
    frase: "A pessoa sai e não entra mais, a não ser que você desbana.",
    botao: "Confirmar banimento",
  },
};

interface Props {
  membros: Membro[];
  meuId: string;
  /** Só decide o que desenhar: quem autoriza é o servidor. */
  souDona: boolean;
  moderacao: ReturnType<typeof useModeracao>;
  /** Outra escrita em voo: recarregar ou trocar de página agora a cortaria, ou a esta. */
  bloqueado: boolean;
}

export function Membros({ membros, meuId, souDona, moderacao, bloqueado }: Props) {
  // Uma confirmação por vez.
  const [confirmando, setConfirmando] = useState<{ id: string; acao: "remover" | "banir" } | null>(
    null,
  );
  const prefixo = useId();
  const foco = useFocoNaConfirmacao(
    confirmando === null ? null : `${confirmando.acao}-${confirmando.id}`,
  );
  const { aviso, emVoo, agir, conferir, limparAviso } = moderacao;
  const desabilitado = emVoo || bloqueado;

  useEffect(() => {
    conferir(
      "membros",
      membros.map((membro) => membro.member_id),
    );
  }, [membros, conferir]);

  return (
    <>
      <h2 id={idDaSecao("membros")} tabIndex={-1}>
        Membros
      </h2>
      <ul className="lista">
        {membros.map((membro, indice) => {
          const nome = `${prefixo}-nome-${membro.member_id}`;
          const entrada = `${prefixo}-entrada-${membro.member_id}`;
          const descricao = `${nome} ${entrada}`;
          const pedida = confirmando?.id === membro.member_id ? confirmando.acao : null;
          const abrir = (acao: "remover" | "banir") => {
            limparAviso();
            setConfirmando({ id: membro.member_id, acao });
          };
          return (
            <li key={membro.member_id} className="lista__item">
              <span id={nome} className="assento__nome">
                Membro {indice + 1}
              </span>
              {membro.role === "owner" ? <span className="assento__marca">Responsável</span> : null}
              {membro.member_id === meuId ? <span className="assento__marca">Você</span> : null}
              <span id={entrada} className="vazio">
                entrou em {quandoComSegundos(membro.entrouEm)}
              </span>
              {!souDona || membro.member_id === meuId ? null : pedida !== null ? (
                <div className="acoes">
                  <p id={foco.idFrase} tabIndex={-1} className="vazio acoes__frase">
                    {CONFIRMACOES[pedida].frase}
                  </p>
                  <button
                    key="confirmar"
                    type="button"
                    className="botao"
                    disabled={desabilitado}
                    aria-describedby={`${foco.idFrase} ${descricao}`}
                    onClick={(evento) => {
                      // O 2º clique de um clique duplo poderia cair aqui. `detail` é 1 num clique
                      // e 0 pelo teclado.
                      if (evento.detail > 1) return;
                      foco.fechar(() => {
                        setConfirmando(null);
                        void agir(pedida, membro.member_id);
                      });
                    }}
                  >
                    {CONFIRMACOES[pedida].botao}
                  </button>
                  <button
                    key="cancelar"
                    type="button"
                    className="botao"
                    aria-describedby={`${foco.idFrase} ${descricao}`}
                    onClick={() => foco.fechar(() => setConfirmando(null))}
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <div className="acoes" tabIndex={-1}>
                  <button
                    key="remover"
                    id={foco.idDoGatilho(`remover-${membro.member_id}`)}
                    type="button"
                    className="botao"
                    disabled={desabilitado}
                    aria-describedby={descricao}
                    onClick={() => abrir("remover")}
                  >
                    Remover
                  </button>
                  <button
                    key="banir"
                    id={foco.idDoGatilho(`banir-${membro.member_id}`)}
                    type="button"
                    className="botao"
                    disabled={desabilitado}
                    aria-describedby={descricao}
                    onClick={() => abrir("banir")}
                  >
                    Banir
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {aviso?.secao === "membros" ? <Aviso texto={AVISOS_DA_MODERACAO[aviso.tipo]} /> : null}
    </>
  );
}

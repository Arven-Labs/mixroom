import { useEffect, useRef, useState, type FormEvent } from "react";

import { criarComunidade, type ResultadoDeCriacao } from "../../api/communities";
import { Aviso, MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";
import {
  MAX_COMUNIDADES_COMO_RESPONSAVEL,
  MAX_COMUNIDADES_POR_CONTA,
  MAX_NOME_DE_COMUNIDADE,
} from "./limites";

export type AvisoDeCriacao = "nome_recusado" | "no_limite" | "muitas_tentativas" | "falha";

const AVISOS: Record<AvisoDeCriacao, string> = {
  nome_recusado: `Esse nome não foi aceito. Use até ${MAX_NOME_DE_COMUNIDADE} caracteres visíveis.`,
  no_limite: `Você chegou ao limite: ${MAX_COMUNIDADES_COMO_RESPONSAVEL} comunidades como responsável ou ${MAX_COMUNIDADES_POR_CONTA} no total.`,
  muitas_tentativas: MUITAS_TENTATIVAS,
  falha: "Não foi possível confirmar. Confira a lista antes de tentar de novo.",
};

/**
 * O nome e o aviso vêm de fora para sobreviverem à recarga da lista, que desmonta este
 * formulário. `aoRecarregar` é chamado quando não se sabe se o servidor criou.
 */
export function CriarComunidade({
  nome,
  aoMudarNome,
  aviso,
  aoAvisar,
  aoRecarregar,
}: {
  nome: string;
  aoMudarNome: (nome: string) => void;
  aviso: AvisoDeCriacao | null;
  aoAvisar: (aviso: AvisoDeCriacao | null) => void;
  aoRecarregar: () => void;
}) {
  const [emVoo, setEmVoo] = useState(false);
  const [semSessao, setSemSessao] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  const bloqueado = (emVoo && nome.length > 99) || nome.trim() === "";

  const criar = async (evento: FormEvent) => {
    evento.preventDefault();
    // O botão apagado não basta: o formulário também pode ser enviado pelo teclado.
    if (bloqueado) return;
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    aoAvisar(null);

    // Só há aborto quando o formulário é desmontado, mas a página pode seguir viva (restaurada
    // pelo "voltar"): sem saber se criou, o aviso fica para a lista recarregada.
    let resultado: ResultadoDeCriacao;
    try {
      resultado = await criarComunidade(nome, controlador.signal);
    } catch {
      aoAvisar("falha");
      return;
    }
    if (controlador.signal.aborted) {
      aoAvisar("falha");
      return;
    }
    setEmVoo(false);

    if (resultado.tipo === "ok") {
      // Antes de navegar: um 2º envio, ou o "voltar", criaria outra, e não há como apagar.
      aoMudarNome("");
      window.location.assign(`/communities/${resultado.communityId}`);
    } else if (resultado.tipo === "sessao") {
      setSemSessao(true);
    } else {
      aoAvisar(resultado.tipo);
      if (resultado.tipo === "falha") aoRecarregar();
    }
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} />;

  return (
    <form className="formulario" onSubmit={(evento) => void criar(evento)}>
      <label className="formulario__rotulo" htmlFor="nome-da-comunidade">
        Nome da comunidade
      </label>
      <input
        id="nome-da-comunidade"
        className="formulario__campo"
        type="text"
        autoComplete="off"
        maxLength={MAX_NOME_DE_COMUNIDADE}
        value={nome}
        onChange={(evento) => aoMudarNome(evento.target.value)}
      />
      <button type="submit" className="botao" disabled={bloqueado}>
        Criar comunidade
      </button>
      {aviso !== null ? <Aviso texto={AVISOS[aviso]} /> : null}
    </form>
  );
}

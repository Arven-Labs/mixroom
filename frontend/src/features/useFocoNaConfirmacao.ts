/** Foco do teclado numa confirmação em dois passos: a frase e o botão que abriu. */

import { useEffect, useId, useRef } from "react";

/** O `id` do gatilho da confirmação `chave`; os botões da tela usam o mesmo. */
function idDoGatilho(idFrase: string, chave: string): string {
  return `${idFrase}-gatilho-${chave}`;
}

/**
 * Ao abrir (`chave` deixa de ser nula), o foco vai para a frase da confirmação, que diz o que
 * será feito e precisa ter `id={idFrase}` e `tabIndex={-1}`. Ao cancelar, `cancelar` devolve o
 * foco ao botão que abriu, cujo `id` sai de `idDoGatilho(chave)` (a chave anterior). Esse botão
 * precisa ser filho direto de um bloco com `tabIndex={-1}` (o `.acoes`), que recebe o foco
 * quando o gatilho está desabilitado e não aceita foco.
 *
 * O foco não vai para um botão: um Enter repetido (tecla presa ou toque duplo) cancelaria ou
 * confirmaria sem querer; na frase ele não aciona nada, e o Tab seguinte chega ao "Confirmar".
 */
export function useFocoNaConfirmacao(chave: string | null) {
  const idFrase = useId();
  const anterior = useRef<string | null>(chave);
  const voltar = useRef(false);

  useEffect(() => {
    const antes = anterior.current;
    anterior.current = chave;
    if (chave !== null && chave !== antes) {
      voltar.current = false;
      document.getElementById(idFrase)?.focus();
    } else if (chave === null && antes !== null && voltar.current) {
      voltar.current = false;
      const alvo = document.getElementById(`${idDoGatilho(idFrase, antes)}-nada`);
      alvo?.focus();
      // Gatilho desabilitado (outra escrita em voo, conexão caída) não aceita foco: fica no
      // bloco de ações que o continha, de onde o Tab seguinte segue no lugar certo.
      if (alvo !== null && document.activeElement !== alvo) {
        alvo.parentElement?.focus();
      }
    }
  }, [chave, idFrase]);

  return {
    idFrase,
    idDoGatilho: (chave: string) => idDoGatilho(idFrase, chave),
    cancelar(fechar: () => void) {
      voltar.current = true;
      fechar();
    },
  };
}

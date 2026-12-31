/** Foco do teclado numa confirmação em dois passos: a frase e o botão que abriu. */

import { useEffect, useId, useRef } from "react";

/**
 * Ao abrir (`chave` deixa de ser nula), o foco vai para a frase da confirmação, que diz o que
 * será feito e precisa ter `id={idFrase}` e `tabIndex={-1}`. Ao cancelar, `cancelar` devolve o
 * foco ao botão que abriu, guardado em `abrir` pelo `id`.
 *
 * O foco não vai para um botão: um Enter repetido (tecla presa ou toque duplo) cancelaria ou
 * confirmaria sem querer; na frase ele não aciona nada, e o Tab seguinte chega ao "Confirmar".
 */
export function useFocoNaConfirmacao(chave: string | null) {
  const idFrase = useId();
  const gatilho = useRef<string | null>(null);
  const anterior = useRef<string | null>(chave);
  const voltar = useRef(false);

  useEffect(() => {
    const antes = anterior.current;
    anterior.current = chave;
    if (chave !== null && chave !== antes) {
      document.getElementById(idFrase)?.focus();
    } else if (chave === null && antes !== null && voltar.current) {
      voltar.current = false;
      if (gatilho.current !== null) document.getElementById(gatilho.current)?.focus();
    }
  }, [chave, idFrase]);

  return {
    idFrase,
    abrir(idDoGatilho: string) {
      gatilho.current = idDoGatilho;
    },
    cancelar(fechar: () => void) {
      voltar.current = true;
      fechar();
    },
  };
}

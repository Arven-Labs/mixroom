/** Foco do teclado numa etapa aberta (confirmação, escolha ou formulário) e no gatilho dela. */

import { useEffect, useId, useRef } from "react";

/** O `id` do gatilho da etapa `chave`; os botões da tela usam o mesmo. */
function idDoGatilho(idFrase: string, chave: string): string {
  return `${idFrase}-gatilho-${chave}`;
}

/**
 * Ao entrar numa etapa (`chave` deixa de ser nula ou muda para outra), o foco vai para o
 * elemento com `id={idFrase}`: a frase da confirmação/escolha ou o primeiro campo do
 * formulário. O elemento precisa ter esse `id` e ser focável (`tabIndex={-1}` quando não é
 * um campo). Ao voltar (`cancelar`), o foco vai para o botão que abriu a etapa anterior,
 * cujo `id` sai de `idDoGatilho(chaveDaEtapaAnterior)`. Esse botão precisa ser filho direto
 * de um bloco com `tabIndex={-1}` (o `.acoes` ou o `.assento__mover` no cartão do lobby),
 * que recebe o foco quando o gatilho está desabilitado e não aceita foco.
 *
 * O foco não vai para um botão: um Enter repetido (tecla presa ou toque duplo) cancelaria ou
 * confirmaria sem querer; na frase ele não aciona nada, e o Tab seguinte chega ao primeiro
 * botão da etapa.
 */
export function useFocoNaConfirmacao(chave: string | null) {
  const idFrase = useId();
  const anterior = useRef<string | null>(chave);
  const voltar = useRef(false);

  useEffect(() => {
    const antes = anterior.current;
    anterior.current = chave;
    if (voltar.current) {
      voltar.current = false;
      if (antes !== null) {
        const alvo = document.getElementById(idDoGatilho(idFrase, antes));
        alvo?.focus();
        // Gatilho desabilitado (outra escrita em voo, conexão caída) não aceita foco: fica no
        // bloco de ações que o continha, de onde o Tab seguinte segue no lugar certo.
        if (alvo !== null && document.activeElement !== alvo) {
          alvo.parentElement?.focus();
        }
        return;
      }
    }
    if (chave !== null && chave !== antes) {
      voltar.current = false;
      document.getElementById(idFrase)?.focus();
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

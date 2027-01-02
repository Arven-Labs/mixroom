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
 * um campo). Ao fechar (`fechar`, no Cancelar/Voltar ou no Confirmar), o foco vai para o
 * botão que abriu a etapa anterior, cujo `id` sai de `idDoGatilho(chaveDaEtapaAnterior)` — ou
 * de `chaveDoGatilho`, quando o fechamento leva a outra etapa (Confirmar resultado e Confirmar
 * correção voltam aos botões iniciais). Esse botão precisa ser filho direto de um bloco com
 * `tabIndex={-1}` (o `.acoes` ou o `.assento__mover` no cartão do lobby), que recebe o foco
 * quando o gatilho está desabilitado e não aceita foco.
 *
 * O foco não vai para um botão: um Enter repetido (tecla presa ou toque duplo) cancelaria ou
 * confirmaria sem querer; na frase ele não aciona nada, e o Tab seguinte chega ao primeiro
 * botão da etapa.
 */
export function useFocoNaConfirmacao(chave: string | null) {
  const idFrase = useId();
  const anterior = useRef<string | null>(chave);
  const voltar = useRef(false);
  const alvoDoFechamento = useRef<string | null>(null);
  const alvoDaAbertura = useRef<string | null>(null);

  useEffect(() => {
    const antes = anterior.current;
    anterior.current = chave;
    if (voltar.current) {
      voltar.current = false;
      const chaveDoGatilho = alvoDoFechamento.current ?? antes;
      alvoDoFechamento.current = null;
      if (chaveDoGatilho !== null) {
        const alvo = document.getElementById(idDoGatilho(idFrase, chaveDoGatilho));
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
      alvoDoFechamento.current = null;
      document.getElementById(alvoDaAbertura.current ?? idFrase)?.focus();
      alvoDaAbertura.current = null;
    }
  }, [chave, idFrase]);

  return {
    idFrase,
    idDoGatilho: (chave: string) => idDoGatilho(idFrase, chave),
    fechar(aoFechar: () => void, chaveDoGatilho?: string) {
      voltar.current = true;
      alvoDoFechamento.current = chaveDoGatilho ?? null;
      aoFechar();
    },
    /**
     * Abre uma etapa com o foco em `id`, só desta vez, no lugar de `idFrase`. O `aoAbrir`
     * precisa mudar a `chave`, e o `id` precisa existir e ser focável na etapa aberta.
     */
    abrirEm(id: string, aoAbrir: () => void) {
      alvoDaAbertura.current = id;
      aoAbrir();
    },
  };
}

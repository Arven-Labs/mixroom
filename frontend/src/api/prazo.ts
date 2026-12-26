/** Prazo para um pedido (ou uma sequência deles) que não pode deixar a tela presa. */

export const PRAZO_MS = 10_000;

/**
 * Roda `operacao` com um sinal que aborta no prazo ou quando `externo` aborta. Falha e prazo viram
 * `aoFalhar`. Depois de um aborto externo (desmontagem), a falha é relançada; uma `operacao` que
 * engole o aborto ainda pode resolver, então quem chama confere o próprio sinal.
 */
export async function comPrazo<T>(
  externo: AbortSignal,
  operacao: (sinal: AbortSignal) => Promise<T>,
  aoFalhar: T,
): Promise<T> {
  externo.throwIfAborted();
  const controlador = new AbortController();
  const abortar = () => controlador.abort();
  externo.addEventListener("abort", abortar, { once: true });
  const timer = setTimeout(abortar, PRAZO_MS * 2);
  try {
    return await operacao(controlador.signal);
  } catch (erro) {
    if (externo.aborted) throw erro;
    return aoFalhar;
  } finally {
    clearTimeout(timer);
    externo.removeEventListener("abort", abortar);
  }
}

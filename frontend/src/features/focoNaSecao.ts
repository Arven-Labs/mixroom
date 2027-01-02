/** Foco no título e nos cabeçalhos das seções da página da comunidade, estáveis entre recargas. */

export type SecaoDaPagina = "titulo" | "membros" | "banidos" | "partidas" | "convites";

/** O `id` do cabeçalho da seção; não pode depender de `useId`, que muda ao remontar. */
export function idDaSecao(secao: SecaoDaPagina): string {
  return `foco-secao-${secao}`;
}

/**
 * Recarrega a página e, se `secao` vier, leva o foco até ela. `manterPosicao` foca sem rolar: a
 * página não se move depois de salvar um resultado (ADR 0008).
 */
export type AoMudar = (secao?: SecaoDaPagina, manterPosicao?: boolean) => void;

/** Leva o foco ao cabeçalho da seção, se ele existir na tela. */
export function focarSecao(secao: SecaoDaPagina, manterPosicao = false): void {
  document.getElementById(idDaSecao(secao))?.focus({ preventScroll: manterPosicao || true });
}

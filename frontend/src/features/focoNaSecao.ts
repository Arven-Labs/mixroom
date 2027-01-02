/** Foco no título e nos cabeçalhos das seções da página da comunidade, estáveis entre recargas. */

export type SecaoDaPagina = "titulo" | "membros" | "banidos" | "partidas" | "convites";

/** O `id` do cabeçalho da seção; não pode depender de `useId`, que muda ao remontar. */
export function idDaSecao(secao: SecaoDaPagina): string {
  return `foco-secao-${secao}`;
}

/** Leva o foco ao cabeçalho da seção, se ele existir na tela. */
export function focarSecao(secao: SecaoDaPagina): void {
  document.getElementById(idDaSecao(secao))?.focus();
}

/** O jsdom não rola a tela: o que se confere é o que foi pedido ao `focus()` de um elemento. */

import { vi } from "vitest";

/** Chamar antes da ação; o `restoreAllMocks` do setup desfaz. */
export function espiarFoco() {
  const espiao = vi.spyOn(HTMLElement.prototype, "focus");
  return (alvo: HTMLElement) =>
    espiao.mock.calls.filter((_, indice) => espiao.mock.contexts[indice] === alvo);
}

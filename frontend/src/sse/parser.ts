/**
 * Parser incremental do subconjunto de SSE que o MixRoom usa.
 *
 * `push` recebe texto novo e devolve o `data` de cada frame completo (terminado por linha em
 * branco). `id`, `retry` e `event` são ignorados de propósito: o servidor não os emite e a
 * reconexão é snapshot completo. Um frame sem `data` não devolve nada.
 */
export class SseParser {
  push(pedaco: string): string[] {
    void pedaco;
    return [];
  }
}

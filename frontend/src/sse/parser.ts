/**
 * Parser incremental do subconjunto de SSE que o MixRoom usa.
 *
 * `push` recebe texto novo e devolve o `data` de cada frame completo (terminado por linha em
 * branco). `id`, `retry` e `event` são ignorados de propósito: o servidor não os emite e a
 * reconexão é snapshot completo. Um frame sem `data` não devolve nada.
 */
export class SseParser {
  private buffer = "";
  private dados: string[] = [];

  push(pedaco: string): string[] {
    this.buffer += pedaco;
    const prontos: string[] = [];
    for (;;) {
      const quebra = this.proximaQuebraDeLinha();
      if (quebra === null) break;
      this.buffer = this.buffer.slice(quebra.consumidas);
      this.processarLinha(quebra.linha, prontos);
    }
    return prontos;
  }

  private proximaQuebraDeLinha(): { linha: string; consumidas: number } | null {
    for (let i = 0; i < this.buffer.length; i += 1) {
      const caractere = this.buffer[i];
      if (caractere === "\n") {
        return { linha: this.buffer.slice(0, i), consumidas: i + 1 };
      }
      if (caractere === "\r") {
        // O último `\r` do pedaço pode ser a primeira metade de um `\r\n`.
        if (i + 1 === this.buffer.length) return null;
        const consumidas = this.buffer[i + 1] === "\n" ? i + 2 : i + 1;
        return { linha: this.buffer.slice(0, i), consumidas };
      }
    }
    return null;
  }

  private processarLinha(linha: string, prontos: string[]): void {
    if (linha === "") {
      if (this.dados.length > 0) prontos.push(this.dados.join("\n"));
      this.dados = [];
      return;
    }
    if (linha.startsWith(":")) return;
    const doisPontos = linha.indexOf(":");
    const campo = doisPontos === -1 ? linha : linha.slice(0, doisPontos);
    if (campo !== "data") return;
    let valor = doisPontos === -1 ? "" : linha.slice(doisPontos + 1);
    if (valor.startsWith(" ")) valor = valor.slice(1);
    this.dados.push(valor);
  }
}

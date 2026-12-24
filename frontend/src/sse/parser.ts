/**
 * Parser incremental do subconjunto de SSE que o MixRoom usa.
 *
 * `push` recebe texto novo e devolve o `data` de cada frame completo (terminado por linha em
 * branco). `id`, `retry` e `event` são ignorados de propósito: o servidor não os emite e a
 * reconexão é snapshot completo. Um frame sem `data` não devolve nada.
 *
 * Linha acima de 64 KiB, frame com mais de 1 MiB de `data` ou mais de 1024 linhas `data` é
 * descartado até a próxima linha em branco: o contrato real manda snapshots pequenos, e um
 * emissor fora do contrato não pode crescer o buffer sem limite.
 */
const MAX_LINHA = 65_536;
const MAX_FRAME = 1_048_576;
const MAX_LINHAS_DATA = 1024;

export class SseParser {
  private buffer = "";
  private dados: string[] = [];
  private tamanhoDados = 0;
  private descartando = false;
  private aguardandoTerminoDaLinhaDescartada = false;

  push(pedaco: string): string[] {
    let texto = pedaco;
    if (this.aguardandoTerminoDaLinhaDescartada) {
      const inicio = this.inicioAposTerminoDaLinha(texto);
      if (inicio === null) return [];
      this.aguardandoTerminoDaLinhaDescartada = false;
      texto = texto.slice(inicio);
    }
    this.buffer += texto;
    const prontos: string[] = [];
    for (;;) {
      const quebra = this.proximaQuebraDeLinha();
      if (quebra === null) break;
      this.buffer = this.buffer.slice(quebra.consumidas);
      if (quebra.linha.length > 10 * MAX_LINHA) {
        this.descartarFrame();
        continue;
      }
      this.processarLinha(quebra.linha, prontos);
    }
    if (this.buffer.length > MAX_LINHA) {
      this.buffer = "";
      this.descartarFrame();
      this.aguardandoTerminoDaLinhaDescartada = true;
    }
    return prontos;
  }

  private inicioAposTerminoDaLinha(texto: string): number | null {
    for (let i = 0; i < texto.length; i += 1) {
      const caractere = texto[i];
      if (caractere === "\n") return i + 1;
      if (caractere === "\r") {
        if (i + 1 === texto.length) return null;
        return texto[i + 1] === "\n" ? i + 2 : i + 1;
      }
    }
    return null;
  }

  private descartarFrame(): void {
    this.dados = [];
    this.tamanhoDados = 0;
    this.descartando = true;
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
      if (!this.descartando && this.dados.length > 0) prontos.push(this.dados.join("\n"));
      this.dados = [];
      this.tamanhoDados = 0;
      this.descartando = false;
      return;
    }
    if (this.descartando) return;
    if (linha.startsWith(":")) return;
    const doisPontos = linha.indexOf(":");
    const campo = doisPontos === -1 ? linha : linha.slice(0, doisPontos);
    if (campo !== "data") return;
    let valor = doisPontos === -1 ? "" : linha.slice(doisPontos + 1);
    if (valor.startsWith(" ")) valor = valor.slice(1);
    this.tamanhoDados += valor.length + 1;
    if (this.tamanhoDados > MAX_FRAME || this.dados.length >= MAX_LINHAS_DATA) {
      this.descartarFrame();
      return;
    }
    this.dados.push(valor);
  }
}

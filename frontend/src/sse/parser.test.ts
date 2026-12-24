import { describe, expect, it } from "vitest";

import { SseParser } from "./parser";

describe("SseParser", () => {
  it("devolve o data de um frame só quando chega a linha em branco", () => {
    const parser = new SseParser();

    expect(parser.push('data: {"lobby":1}\n')).toEqual([]);
    expect(parser.push("\n")).toEqual(['{"lobby":1}']);
  });

  it("monta um frame partido entre pedaços", () => {
    const parser = new SseParser();

    expect(parser.push('data: {"lo')).toEqual([]);
    expect(parser.push('bby":1}\n')).toEqual([]);
    expect(parser.push("\n")).toEqual(['{"lobby":1}']);
  });

  it("devolve vários frames do mesmo pedaço e ignora comentário e ping", () => {
    const parser = new SseParser();

    expect(parser.push(": ping\n\ndata: a\n\ndata: b\n\n")).toEqual(["a", "b"]);
  });

  it("junta data de várias linhas e tira só um espaço depois dos dois-pontos", () => {
    const parser = new SseParser();

    expect(parser.push("data: linha 1\ndata: linha 2\n\n")).toEqual(["linha 1\nlinha 2"]);
    expect(parser.push("data:  dois espaços\n\n")).toEqual([" dois espaços"]);
  });

  it("trata CR, LF e CRLF, inclusive CR e LF em pedaços separados", () => {
    const parser = new SseParser();

    expect(parser.push("data: a\r")).toEqual([]);
    expect(parser.push("\n\r\n")).toEqual(["a"]);
    expect(parser.push("data: b\r")).toEqual([]);
    expect(parser.push("\rdata: c\r\n")).toEqual(["b"]);
    expect(parser.push("\r\n")).toEqual(["c"]);
  });

  it("ignora id, event e retry e só despacha na linha em branco", () => {
    const parser = new SseParser();

    expect(parser.push("id: 7\nevent: x\nretry: 1000\ndata: oi\n")).toEqual([]);
    expect(parser.push("\n")).toEqual(["oi"]);
  });

  it("não devolve frame incompleto sem linha em branco e ignora frame sem data", () => {
    const parser = new SseParser();

    expect(parser.push(": ping\n\n")).toEqual([]);
    expect(parser.push("data: sem-fim")).toEqual([]);
    expect(parser.push("\n")).toEqual([]);
    expect(parser.push("\n")).toEqual(["sem-fim"]);
  });

  it("descarta linha gigante e retoma no frame seguinte", () => {
    const parser = new SseParser();

    expect(parser.push(`data: ${"x".repeat(70_000)}\n\n`)).toEqual([]);
    expect(parser.push("data: ok\n\n")).toEqual(["ok"]);
  });

  it("linha gigante partida entre pedaços continua descartando o frame até a linha em branco", () => {
    const parser = new SseParser();

    expect(parser.push(`data: ${"x".repeat(70_000)}`)).toEqual([]);
    expect(parser.push("\ndata: ok\n\n")).toEqual([]);
    expect(parser.push("data: ok\n\n")).toEqual(["ok"]);
  });

  it("descarta frame cujos data passam de 1 MiB e retoma depois da linha em branco", () => {
    const parser = new SseParser();
    const linha = `data: ${"x".repeat(65_000)}\n`;

    expect(parser.push(linha.repeat(17))).toEqual([]);
    expect(parser.push("\n")).toEqual([]);
    expect(parser.push("data: ok\n\n")).toEqual(["ok"]);
  });

  it("aceita frame com exatamente 1024 linhas data", () => {
    const parser = new SseParser();

    expect(parser.push("data: x\n".repeat(1024) + "\n")).toEqual([
      Array(1024).fill("x").join("\n"),
    ]);
  });

  it("descarta frame com mais de 1024 linhas data mesmo vazias", () => {
    const parser = new SseParser();

    expect(parser.push("data:\n".repeat(1025) + "\n")).toEqual([]);
    expect(parser.push("data: ok\n\n")).toEqual(["ok"]);
  });
});

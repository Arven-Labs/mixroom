import { describe, expect, it, vi } from "vitest";

import { criarStreamSse, respostaJson, UUID_LOBBY } from "../test/lobby";
import {
  abrirEventosDoLobby,
  classificarRecusa,
  lerEventos,
  lerRetryAfter,
} from "./lobbyEvents";

describe("lerRetryAfter", () => {
  it("aceita inteiro positivo em segundos, com espaços nas pontas, limitado a 60 s", () => {
    expect(lerRetryAfter("7")).toBe(7);
    expect(lerRetryAfter(" 7 ")).toBe(7);
    expect(lerRetryAfter("60")).toBe(60);
    expect(lerRetryAfter("61")).toBe(60);
    expect(lerRetryAfter("2147484")).toBe(60);
    expect(lerRetryAfter("0")).toBeNull();
  });

  it("recusa cabeçalho ausente, negativo, fracionário, data ou texto", () => {
    expect(lerRetryAfter(null)).toBeNull();
    expect(lerRetryAfter("")).toBeNull();
    expect(lerRetryAfter("-1")).toBeNull();
    expect(lerRetryAfter("1.5")).toBeNull();
    expect(lerRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT")).toBeNull();
    expect(lerRetryAfter("7s")).toBeNull();
    expect(lerRetryAfter("999999999999999999999999")).toBeNull();
  });
});

describe("classificarRecusa", () => {
  it.each([
    [404, "not_found", null, { tipo: "terminal", codigo: "nao_encontrado" }],
    [404, null, null, { tipo: "terminal", codigo: "nao_encontrado" }],
    [403, "not_authenticated", null, { tipo: "terminal", codigo: "sessao" }],
    [403, "permission_denied", null, { tipo: "terminal", codigo: "generico" }],
    [400, "invalid_request", null, { tipo: "terminal", codigo: "generico" }],
    [400, null, null, { tipo: "terminal", codigo: "generico" }],
    [
      429,
      "throttled",
      7,
      { tipo: "aguardar", motivo: "throttled", retryAfterSegundos: 7 },
    ],
    [
      429,
      "throttled",
      null,
      { tipo: "aguardar", motivo: "throttled", retryAfterSegundos: null },
    ],
    [429, "too_many_streams", null, { tipo: "aguardar", motivo: "cota", retryAfterSegundos: null }],
    [429, null, null, { tipo: "aguardar", motivo: "outro", retryAfterSegundos: null }],
    [
      503,
      "realtime_unavailable",
      null,
      { tipo: "aguardar", motivo: "indisponivel", retryAfterSegundos: null },
    ],
    [503, null, null, { tipo: "aguardar", motivo: "servidor", retryAfterSegundos: null }],
    [500, "internal_error", null, { tipo: "aguardar", motivo: "servidor", retryAfterSegundos: null }],
    [302, null, null, { tipo: "terminal", codigo: "generico" }],
  ] as const)("status %i, code %s, Retry-After %s", (status, codigo, retryAfter, esperado) => {
    expect(classificarRecusa(status, codigo, retryAfter)).toEqual(esperado);
  });
});

describe("abrirEventosDoLobby", () => {
  it("faz um único GET no SSE do lobby, same-origin e com Accept text/event-stream", async () => {
    const stream = criarStreamSse();
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockResolvedValueOnce(stream.resposta);
    vi.stubGlobal("fetch", fetchFalso);
    const controlador = new AbortController();

    const resultado = await abrirEventosDoLobby(UUID_LOBBY, controlador.signal);

    expect(resultado).toEqual({ tipo: "aberto", resposta: stream.resposta });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    const chamada = fetchFalso.mock.calls[0];
    expect(chamada?.[0]).toBe(`/api/lobbies/${UUID_LOBBY}/events/`);
    expect(chamada?.[1]).toMatchObject({
      method: "GET",
      headers: { Accept: "text/event-stream" },
      credentials: "same-origin",
      cache: "no-store",
      signal: controlador.signal,
    });
  });

  it("classifica 404 JSON como lobby não encontrado", async () => {
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockResolvedValueOnce(respostaJson(404, { code: "not_found" }));
    vi.stubGlobal("fetch", fetchFalso);

    expect(await abrirEventosDoLobby(UUID_LOBBY, new AbortController().signal)).toEqual({
      tipo: "terminal",
      codigo: "nao_encontrado",
    });
  });

  it("lê code e Retry-After de um 429 throttled", async () => {
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockResolvedValueOnce(
      respostaJson(429, { code: "throttled" }, { "Retry-After": "7" }),
    );
    vi.stubGlobal("fetch", fetchFalso);

    expect(await abrirEventosDoLobby(UUID_LOBBY, new AbortController().signal)).toEqual({
      tipo: "aguardar",
      motivo: "throttled",
      retryAfterSegundos: 7,
    });
  });

  it("classifica pelo status quando o corpo não é JSON (HTML 502, vazio 429, texto 400)", async () => {
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso
      .mockResolvedValueOnce(
        new Response("<html>bad gateway</html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response("erro", { status: 400 }));
    vi.stubGlobal("fetch", fetchFalso);
    const signal = new AbortController().signal;

    expect(await abrirEventosDoLobby(UUID_LOBBY, signal)).toEqual({
      tipo: "aguardar",
      motivo: "servidor",
      retryAfterSegundos: null,
    });
    expect(await abrirEventosDoLobby(UUID_LOBBY, signal)).toEqual({
      tipo: "aguardar",
      motivo: "outro",
      retryAfterSegundos: null,
    });
    expect(await abrirEventosDoLobby(UUID_LOBBY, signal)).toEqual({
      tipo: "terminal",
      codigo: "generico",
    });
  });

  it("trata 200 sem corpo como falha transitória do servidor", async () => {
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchFalso);

    expect(await abrirEventosDoLobby(UUID_LOBBY, new AbortController().signal)).toEqual({
      tipo: "aguardar",
      motivo: "servidor",
      retryAfterSegundos: null,
    });
  });

  it("não aceita 200 com Content-Type que não é text/event-stream", async () => {
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockResolvedValueOnce(
      new Response("<html>portal</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
    );
    vi.stubGlobal("fetch", fetchFalso);

    expect(await abrirEventosDoLobby(UUID_LOBBY, new AbortController().signal)).toEqual({
      tipo: "aguardar",
      motivo: "servidor",
      retryAfterSegundos: null,
    });
  });

  it("aceita 200 text/event-stream com parâmetro e maiúsculas diferentes", async () => {
    const resposta = new Response(
      new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "Text/Event-Stream; charset=utf-8" } },
    );
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockResolvedValueOnce(resposta);
    vi.stubGlobal("fetch", fetchFalso);

    expect(await abrirEventosDoLobby(UUID_LOBBY, new AbortController().signal)).toEqual({
      tipo: "aberto",
      resposta,
    });
  });

  it("trata rejeição do fetch como erro de rede", async () => {
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchFalso);

    expect(await abrirEventosDoLobby(UUID_LOBBY, new AbortController().signal)).toEqual({
      tipo: "aguardar",
      motivo: "rede",
      retryAfterSegundos: null,
    });
  });

  it("propaga o abort do desmontar em vez de virar reconexão", async () => {
    const fetchFalso = vi.fn<typeof fetch>();
    fetchFalso.mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
    vi.stubGlobal("fetch", fetchFalso);
    const controlador = new AbortController();
    controlador.abort();

    await expect(abrirEventosDoLobby(UUID_LOBBY, controlador.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});

describe("lerEventos", () => {
  it("decodifica UTF-8 partido entre pedaços e devolve os frames na ordem", async () => {
    const stream = criarStreamSse();
    const texto = 'data: {"lobby":"coração"}\n\ndata: segundo\n\n';
    const bytes = new TextEncoder().encode(texto);
    const inicioCedilha = bytes.indexOf(0xc3);
    expect(inicioCedilha).toBeGreaterThan(0);
    const corte = inicioCedilha + 1;
    stream.enviarBytes(bytes.slice(0, corte));
    stream.enviarBytes(bytes.slice(corte));
    stream.fechar();
    const recebidos: string[] = [];

    for await (const dados of lerEventos(stream.resposta, new AbortController().signal)) {
      recebidos.push(dados);
    }

    expect(recebidos).toEqual(['{"lobby":"coração"}', "segundo"]);
  });

  it("ao abortar, cancela a leitura do corpo e encerra a iteração", async () => {
    let cancelou = false;
    const stream = new ReadableStream<Uint8Array>({
      start() {},
      cancel() {
        cancelou = true;
      },
    });
    const resposta = new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
    const controlador = new AbortController();
    const iterador = lerEventos(resposta, controlador.signal);
    const proximo = iterador.next();

    controlador.abort();

    await expect(proximo).resolves.toEqual({ done: true, value: undefined });
    expect(cancelou).toBe(true);
  });
});

import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "./App";
import {
  URL_DETALHE,
  URL_LISTA,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
  json,
  pagina,
  prepararRotas,
} from "./test/comunidades";
import {
  MEMBRO_1,
  MEMBRO_2,
  UUID_COMUNIDADE,
  UUID_LOBBY,
  UUID_LOBBY_COM_LETRAS,
  assento,
  criarStreamSse,
  eventoSse,
  lobby,
  respostaJson,
} from "./test/lobby";

function prepararFetch() {
  const fetchFalso = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchFalso);
  return fetchFalso;
}

function abrirNaRota(pathname: string) {
  window.history.replaceState({}, "", pathname);
  return render(<App />);
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function enviar(stream: ReturnType<typeof criarStreamSse>, texto: string) {
  await act(async () => {
    stream.enviar(texto);
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("rotas", () => {
  it.each([
    "/lobbies/abc",
    `/lobbies/${UUID_LOBBY}/extra`,
    `/lobbies/${UUID_LOBBY}/events/`,
    "/communities",
    "/communities/abc",
    `/communities/${UUID_COMUNIDADE}/extra`,
    `/x/communities/${UUID_COMUNIDADE}`,
    `/x/lobbies/${UUID_LOBBY}`,
  ])("em %s mostra página não encontrada e não pede nada", (rota) => {
    const fetchFalso = prepararFetch();

    abrirNaRota(rota);

    expect(screen.getByText("Página não encontrada.")).toBeInTheDocument();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("em / abre a lista de comunidades", async () => {
    const fetchFalso = prepararRotas({ [URL_LISTA]: json(200, pagina()) });

    abrirNaRota("/");

    expect(await screen.findByRole("link", { name: "CS de sexta" })).toBeInTheDocument();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  // MEDIÇÃO, NÃO MESCLAR: 3000 voltas, sem e com a espera.
  describe.each([false, true])("espera=%s", (esperar) => {
    it.each(Array.from({ length: 3000 }, (_, volta) => volta))(
      "abre a comunidade, volta %s",
      async () => {
        const fetchFalso = prepararRotas({
          [URL_DETALHE]: json(200, detalhe()),
          [URL_LOBBIES]: json(200, []),
        });

        abrirNaRota(`/communities/${UUID_COMUNIDADE.toUpperCase()}`);

        expect(await screen.findByRole("heading", { name: "CS de sexta" })).toBeInTheDocument();
        const conferir = () =>
          expect(fetchFalso.mock.calls.map((chamada) => chamada[0])).toEqual([
            URL_DETALHE,
            URL_LOBBIES,
            URL_PARTIDAS,
          ]);
        if (esperar) {
          const { waitFor } = await import("@testing-library/react");
          await waitFor(conferir);
        } else conferir();
      },
    );
  });

  it("aceita barra final em /lobbies/<uuid>/", async () => {
    vi.useFakeTimers();
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}/`);
    await avancar();

    expect(fetchFalso).toHaveBeenCalledTimes(1);
    expect(fetchFalso.mock.calls[0]?.[0]).toBe(`/api/lobbies/${UUID_LOBBY}/events/`);
  });

  it("normaliza UUID em maiúsculas ao chamar a API", async () => {
    vi.useFakeTimers();
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY_COM_LETRAS.toUpperCase()}`);
    await avancar();

    expect(fetchFalso.mock.calls[0]?.[0]).toBe(
      `/api/lobbies/${UUID_LOBBY_COM_LETRAS}/events/`,
    );
  });
});

describe("LobbyPage", () => {
  // Com um snapshot, a tela também lê a comunidade (para achar o meu assento). Esse pedido é
  // respondido à parte: o mock devolvido, e as contagens, são só dos outros pedidos (`events/`).
  // Encobre de propósito o `prepararFetch` de fora.
  function prepararFetch() {
    const eventos = vi.fn<typeof fetch>();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((entrada, init) =>
        String(entrada) === URL_DETALHE
          ? Promise.resolve(respostaJson(200, detalhe()))
          : eventos(entrada, init),
      ),
    );
    return eventos;
  }

  it("mostra o snapshot e substitui o estado no snapshot seguinte (não mescla)", async () => {
    vi.useFakeTimers();
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    expect(screen.getByRole("heading", { name: "Lobby" })).toBeInTheDocument();
    expect(screen.getByText("Conectando ao lobby…")).toBeInTheDocument();
    await avancar();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    expect(fetchFalso.mock.calls[0]?.[0]).toBe(`/api/lobbies/${UUID_LOBBY}/events/`);
    expect(fetchFalso.mock.calls[0]?.[1]).toMatchObject({
      credentials: "same-origin",
      headers: { Accept: "text/event-stream" },
    });

    await enviar(stream, eventoSse({ lobby: lobby() }));

    expect(screen.queryByText("Conectando ao lobby…")).not.toBeInTheDocument();
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
    const semTime = screen.getByRole("region", { name: "Sem time" });
    expect(within(semTime).getByText("Jogador 1")).toBeInTheDocument();
    expect(within(semTime).getByText("Aguardando")).toBeInTheDocument();
    expect(within(semTime).getByText("Quem abriu")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Time 1" })).queryAllByRole("listitem"),
    ).toHaveLength(0);
    expect(
      within(screen.getByRole("region", { name: "Time 2" })).queryAllByRole("listitem"),
    ).toHaveLength(0);

    // Frame inválido e objeto sem `lobby` são ignorados sem mudar a tela.
    await enviar(stream, "data: {quebrado\n\n");
    await enviar(stream, eventoSse({ x: 1 }));
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();

    const segundo = lobby({
      created_by: MEMBRO_2,
      seats: [
        assento(MEMBRO_1, { ready: true, team: 1 }),
        assento(MEMBRO_2, { ready: true, team: 2 }),
      ],
    });
    await enviar(stream, eventoSse({ lobby: segundo }));

    expect(screen.getByText("2/10 jogadores")).toBeInTheDocument();
    const time1 = screen.getByRole("region", { name: "Time 1" });
    const time2 = screen.getByRole("region", { name: "Time 2" });
    expect(within(time1).getByText("Jogador 1")).toBeInTheDocument();
    expect(within(time1).getByText("Pronto")).toBeInTheDocument();
    expect(within(time1).queryByText("Quem abriu")).not.toBeInTheDocument();
    expect(within(time2).getByText("Jogador 2")).toBeInTheDocument();
    expect(within(time2).getByText("Pronto")).toBeInTheDocument();
    expect(within(time2).getByText("Quem abriu")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Sem time" })).queryAllByRole("listitem"),
    ).toHaveLength(0);
  });

  it("aplica snapshots na ordem com frame partido e comentário ping", async () => {
    vi.useFakeTimers();
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    const primeiro = eventoSse({ lobby: lobby() });
    const segundo = eventoSse({
      lobby: lobby({ seats: [assento(MEMBRO_1, { ready: true, team: 1 })] }),
    });
    const corte = segundo.indexOf('"id"');
    expect(corte).toBeGreaterThan(0);
    await enviar(stream, `: ping\n\n${primeiro}${segundo.slice(0, corte)}`);

    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
    expect(screen.queryByText("Pronto")).not.toBeInTheDocument();

    await enviar(stream, segundo.slice(corte));

    expect(screen.getByText("Pronto")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Time 1" })).toBeInTheDocument();
  });

  it("fecha a tela com lobby null e não reconecta", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();
    await enviar(stream, eventoSse({ lobby: lobby() }));
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();

    await enviar(stream, eventoSse({ lobby: null }));

    expect(screen.getByText("Lobby encerrado.")).toBeInTheDocument();
    expect(screen.queryByText("1/10 jogadores")).not.toBeInTheDocument();
    expect(stream.foiCancelado()).toBe(true);
    await avancar(60_000);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("reconecta quando o stream termina sem lobby null e aplica o snapshot novo", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const primeiro = criarStreamSse();
    const segundo = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(primeiro.resposta).mockResolvedValueOnce(segundo.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();
    await enviar(primeiro, eventoSse({ lobby: lobby() }));
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();

    await act(async () => {
      primeiro.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText("Conexão interrompida. Reconectando…")).toBeInTheDocument();
    expect(screen.getByText("Jogador 1")).toBeInTheDocument();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(999);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(2);

    await enviar(
      segundo,
      eventoSse({ lobby: lobby({ seats: [assento(MEMBRO_1, { ready: true, team: 1 })] }) }),
    );

    expect(screen.queryByText("Conexão interrompida. Reconectando…")).not.toBeInTheDocument();
    expect(screen.getByText("Pronto")).toBeInTheDocument();
  });

  it("429 throttled espera exatamente o Retry-After antes de reconectar", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso
      .mockResolvedValueOnce(respostaJson(429, { code: "throttled" }, { "Retry-After": "7" }))
      .mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(
      screen.getByText("Muitas tentativas de conexão. Nova tentativa em 7 s."),
    ).toBeInTheDocument();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(6999);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(2);

    await enviar(stream, eventoSse({ lobby: lobby() }));
    expect(screen.queryByText(/Muitas tentativas de conexão/)).not.toBeInTheDocument();
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
  });

  it("429 throttled sem Retry-After cai no backoff normal", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso
      .mockResolvedValueOnce(respostaJson(429, { code: "throttled" }))
      .mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(
      screen.getByText("Muitas tentativas de conexão. Tentando de novo…"),
    ).toBeInTheDocument();
    await avancar(999);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it("429 too_many_streams é cota, não lobby inexistente, e usa backoff crescente", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso
      .mockResolvedValueOnce(respostaJson(429, { code: "too_many_streams" }))
      .mockResolvedValueOnce(respostaJson(429, { code: "too_many_streams" }))
      .mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(
      screen.getByText("Limite de transmissões abertas atingido. Nova tentativa em breve."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/não encontrado/i)).not.toBeInTheDocument();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(999);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(2);

    expect(
      screen.getByText("Limite de transmissões abertas atingido. Nova tentativa em breve."),
    ).toBeInTheDocument();
    await avancar(1999);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(3);

    await enviar(stream, eventoSse({ lobby: lobby() }));
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
  });

  it("404 mostra lobby não encontrado e para", async () => {
    vi.useFakeTimers();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(respostaJson(404, { code: "not_found" }));

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(
      screen.getByText("Lobby não encontrado ou você não é membro da comunidade."),
    ).toBeInTheDocument();
    await avancar(60_000);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("403 not_authenticated mostra sessão não ativa e para", async () => {
    vi.useFakeTimers();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(respostaJson(403, { code: "not_authenticated" }));

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(screen.getByText("Sessão não ativa. Entre novamente.")).toBeInTheDocument();
    await avancar(60_000);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("503 e 500 reconectam com backoff e um snapshot válido zera a contagem", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = criarStreamSse();
    const quarto = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso
      .mockResolvedValueOnce(respostaJson(503, { code: "realtime_unavailable" }))
      .mockResolvedValueOnce(respostaJson(500, { code: "internal_error" }))
      .mockResolvedValueOnce(stream.resposta)
      .mockResolvedValueOnce(quarto.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();
    expect(
      screen.getByText("Tempo real indisponível no servidor. Tentando de novo…"),
    ).toBeInTheDocument();
    await avancar(1000);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Erro no servidor. Tentando de novo…")).toBeInTheDocument();
    await avancar(2000);
    expect(fetchFalso).toHaveBeenCalledTimes(3);

    await enviar(
      stream,
      eventoSse({ lobby: lobby({ seats: [assento(MEMBRO_1, { ready: true, team: 1 })] }) }),
    );
    expect(screen.getByText("Pronto")).toBeInTheDocument();
    expect(screen.queryByText(/Tentando de novo/)).not.toBeInTheDocument();

    await act(async () => {
      stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Conexão interrompida. Reconectando…")).toBeInTheDocument();
    await avancar(999);
    expect(fetchFalso).toHaveBeenCalledTimes(3);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(4);
  });

  it("rejeição de rede mostra sem conexão e reconecta com backoff", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(screen.getByText("Sem conexão com o servidor. Tentando de novo…")).toBeInTheDocument();
    await avancar(999);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it("erro no meio do stream mantém o snapshot, mostra sem conexão e reconecta", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const primeiro = criarStreamSse();
    const segundo = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(primeiro.resposta).mockResolvedValueOnce(segundo.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();
    await enviar(
      primeiro,
      eventoSse({ lobby: lobby({ seats: [assento(MEMBRO_1, { ready: true, team: 1 })] }) }),
    );
    expect(screen.getByText("Pronto")).toBeInTheDocument();

    await act(async () => {
      primeiro.falhar(new TypeError("stream caiu"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText("Sem conexão com o servidor. Tentando de novo…")).toBeInTheDocument();
    expect(screen.getByText("Pronto")).toBeInTheDocument();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(999);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it("429 sem code conhecido mostra mensagem genérica e reconecta com backoff", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(stream.resposta);

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(
      screen.getByText("Não foi possível conectar ao lobby. Tentando de novo…"),
    ).toBeInTheDocument();
    await avancar(999);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    await avancar(1);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it("outro 4xx mostra erro genérico e para", async () => {
    vi.useFakeTimers();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(respostaJson(400, { code: "invalid_request" }));

    abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();

    expect(screen.getByText("Não foi possível carregar o lobby.")).toBeInTheDocument();
    await avancar(60_000);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("desmontar durante um fetch em voo aborta o pedido", async () => {
    vi.useFakeTimers();
    const fetchFalso = prepararFetch();
    let sinal: AbortSignal | undefined;
    fetchFalso.mockImplementationOnce((_url, init) => {
      sinal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    });

    const { unmount } = abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    expect(sinal?.aborted).toBe(false);

    unmount();
    await avancar();

    expect(sinal?.aborted).toBe(true);
  });

  it("desmontar com stream aberto cancela a leitura", async () => {
    vi.useFakeTimers();
    const stream = criarStreamSse();
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(stream.resposta);

    const { unmount } = abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();
    await enviar(stream, eventoSse({ lobby: lobby() }));
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
    expect(stream.foiCancelado()).toBe(false);

    unmount();
    await avancar();

    expect(stream.foiCancelado()).toBe(true);
  });

  it("desmontar com reconexão agendada limpa o timer e não faz novo fetch", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const fetchFalso = prepararFetch();
    fetchFalso.mockResolvedValueOnce(respostaJson(429, { code: "too_many_streams" }));

    const { unmount } = abrirNaRota(`/lobbies/${UUID_LOBBY}`);
    await avancar();
    expect(
      screen.getByText("Limite de transmissões abertas atingido. Nova tentativa em breve."),
    ).toBeInTheDocument();

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await avancar(60_000);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });
});

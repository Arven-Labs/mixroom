import { describe, expect, it, vi } from "vitest";

import {
  URL_DETALHE,
  URL_LISTA,
  URL_LOBBIES,
  UUID_ESCOLA,
  detalhe,
  json,
  pagina,
  prepararFetchPreso,
  prepararRotas,
  resumo,
} from "../test/comunidades";
import { MEMBRO_1, MEMBRO_2, MEMBRO_3, UUID_COMUNIDADE, UUID_LOBBY, lobby } from "../test/lobby";
import {
  carregarComunidade,
  excluirComunidade,
  listarComunidades,
  renomearComunidade,
} from "./communities";

const sinal = () => new AbortController().signal;
const html = () => () => new Response("<!doctype html>", { status: 200 });

describe("listarComunidades", () => {
  it("devolve id e nome e pede com a sessão, sem cache", async () => {
    const fetchFalso = prepararRotas({ [URL_LISTA]: json(200, pagina()) });
    const sinalDaChamada = sinal();

    expect(await listarComunidades(sinalDaChamada)).toEqual({
      tipo: "ok",
      comunidades: [
        { id: UUID_COMUNIDADE, name: "CS de sexta" },
        { id: UUID_ESCOLA, name: "Escola" },
      ],
    });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    expect(fetchFalso.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: expect.any(AbortSignal),
    });
  });

  it("um só prazo de 10 s para todas as páginas: passou, é falha", async () => {
    vi.useFakeTimers();
    const segundaUrl = `${URL_LISTA}?cursor=c`;
    const primeira = pagina([resumo(UUID_COMUNIDADE, "CS de sexta")], "c");
    let sinalDaSegunda: AbortSignal | undefined;
    const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
      if (String(entrada) === segundaUrl) {
        sinalDaSegunda = init?.signal ?? undefined;
        return new Promise<Response>((_resolver, rejeitar) => {
          init?.signal?.addEventListener("abort", () =>
            rejeitar(new DOMException("Aborted", "AbortError")),
          );
        });
      }
      return new Promise<Response>((resolver) => {
        setTimeout(() => resolver(json(200, primeira)()), 6_000);
      });
    });
    vi.stubGlobal("fetch", fetchFalso);
    let resultado: unknown = null;
    void listarComunidades(sinal()).then((valor) => {
      resultado = valor;
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(resultado).toBeNull();
    await vi.advanceTimersByTimeAsync(1);

    expect(resultado).toEqual({ tipo: "falha" });
    expect(sinalDaSegunda?.aborted).toBe(true);
  });

  it("segue o cursor codificado e junta as páginas sem repetir id", async () => {
    const segundaUrl = `${URL_LISTA}?cursor=a%2Bb%26c%3D`;
    const primeira = pagina([resumo(UUID_COMUNIDADE, "CS de sexta")], "a+b&c=");
    const segunda = pagina([
      resumo(UUID_COMUNIDADE, "CS de sexta"),
      resumo(UUID_ESCOLA, "Escola"),
    ]);
    const fetchFalso = prepararRotas({
      [URL_LISTA]: json(200, primeira),
      [segundaUrl]: json(200, segunda),
    });

    expect(await listarComunidades(sinal())).toEqual({
      tipo: "ok",
      comunidades: [
        { id: UUID_COMUNIDADE, name: "CS de sexta" },
        { id: UUID_ESCOLA, name: "Escola" },
      ],
    });
    expect(fetchFalso.mock.calls.map((chamada) => chamada[0])).toEqual([URL_LISTA, segundaUrl]);
  });

  it.each([
    [5, "ok"],
    [6, "falha"],
  ])("com %i páginas devolve %s e faz no máximo 5 pedidos", async (paginas, tipo) => {
    let pedidos = 0;
    const fetchFalso = vi.fn<typeof fetch>(() => {
      pedidos += 1;
      if (pedidos > 10) return Promise.reject(new Error("laço sem fim"));
      const proximo = pedidos < paginas ? `p${pedidos}` : null;
      return Promise.resolve(json(200, pagina([], proximo))());
    });
    vi.stubGlobal("fetch", fetchFalso);

    expect((await listarComunidades(sinal())).tipo).toBe(tipo);
    expect(fetchFalso).toHaveBeenCalledTimes(5);
  });

  it("falha na segunda página não devolve a primeira", async () => {
    const fetchFalso = prepararRotas({
      [URL_LISTA]: json(200, pagina([resumo(UUID_COMUNIDADE, "CS de sexta")], "p2")),
      [`${URL_LISTA}?cursor=p2`]: json(500, { code: "internal_error" }),
    });

    expect(await listarComunidades(sinal())).toEqual({ tipo: "falha" });
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["403 not_authenticated", "sessao", json(403, { code: "not_authenticated" })],
    ["403 de outro código", "falha", json(403, { code: "permission_denied" })],
    ["404", "falha", json(404, { code: "not_found" })],
    ["500", "falha", json(500, { code: "internal_error" })],
    ["500 com code not_authenticated", "falha", json(500, { code: "not_authenticated" })],
    ["200 com HTML", "falha", html()],
  ])("%s vira %s", async (_nome, tipo, resposta) => {
    const fetchFalso = prepararRotas({ [URL_LISTA]: resposta });

    expect(await listarComunidades(sinal())).toEqual({ tipo });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("rejeição de rede vira falha", async () => {
    const fetchFalso = prepararRotas({});

    expect(await listarComunidades(sinal())).toEqual({ tipo: "falha" });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["corpo nulo", null],
    ["communities que não é lista", pagina("x")],
    ["item nulo", pagina([null])],
    ["id que não é UUID", pagina([resumo("../../admin", "X")])],
    ["id com lixo depois do UUID", pagina([resumo(`${UUID_COMUNIDADE}/../../x`, "X")])],
    ["id com lixo antes do UUID", pagina([resumo(`../${UUID_COMUNIDADE}`, "X")])],
    ["name que não é texto", pagina([{ id: UUID_COMUNIDADE, name: 7 }])],
    ["next_cursor numérico", pagina([], 7)],
    ["sem next_cursor", { communities: [] }],
  ])("%s vira falha", async (_nome, corpo) => {
    const fetchFalso = prepararRotas({ [URL_LISTA]: json(200, corpo) });

    expect(await listarComunidades(sinal())).toEqual({ tipo: "falha" });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("aborto com o pedido em voo rejeita em vez de virar falha", async () => {
    const { fetchFalso } = prepararFetchPreso();
    const controlador = new AbortController();

    const pedido = listarComunidades(controlador.signal);
    controlador.abort();

    await expect(pedido).rejects.toThrow();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("aborto enquanto lê o corpo do erro rejeita em vez de virar falha", async () => {
    const controlador = new AbortController();
    const resposta = new Response("{}", { status: 500 });
    vi.spyOn(resposta, "json").mockImplementation(() => {
      controlador.abort();
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    });
    const fetchFalso = prepararRotas({ [URL_LISTA]: () => resposta });

    await expect(listarComunidades(controlador.signal)).rejects.toThrow();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });
});

describe("escritas da comunidade", () => {
  const URL_CSRF = "/api/csrf/";
  const TOKEN = "t".repeat(64);

  type Pedido = () => Response;

  function preparar(
    alvo: Pedido,
    csrf: Pedido = () => respostaJson(200, { token: TOKEN }),
  ) {
    const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
      const chave = `${init?.method ?? "GET"} ${String(entrada)}`;
      if (chave === `GET ${URL_CSRF}`) return Promise.resolve(csrf());
      if (chave === `PATCH ${URL_DETALHE}` || chave === `DELETE ${URL_DETALHE}`) {
        return Promise.resolve(alvo());
      }
      return Promise.reject(new Error(`pedido não previsto: ${chave}`));
    });
    vi.stubGlobal("fetch", fetchFalso);
    return fetchFalso;
  }

  function respostaJson(status: number, corpo: unknown): Response {
    return new Response(JSON.stringify(corpo), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("renomear pede o token, manda PATCH com o nome e confirma o 200", async () => {
    const fetchFalso = preparar(() => respostaJson(200, { name: "Várzea" }));

    expect(await renomearComunidade(UUID_COMUNIDADE, "Várzea", sinal())).toEqual({
      tipo: "ok",
    });

    const chamadas = fetchFalso.mock.calls;
    expect(chamadas.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      `GET ${URL_CSRF}`,
      `PATCH ${URL_DETALHE}`,
    ]);
    const [, init] = chamadas[1] ?? [];
    expect(init).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ name: "Várzea" });
  });

  it.each<[number, object, string]>([
    [400, { code: "invalid_request" }, "nome_recusado"],
    [404, { code: "not_found" }, "nao_encontrado"],
    [403, { code: "not_authenticated" }, "sessao"],
    [429, { code: "throttled" }, "muitas_tentativas"],
    [403, { code: "permission_denied" }, "falha"],
    [400, { code: "outro" }, "falha"],
    [429, {}, "falha"],
    [404, {}, "falha"],
    [500, { code: "internal_error" }, "falha"],
    [204, {}, "falha"],
  ])("renomear com %i %j vira %s", async (status, corpo, tipo) => {
    const fetchFalso = preparar(() =>
      status === 204 ? new Response(null, { status }) : respostaJson(status, corpo),
    );

    expect(await renomearComunidade(UUID_COMUNIDADE, "Várzea", sinal())).toEqual({ tipo });
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Pedido, string]>([
    ["sem sessão", () => respostaJson(403, { code: "not_authenticated" }), "sessao"],
    ["500", () => respostaJson(500, {}), "falha"],
    ["token ausente", () => respostaJson(200, {}), "falha"],
  ])("renomear com o token falhando (%s) vira %s sem chamar a rota", async (_caso, csrf, tipo) => {
    const fetchFalso = preparar(
      () => {
        throw new Error("não devia chamar a rota");
      },
      csrf,
    );

    expect(await renomearComunidade(UUID_COMUNIDADE, "Várzea", sinal())).toEqual({ tipo });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("renomear com rejeição de rede vira falha", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.reject(new TypeError("sem rede"))));

    expect(await renomearComunidade(UUID_COMUNIDADE, "Várzea", sinal())).toEqual({
      tipo: "falha",
    });
  });

  it("excluir pede o token, manda DELETE sem corpo e confirma o 204", async () => {
    const fetchFalso = preparar(() => new Response(null, { status: 204 }));

    expect(await excluirComunidade(UUID_COMUNIDADE, sinal())).toEqual({ tipo: "ok" });

    const chamadas = fetchFalso.mock.calls;
    expect(chamadas.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      `GET ${URL_CSRF}`,
      `DELETE ${URL_DETALHE}`,
    ]);
    const [, init] = chamadas[1] ?? [];
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(new Headers(init?.headers).has("Content-Type")).toBe(false);
  });

  it.each<[number, object, string]>([
    [404, { code: "not_found" }, "nao_encontrado"],
    [403, { code: "not_authenticated" }, "sessao"],
    [429, { code: "throttled" }, "muitas_tentativas"],
    [403, { code: "permission_denied" }, "falha"],
    [404, { code: "outro" }, "falha"],
    [429, {}, "falha"],
    [500, { code: "internal_error" }, "falha"],
    [200, {}, "falha"],
    [204, {}, "ok"],
  ])("excluir com %i %j vira %s", async (status, corpo, tipo) => {
    const fetchFalso = preparar(() =>
      status === 204 ? new Response(null, { status }) : respostaJson(status, corpo),
    );

    expect(await excluirComunidade(UUID_COMUNIDADE, sinal())).toEqual({ tipo });
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Pedido, string]>([
    ["sem sessão", () => respostaJson(403, { code: "not_authenticated" }), "sessao"],
    ["500", () => respostaJson(500, {}), "falha"],
    ["token ausente", () => respostaJson(200, {}), "falha"],
  ])("excluir com o token falhando (%s) vira %s sem chamar a rota", async (_caso, csrf, tipo) => {
    const fetchFalso = preparar(
      () => {
        throw new Error("não devia chamar a rota");
      },
      csrf,
    );

    expect(await excluirComunidade(UUID_COMUNIDADE, sinal())).toEqual({ tipo });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("excluir com rejeição de rede vira falha", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.reject(new TypeError("sem rede"))));

    expect(await excluirComunidade(UUID_COMUNIDADE, sinal())).toEqual({ tipo: "falha" });
  });

  it("aborto com o token em voo rejeita em vez de virar falha", async () => {
    const { fetchFalso } = prepararFetchPreso();
    const controlador = new AbortController();

    const pedido = renomearComunidade(UUID_COMUNIDADE, "Várzea", controlador.signal);
    controlador.abort();

    await expect(pedido).rejects.toThrow();
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("aborto com o PATCH em voo aborta o sinal e rejeita", async () => {
    let sinalDoPATCH: AbortSignal | null | undefined;
    let chegouAoPATCH: () => void = () => undefined;
    const chamouPATCH = new Promise<void>((resolver) => {
      chegouAoPATCH = resolver;
    });
    const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
      if (String(entrada) === URL_CSRF) {
        return Promise.resolve(respostaJson(200, { token: TOKEN }));
      }
      sinalDoPATCH = init?.signal;
      chegouAoPATCH();
      return new Promise<Response>((_resolver, rejeitar) => {
        init?.signal?.addEventListener("abort", () =>
          rejeitar(new DOMException("Aborted", "AbortError")),
        );
      });
    });
    vi.stubGlobal("fetch", fetchFalso);
    const controlador = new AbortController();

    const pedido = renomearComunidade(UUID_COMUNIDADE, "Várzea", controlador.signal);
    await chamouPATCH;
    controlador.abort();

    await expect(pedido).rejects.toThrow();
    expect(sinalDoPATCH?.aborted).toBe(true);
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });
});

describe("carregarComunidade", () => {
  const semLobby = json(200, []);
  const carregar = () => carregarComunidade(UUID_COMUNIDADE, sinal());

  it("um só prazo de 10 s para os dois pedidos: passou, é falha", async () => {
    vi.useFakeTimers();
    const { sinais } = prepararFetchPreso();
    let resultado: unknown = "pendente";

    void carregar().then((valor) => {
      resultado = valor;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(resultado).toBe("pendente");
    await vi.advanceTimersByTimeAsync(1);

    expect(resultado).toEqual({ tipo: "falha" });
    expect(sinais.map((aborto) => aborto.aborted)).toEqual([true, true]);
  });

  it("junta detalhe e lobby", async () => {
    prepararRotas({
      [URL_DETALHE]: json(200, detalhe()),
      [URL_LOBBIES]: json(200, [lobby()]),
    });

    expect(await carregar()).toEqual({
      tipo: "ok",
      comunidade: {
        name: "CS de sexta",
        member_id: MEMBRO_1,
        members: [
          { member_id: MEMBRO_3, role: "owner", entrouEm: new Date("2026-12-01T00:00:00Z") },
          { member_id: MEMBRO_1, role: "member", entrouEm: new Date("2026-12-02T00:00:00Z") },
          { member_id: MEMBRO_2, role: "member", entrouEm: new Date("2026-12-03T00:00:00Z") },
        ],
        lobbyId: UUID_LOBBY,
      },
    });
  });

  it("lista de lobbies vazia dá lobbyId nulo", async () => {
    prepararRotas({ [URL_DETALHE]: json(200, detalhe()), [URL_LOBBIES]: semLobby });

    expect(await carregar()).toMatchObject({ tipo: "ok", comunidade: { lobbyId: null } });
  });

  const erro500 = json(500, { code: "internal_error" });
  const erro404 = json(404, { code: "not_found" });
  const semSessao = json(403, { code: "not_authenticated" });
  const detalheOk = json(200, detalhe());

  it.each([
    ["detalhe 500 e lobbies 404", "nao_encontrado", erro500, erro404],
    ["detalhe 404 e lobbies 500", "nao_encontrado", erro404, erro500],
    ["detalhe 404 e lobbies sem sessão", "sessao", erro404, semSessao],
    ["detalhe sem sessão e lobbies 404", "sessao", semSessao, erro404],
    ["só os lobbies falham", "falha", detalheOk, erro500],
    ["só o detalhe falha", "falha", erro500, semLobby],
  ])("%s vira %s", async (_nome, tipo, respostaDetalhe, respostaLobbies) => {
    const fetchFalso = prepararRotas({
      [URL_DETALHE]: respostaDetalhe,
      [URL_LOBBIES]: respostaLobbies,
    });

    expect(await carregar()).toEqual({ tipo });
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });

  const membro = (sobrescritas: Record<string, unknown>) =>
    detalhe({
      members: [
        {
          member_id: MEMBRO_1,
          role: "member",
          joined_at: "2026-12-02T00:00:00Z",
          ...sobrescritas,
        },
      ],
    });

  it.each([
    ["detalhe nulo", null, []],
    ["name que não é texto", detalhe({ name: null }), []],
    ["member_id próprio inválido", detalhe({ member_id: "eu" }), []],
    ["members que não é lista", detalhe({ members: {} }), []],
    ["membro nulo", detalhe({ members: [null] }), []],
    ["member_id de membro inválido", membro({ member_id: "1" }), []],
    ["role desconhecido", membro({ role: "admin" }), []],
    ["membro sem data de entrada", membro({ joined_at: undefined }), []],
    ["data de entrada que não é data", membro({ joined_at: "ontem" }), []],
    ["data de entrada que não é texto", membro({ joined_at: 1 }), []],
    ["lobbies que não é lista", detalhe(), {}],
    ["dois lobbies", detalhe(), [lobby(), lobby()]],
    ["lobby nulo", detalhe(), [null]],
    ["id de lobby inválido", detalhe(), [{ id: "../x" }]],
  ])("%s vira falha", async (_nome, corpoDetalhe, corpoLobbies) => {
    const fetchFalso = prepararRotas({
      [URL_DETALHE]: json(200, corpoDetalhe),
      [URL_LOBBIES]: json(200, corpoLobbies),
    });

    expect(await carregar()).toEqual({ tipo: "falha" });
    expect(fetchFalso).toHaveBeenCalledTimes(2);
  });
});

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { espiarFoco } from "../../test/foco";
import {
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  URL_BANIDOS,
  semBanidos,
  detalhe,
  semPartidas,
} from "../../test/comunidades";
import {
  MEMBRO_1,
  MEMBRO_2,
  MEMBRO_3,
  UUID_COMUNIDADE,
  respostaJson,
} from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const URL_CONVITES = `/api/communities/${UUID_COMUNIDADE}/invites/`;
/** Quem olha (`MEMBRO_1`) é a responsável. */
const DONA: Pedido = () =>
  Promise.resolve(
    respostaJson(
      200,
      detalhe({
        members: [
          { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-01T00:00:00Z" },
          { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
        ],
      }),
    ),
  );
const TITULO_ABERTA = "Em andamento";
const TITULO = "Partidas";
const VAZIO = "Nenhuma partida encerrada ainda.";
const MAIS = "Ver mais antigas";
const CARREGANDO = "Carregando…";
const FALHA = "Não foi possível carregar as partidas.";
const FALHA_MAIS = "Não foi possível carregar as partidas mais antigas.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const DE_NOVO = "Tentar de novo";

const ID_A = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_B = "bbbbbbbb-2222-4222-8222-222222222222";
const ID_C = "cccccccc-3333-4333-8333-333333333333";
const ID_D = "dddddddd-4444-4444-8444-444444444444";
const ID_E = "eeeeeeee-5555-4555-8555-555555555555";
const SAIU = "ffffffff-6666-4666-8666-666666666666";

// No `detalhe()`, o MEMBRO_3 é o "Membro 1", o MEMBRO_1 o "Membro 2" e o MEMBRO_2 o "Membro 3".
const jogador = (member_id: string, team: number) => ({ member_id, team });

function partida(id: string, extras: Record<string, unknown> = {}) {
  return {
    id,
    community_id: UUID_COMUNIDADE,
    started_by: MEMBRO_1,
    started_by_active: true,
    started_at: "2027-01-03T17:05:00.123456Z",
    ended_at: "2027-01-03T18:00:00Z",
    map: "de_dust2",
    score1: 13,
    score2: 7,
    source: "manual",
    players: [jogador(MEMBRO_1, 1), jogador(MEMBRO_2, 2)],
    ...extras,
  };
}

const ABERTA = partida(ID_A, {
  ended_at: null,
  map: "",
  score1: null,
  score2: null,
  players: [jogador(MEMBRO_2, 1), jogador(MEMBRO_3, 1), jogador(MEMBRO_1, 2)],
});

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

const lista = (matches: unknown[], next_cursor: unknown = null) =>
  responde(200, { matches, next_cursor });

const preso: Pedido = (init) =>
  new Promise<Response>((_resolver, rejeitar) => {
    init?.signal?.addEventListener("abort", () =>
      rejeitar(new DOMException("Aborted", "AbortError")),
    );
  });

const semRede: Pedido = () => Promise.reject(new TypeError("Failed to fetch"));

const semCorpo: Pedido = () => Promise.resolve(new Response(null, { status: 204 }));

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const comCursor = (cursor: string) => `${URL_PARTIDAS}?cursor=${cursor}`;

/** A última resposta de cada fila se repete. */
async function abrir(
  partidas: Pedido[] = [() => Promise.resolve(semPartidas())],
  opcoes: {
    detalhes?: Pedido[];
    abrirLobby?: Pedido;
    gerarConvite?: Pedido;
    /** Respostas de `GET .../matches/?cursor=...`, em ordem. */
    mais?: Pedido[];
    /** Por "MÉTODO url". */
    escritas?: Record<string, Pedido>;
  } = {},
) {
  vi.useFakeTimers();
  vi.stubEnv("TZ", "America/Sao_Paulo");
  const fila = [...partidas];
  const mais = [...(opcoes.mais ?? [])];
  const detalhes = [...(opcoes.detalhes ?? [responde(200, detalhe())])];
  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    const metodo = init?.method ?? "GET";
    const escrita = opcoes.escritas?.[`${metodo} ${url}`];
    if (escrita !== undefined) return escrita(init);
    if (url === URL_DETALHE) {
      const pedido = detalhes.length > 1 ? detalhes.shift() : detalhes[0];
      if (pedido !== undefined) return pedido(init);
    }
    if (url === "/api/csrf/") return Promise.resolve(respostaJson(200, { token: "t".repeat(64) }));
    if (url === URL_BANIDOS) return Promise.resolve(semBanidos());
    if (url === URL_LOBBIES) {
      if (init?.method !== "POST") return Promise.resolve(respostaJson(200, []));
      if (opcoes.abrirLobby !== undefined) return opcoes.abrirLobby(init);
    }
    if (url === URL_CONVITES) {
      if (init?.method !== "POST") return Promise.resolve(respostaJson(200, []));
      if (opcoes.gerarConvite !== undefined) return opcoes.gerarConvite(init);
    }
    if (url === URL_PARTIDAS) {
      const pedido = fila.length > 1 ? fila.shift() : fila[0];
      if (pedido !== undefined) return pedido(init);
    }
    if (url.startsWith(`${URL_PARTIDAS}?cursor=`)) {
      const pedido = mais.length > 1 ? mais.shift() : mais[0];
      if (pedido !== undefined) return pedido(init);
    }
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  const chamadas = (url: string) => fetchFalso.mock.calls.filter(([alvo]) => String(alvo) === url);
  return { chamadas, unmount: tela.unmount };
}

async function clicar(nome: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: nome }));
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function tentarDeNovo() {
  await clicar(DE_NOVO);
}

const secao = () => screen.getByRole("region", { name: TITULO });
const aberta = () => screen.getByRole("region", { name: TITULO_ABERTA });
const textos = (elemento: HTMLElement) =>
  Array.from(elemento.querySelectorAll("p, span"), (um) => um.textContent);
const itens = () => within(secao()).queryAllByRole("listitem");
const vemDepois = (antes: HTMLElement, depois: HTMLElement) =>
  expect(antes.compareDocumentPosition(depois) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

describe("partida em andamento", () => {
  it("fica no alto, com a data e os dois times pelo número de membro", async () => {
    await abrir([lista([ABERTA])]);

    expect(textos(aberta())).toEqual([
      "03/01/2027 às 14:05",
      "Time 1: Membro 1, Membro 3",
      "Time 2: Membro 2",
    ]);
    vemDepois(screen.getByRole("button", { name: "Abrir lobby" }), aberta());
    vemDepois(aberta(), screen.getByRole("heading", { name: "Membros" }));
    expect(within(secao()).getByText(VAZIO)).toBeInTheDocument();
    expect(itens()).toHaveLength(0);
  });

  it("para a responsável, fica antes dos convites", async () => {
    await abrir([lista([ABERTA])], { detalhes: [DONA] });

    vemDepois(aberta(), screen.getByRole("button", { name: "Gerar convite" }));
  });

  it("sem partida aberta não há a seção", async () => {
    await abrir([lista([partida(ID_B)])]);

    expect(itens()).toHaveLength(1);
    expect(screen.queryByRole("region", { name: TITULO_ABERTA })).not.toBeInTheDocument();
  });
});

describe("histórico", () => {
  it("fica no fim, na ordem do servidor, com placar e mapa", async () => {
    await abrir([
      lista([
        ABERTA,
        partida(ID_B),
        partida(ID_C, {
          started_at: "2027-01-02T02:30:00Z",
          map: "de_inferno",
          score1: 0,
          score2: 13,
        }),
      ]),
    ]);

    expect(itens().map(textos)).toEqual([
      ["03/01/2027 às 14:05", "13 x 7 · de_dust2", "Time 1: Membro 2", "Time 2: Membro 3"],
      ["01/01/2027 às 23:30", "0 x 13 · de_inferno", "Time 1: Membro 2", "Time 2: Membro 3"],
    ]);
    vemDepois(screen.getByRole("heading", { name: "Membros" }), secao());
    vemDepois(screen.getByRole("button", { name: "Sair da comunidade" }), secao());
    expect(screen.queryByText(VAZIO)).not.toBeInTheDocument();
  });

  it("quem não está mais na comunidade aparece como Ex-membro, por último", async () => {
    await abrir([
      lista([partida(ID_B, { players: [jogador(SAIU, 1), jogador(MEMBRO_3, 1)] })]),
    ]);

    expect(within(secao()).getByText("Time 1: Membro 1, Ex-membro")).toBeInTheDocument();
  });

  it("sem partidas, a frase de vazio", async () => {
    await abrir([lista([])]);

    expect(within(secao()).getByText(VAZIO)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("com mais páginas, mostra Ver mais antigas e não a frase de corte", async () => {
    await abrir([lista([partida(ID_B)], "cursor")]);

    expect(within(secao()).getByRole("button", { name: MAIS })).toBeInTheDocument();
    expect(screen.queryByText("Mostrando as 50 mais recentes.")).not.toBeInTheDocument();
  });

  it("sem mais páginas, não mostra Ver mais antigas", async () => {
    await abrir([lista([partida(ID_B)])]);

    expect(itens()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });
});

describe("ver mais antigas", () => {
  const inicio = partida(ID_C, { started_at: "2027-01-02T17:05:00Z" });
  const pagina1 = () => lista([inicio], "c1");
  const pagina2 = (next_cursor: unknown = null) =>
    lista([partida(ID_D, { started_at: "2027-01-01T17:05:00Z" })], next_cursor);
  const pagina3 = lista([partida(ID_E, { started_at: "2026-12-31T17:05:00Z" })]);

  async function clicarDentro(container: HTMLElement, nome: string) {
    await act(async () => {
      fireEvent.click(within(container).getByRole("button", { name: nome }));
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  it("busca a próxima página com o cursor e acrescenta ao fim", async () => {
    const tela = await abrir([pagina1()], { mais: [pagina2()] });
    expect(screen.getByRole("button", { name: MAIS })).toBeInTheDocument();

    await clicar(MAIS);

    expect(tela.chamadas(comCursor("c1"))).toHaveLength(1);
    expect(itens().map((item) => textos(item)[0])).toEqual([
      "02/01/2027 às 14:05",
      "01/01/2027 às 14:05",
    ]);
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("codifica o cursor na URL antes de pedir a próxima página", async () => {
    const cursor = "a+b/c=";
    const tela = await abrir([lista([inicio], cursor)], { mais: [pagina2()] });

    await clicar(MAIS);

    expect(tela.chamadas(comCursor("a%2Bb%2Fc%3D"))).toHaveLength(1);
    expect(tela.chamadas(comCursor(cursor))).toHaveLength(0);
    expect(itens()).toHaveLength(2);
  });

  it("na página seguinte, usa o cursor novo e some quando acaba", async () => {
    const tela = await abrir([pagina1()], { mais: [pagina2("c2"), pagina3] });

    await clicar(MAIS);
    expect(screen.getByRole("button", { name: MAIS })).toBeInTheDocument();
    await clicar(MAIS);

    expect(tela.chamadas(comCursor("c1"))).toHaveLength(1);
    expect(tela.chamadas(comCursor("c2"))).toHaveLength(1);
    expect(itens().map((item) => textos(item)[0])).toEqual([
      "02/01/2027 às 14:05",
      "01/01/2027 às 14:05",
      "31/12/2026 às 14:05",
    ]);
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("enquanto carrega, fica apagado com Carregando… e um 2º clique não pede de novo", async () => {
    const tela = await abrir([pagina1()], { mais: [preso] });

    await clicar(MAIS);

    const botao = screen.getByRole("button", { name: CARREGANDO });
    expect(botao).toBeDisabled();
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
    fireEvent.click(botao);
    await avancar(0);

    expect(tela.chamadas(comCursor("c1"))).toHaveLength(1);
    expect(itens()).toHaveLength(1);
  });

  it("sair da página com o pedido em voo aborta", async () => {
    const tela = await abrir([pagina1()], { mais: [preso] });

    await clicar(MAIS);
    const sinal = tela.chamadas(comCursor("c1"))[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });

  it.each<[string, Pedido]>([
    ["500", responde(500, { code: "internal_error" })],
    ["400 de cursor inválido", responde(400, { code: "invalid_request" })],
    ["404", responde(404, { code: "not_found" })],
    ["sem rede", semRede],
    ["corpo que não é objeto", responde(200, [])],
    ["sem a lista", responde(200, { next_cursor: null })],
    ["cursor vazio", lista([partida(ID_D)], "")],
    ["cursor que não é texto", lista([partida(ID_D)], 3)],
    ["um item bom e um ruim", lista([partida(ID_D), 7])],
    ["data ilegível", lista([partida(ID_D, { started_at: "ontem" })])],
  ])("%s: mantém a lista, avisa e não acrescenta", async (_caso, pedido) => {
    await abrir([pagina1()], { mais: [pedido] });

    await clicar(MAIS);

    expect(itens().map((item) => textos(item)[0])).toEqual(["02/01/2027 às 14:05"]);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA_MAIS);
    expect(screen.getByRole("button", { name: DE_NOVO })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("passados 10 s sem resposta, o aviso das mais antigas", async () => {
    await abrir([pagina1()], { mais: [preso] });

    await clicar(MAIS);
    expect(screen.getByRole("button", { name: CARREGANDO })).toBeInTheDocument();

    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA_MAIS);
    expect(itens()).toHaveLength(1);
  });

  it("Tentar de novo refaz o mesmo cursor e acrescenta no sucesso", async () => {
    const tela = await abrir([pagina1()], { mais: [responde(500, {}), pagina2()] });

    await clicar(MAIS);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA_MAIS);

    await clicar(DE_NOVO);

    expect(tela.chamadas(comCursor("c1"))).toHaveLength(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(itens()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("sessão expirada na próxima página: aviso, lista fica, sem Tentar de novo", async () => {
    await abrir([pagina1()], { mais: [responde(403, { code: "not_authenticated" })] });

    await clicar(MAIS);

    expect(itens()).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button", { name: DE_NOVO })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("falha na página 3 mantém as páginas já carregadas e o retry refaz o cursor certo", async () => {
    const tela = await abrir([pagina1()], { mais: [pagina2("c2"), responde(500, {}), pagina3] });

    await clicar(MAIS);
    await clicar(MAIS);

    expect(itens()).toHaveLength(2);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA_MAIS);

    await clicar(DE_NOVO);

    expect(tela.chamadas(comCursor("c2"))).toHaveLength(2);
    expect(itens().map((item) => textos(item)[0])).toEqual([
      "02/01/2027 às 14:05",
      "01/01/2027 às 14:05",
      "31/12/2026 às 14:05",
    ]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("sessão expirada na página 3 mantém as páginas já carregadas", async () => {
    await abrir([pagina1()], {
      mais: [pagina2("c2"), responde(403, { code: "not_authenticated" })],
    });

    await clicar(MAIS);
    await clicar(MAIS);

    expect(itens()).toHaveLength(2);
    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button", { name: DE_NOVO })).not.toBeInTheDocument();
  });

  it.each<[string, Pedido, string]>([
    ["falha", responde(500, {}), FALHA_MAIS],
    ["sessão expirada", responde(403, { code: "not_authenticated" }), SESSAO],
  ])("%s: o aviso que troca o botão recebe o foco", async (_caso, pedido, texto) => {
    await abrir([pagina1()], { mais: [pedido] });
    screen.getByRole("button", { name: MAIS }).focus();

    await clicar(MAIS);

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(texto);
    expect(aviso).toHaveFocus();
  });

  it.each<[string, number, unknown, string]>([
    ["falha", 500, {}, FALHA_MAIS],
    ["sessão expirada", 403, { code: "not_authenticated" }, SESSAO],
  ])("%s: não tira o foco de quem foi para outro campo", async (_caso, status, corpo, texto) => {
    let responder: () => void = () => {};
    const depois: Pedido = () =>
      new Promise<Response>((resolver) => {
        responder = () => resolver(respostaJson(status, corpo));
      });
    await abrir([pagina1()], { mais: [depois] });
    await clicar(MAIS);
    const campo = document.body.appendChild(document.createElement("input"));
    onTestFinished(() => campo.remove());
    campo.focus();

    await act(async () => {
      responder();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    expect(campo).toHaveFocus();
  });

  it("passados 10 s sem resposta, o aviso recebe o foco", async () => {
    await abrir([pagina1()], { mais: [preso] });

    await clicar(MAIS);
    await avancar(10_000);

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(FALHA_MAIS);
    expect(aviso).toHaveFocus();
  });

  it("se Tentar de novo falha outra vez, o foco volta ao aviso", async () => {
    await abrir([pagina1()], { mais: [responde(500, {}), preso] });

    await clicar(MAIS);
    screen.getByRole("button", { name: DE_NOVO }).focus();
    await clicar(DE_NOVO);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await avancar(10_000);

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(FALHA_MAIS);
    expect(aviso).toHaveFocus();
  });

  it("na carga que dá certo, o foco vai à primeira partida recém-carregada, sem rolar", async () => {
    await abrir([pagina1()], { mais: [lista([ABERTA, partida(ID_D), partida(ID_E)], "c2")] });
    screen.getByRole("button", { name: MAIS }).focus();
    const focosEm = espiarFoco();

    await clicar(MAIS);

    const nova = itens()[1];
    expect(nova).toBeDefined();
    if (nova === undefined) return;
    expect(itens()).toHaveLength(3);
    expect(nova).toHaveFocus();
    expect(focosEm(nova)).toEqual([[{ preventScroll: true }]]);
  });

  it("a cada carga, o foco vai à primeira das que acabaram de chegar", async () => {
    await abrir([pagina1()], { mais: [pagina2("c2"), pagina3] });

    screen.getByRole("button", { name: MAIS }).focus();
    await clicar(MAIS);
    screen.getByRole("button", { name: MAIS }).focus();
    await clicar(MAIS);

    expect(itens()).toHaveLength(3);
    expect(itens()[2]).toHaveFocus();
  });

  it("se o acionamento não move o foco para o botão, a 2ª carga ainda leva à primeira nova", async () => {
    await abrir([pagina1()], { mais: [pagina2("c2"), pagina3] });

    await clicar(MAIS);
    expect(itens()[1]).toHaveFocus();
    await clicar(MAIS);

    expect(itens()[2]).toHaveFocus();
  });

  it("se o acionamento não move o foco para o botão, a falha da 2ª carga foca o aviso", async () => {
    await abrir([pagina1()], { mais: [pagina2("c2"), responde(500, {})] });

    await clicar(MAIS);
    expect(itens()[1]).toHaveFocus();
    await clicar(MAIS);

    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("depois de Tentar de novo que dá certo, o foco vai à primeira nova", async () => {
    await abrir([pagina1()], { mais: [responde(500, {}), pagina2()] });

    await clicar(MAIS);
    screen.getByRole("button", { name: DE_NOVO }).focus();
    await clicar(DE_NOVO);

    expect(itens()).toHaveLength(2);
    expect(itens()[1]).toHaveFocus();
  });

  it("na carga que dá certo, não tira o foco de quem foi para outro campo", async () => {
    let responder: () => void = () => {};
    const depois: Pedido = () =>
      new Promise<Response>((resolver) => {
        responder = () =>
          resolver(respostaJson(200, { matches: [partida(ID_D)], next_cursor: null }));
      });
    await abrir([pagina1()], { mais: [depois] });
    await clicar(MAIS);
    const campo = document.body.appendChild(document.createElement("input"));
    onTestFinished(() => campo.remove());
    campo.focus();

    await act(async () => {
      responder();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(itens()).toHaveLength(2);
    expect(campo).toHaveFocus();
  });

  it("para a responsável, as partidas novas também têm Corrigir resultado e Apagar partida", async () => {
    await abrir([pagina1()], { detalhes: [DONA], mais: [pagina2()] });

    await clicar(MAIS);

    const nova = itens()[1];
    expect(nova).toBeDefined();
    if (nova === undefined) return;
    expect(within(nova).getByRole("button", { name: "Corrigir resultado" })).toBeInTheDocument();
    expect(within(nova).getByRole("button", { name: "Apagar partida" })).toBeInTheDocument();
  });

  it("para membro comum, as partidas novas não têm botões de ação", async () => {
    await abrir([pagina1()], { mais: [pagina2()] });

    await clicar(MAIS);

    const nova = itens()[1];
    expect(nova).toBeDefined();
    if (nova === undefined) return;
    expect(within(nova).queryByRole("button")).not.toBeInTheDocument();
  });

  it("depois de apagar, a recarga volta à primeira página sem as páginas antigas", async () => {
    await abrir([pagina1(), lista([inicio])], {
      detalhes: [DONA],
      mais: [pagina2()],
      escritas: { [`DELETE /api/matches/${ID_D}/`]: semCorpo },
    });

    await clicar(MAIS);
    expect(itens()).toHaveLength(2);

    const segunda = itens()[1];
    expect(segunda).toBeDefined();
    if (segunda === undefined) return;
    await clicarDentro(segunda, "Apagar partida");
    await clicar("Confirmar exclusão");

    expect(itens().map((item) => textos(item)[0])).toEqual(["02/01/2027 às 14:05"]);
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("depois de limpar, a recarga volta à primeira página sem as páginas antigas", async () => {
    await abrir([pagina1(), lista([])], {
      detalhes: [DONA],
      mais: [pagina2()],
      escritas: {
        [`POST /api/communities/${UUID_COMUNIDADE}/matches/clear/`]: responde(200, { deleted: 2 }),
      },
    });

    await clicar(MAIS);
    expect(itens()).toHaveLength(2);

    await clicar("Limpar histórico");
    await clicar("Confirmar limpeza");

    expect(itens()).toHaveLength(0);
    expect(within(secao()).getByText(VAZIO)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: MAIS })).not.toBeInTheDocument();
  });

  it("a partida em andamento continua uma vez no alto ao carregar mais", async () => {
    await abrir([lista([ABERTA, inicio], "c1")], { mais: [pagina2()] });

    await clicar(MAIS);

    expect(screen.getAllByRole("heading", { name: TITULO_ABERTA })).toHaveLength(1);
    expect(textos(aberta())[0]).toBe("03/01/2027 às 14:05");
    expect(itens().map((item) => textos(item)[0])).toEqual([
      "02/01/2027 às 14:05",
      "01/01/2027 às 14:05",
    ]);
  });
});

describe("quando as partidas não vêm", () => {
  it.each<[string, Pedido]>([
    ["500", responde(500, { code: "internal_error" })],
    ["404", responde(404, { code: "not_found" })],
    ["corpo que não é objeto", responde(200, [])],
    ["sem a lista", responde(200, { next_cursor: null })],
    ["cursor vazio", lista([], "")],
    ["cursor que não é texto", lista([], 3)],
    ["id que não é UUID", lista([partida("x")])],
    ["started_by_active ausente", lista([partida(ID_B, { started_by_active: undefined })])],
    ["started_by_active que não é booleano", lista([partida(ID_B, { started_by_active: "sim" })])],
    ["data ilegível", lista([partida(ID_B, { started_at: "ontem" })])],
    ["fim que não é data", lista([partida(ID_B, { ended_at: 5 })])],
    ["encerrada sem placar", lista([partida(ID_B, { score1: null })])],
    ["encerrada sem o outro placar", lista([partida(ID_B, { score2: "7" })])],
    ["placar fracionado", lista([partida(ID_B, { score1: 1.5 })])],
    ["o outro placar fracionado", lista([partida(ID_B, { score2: 0.5 })])],
    ["mapa que não é texto", lista([partida(ID_B, { map: null })])],
    ["jogadores que não são lista", lista([partida(ID_B, { players: null })])],
    ["jogador sem UUID", lista([partida(ID_B, { players: [jogador("x", 1)] })])],
    ["time fora de 1 e 2", lista([partida(ID_B, { players: [jogador(MEMBRO_1, 3)] })])],
    ["um item bom e um ruim", lista([partida(ID_B), 7])],
  ])("%s: o aviso no alto, sem a seção Partidas", async (_caso, pedido) => {
    await abrir([pedido]);

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(FALHA);
    vemDepois(screen.getByRole("button", { name: "Abrir lobby" }), aviso);
    vemDepois(aviso, screen.getByRole("heading", { name: "Membros" }));
    expect(screen.getByRole("button", { name: DE_NOVO })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: TITULO })).not.toBeInTheDocument();
  });

  it("passados 10 s sem resposta, o aviso", async () => {
    await abrir([preso]);
    expect(within(secao()).getByRole("status")).toBeInTheDocument();

    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("sem sessão, o aviso de sessão sem Tentar de novo", async () => {
    await abrir([responde(403, { code: "not_authenticated" })]);

    expect(within(secao()).getByRole("alert")).toHaveTextContent(SESSAO);
    expect(within(secao()).queryByRole("button")).not.toBeInTheDocument();
  });

  it("Tentar de novo mostra Carregando até a resposta, e sair da página aborta o pedido", async () => {
    const tela = await abrir([responde(500, {}), preso]);

    await tentarDeNovo();

    expect(within(secao()).getByRole("status")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const sinal = tela.chamadas(URL_PARTIDAS)[1]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });

  it("Tentar de novo recarrega membros e partidas juntos", async () => {
    const comNovato = detalhe({
      members: [
        ...detalhe().members,
        { member_id: SAIU, role: "member", joined_at: "2026-12-04T00:00:00Z" },
      ],
    });
    const tela = await abrir(
      [responde(500, {}), lista([partida(ID_B, { players: [jogador(SAIU, 1)] })])],
      { detalhes: [responde(200, detalhe()), responde(200, comNovato)] },
    );

    await tentarDeNovo();

    expect(within(secao()).getByText("Time 1: Membro 4")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(tela.chamadas(URL_PARTIDAS)).toHaveLength(2);
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(2);
  });

  it("Tentar de novo apaga o aviso velho de convite", async () => {
    const limite = "Já há 10 convites ativos. Revogue um ou espere um deles vencer ou esgotar.";
    await abrir([responde(500, {}), lista([])], {
      detalhes: [DONA],
      gerarConvite: responde(409, { code: "invite_limit_reached" }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gerar convite" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(limite)).toBeInTheDocument();

    await tentarDeNovo();

    expect(within(secao()).getByText(VAZIO)).toBeInTheDocument();
    expect(screen.queryByText(limite)).not.toBeInTheDocument();
  });

  // A recarga desmonta o botão de abrir lobby e cortaria o envio sem aviso.
  it("com o lobby abrindo, Tentar de novo fica apagado", async () => {
    const tela = await abrir([responde(500, {})], { abrirLobby: preso });
    expect(screen.getByRole("button", { name: DE_NOVO })).toBeEnabled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Abrir lobby" }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole("button", { name: DE_NOVO })).toBeDisabled();
    expect(tela.chamadas(URL_LOBBIES).filter(([, init]) => init?.method === "POST")).toHaveLength(
      1,
    );
  });
});

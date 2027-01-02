import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  URL_BANIDOS,
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
} from "../../test/comunidades";
import { espiarFoco } from "../../test/foco";
import { MEMBRO_1, MEMBRO_3, UUID_COMUNIDADE, respostaJson } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const ID_ABERTA = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_NOVA = "cccccccc-3333-4333-8333-333333333333";
const ID_VELHA = "dddddddd-4444-4444-8444-444444444444";
const ID_CONVITE = "bbbbbbbb-2222-4222-8222-222222222222";
const TOKEN = "t".repeat(64);

const BASE = `/api/communities/${UUID_COMUNIDADE}`;
const URL_CONVITES = `${BASE}/invites/`;
const URL_LIMPAR = `${BASE}/matches/clear/`;
const URL_CSRF = "/api/csrf/";
const apagar = (id: string) => `/api/matches/${id}/`;
const resultadoDe = (id: string) => `/api/matches/${id}/result/`;
const cancelarDe = (id: string) => `/api/matches/${id}/cancel/`;

const APAGAR = "Apagar partida";
const LIMPAR = "Limpar histórico";
const CONFIRMAR_EXCLUSAO = "Confirmar exclusão";
const CONFIRMAR_LIMPEZA = "Confirmar limpeza";
const CANCELAR = "Cancelar";
const ATUALIZAR = "Atualizar";

const FRASE_APAGAR = "A partida sai do histórico e não dá para desfazer.";
const FRASE_LIMPAR =
  "Todas as partidas encerradas saem do histórico, inclusive as que não estão na tela. A partida em andamento fica. Não dá para desfazer.";
const FALHA = "Não foi possível confirmar. Atualize e confira o histórico.";
const MUITAS = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const VAZIO = "Nenhuma partida encerrada ainda.";

/** A responsável é o `MEMBRO_1`, e o `MEMBRO_3` é membro comum. */
const DONA = {
  members: [
    { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-01T00:00:00Z" },
    { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
  ],
};

const UM_CONVITE = {
  id: ID_CONVITE,
  expires_at: "2027-01-10T12:00:00Z",
  max_uses: 10,
  uses: 0,
};

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

const semCorpo: Pedido = () => Promise.resolve(new Response(null, { status: 204 }));

const preso: Pedido = (init) =>
  new Promise<Response>((_resolver, rejeitar) => {
    init?.signal?.addEventListener("abort", () =>
      rejeitar(new DOMException("Aborted", "AbortError")),
    );
  });

const semRede: Pedido = () => Promise.reject(new TypeError("Failed to fetch"));

function partida(id: string, extras: Record<string, unknown> = {}) {
  return {
    id,
    community_id: UUID_COMUNIDADE,
    started_by: MEMBRO_1,
    started_by_active: true,
    started_at: "2027-01-03T17:05:00Z",
    ended_at: "2027-01-03T18:00:00Z",
    map: "de_inferno",
    score1: 13,
    score2: 9,
    source: "manual",
    players: [
      { member_id: MEMBRO_1, team: 1 },
      { member_id: MEMBRO_3, team: 2 },
    ],
    ...extras,
  };
}

const ABERTA = partida(ID_ABERTA, { ended_at: null, map: "", score1: null, score2: null });

const lista = (matches: unknown[], next_cursor: unknown = null) =>
  responde(200, { matches, next_cursor });

interface Opcoes {
  comunidade?: Record<string, unknown>;
  /** Uma resposta por busca do detalhe; a última se repete. */
  detalhes?: Pedido[];
  /** Uma resposta por busca das partidas; a última se repete. */
  partidas?: Pedido[];
  banidos?: unknown[];
  convites?: unknown[];
  /** Por "MÉTODO url". */
  escritas?: Record<string, Pedido>;
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function abrir(opcoes: Opcoes = {}) {
  vi.stubEnv("TZ", "America/Sao_Paulo");
  vi.useFakeTimers();
  const partidas = [...(opcoes.partidas ?? [lista([partida(ID_NOVA)])])];
  const detalhes = [
    ...(opcoes.detalhes ?? [responde(200, detalhe(opcoes.comunidade ?? DONA))]),
  ];
  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    const metodo = init?.method ?? "GET";
    if (metodo === "GET") {
      if (url === URL_DETALHE) {
        const pedido = detalhes.length > 1 ? detalhes.shift() : detalhes[0];
        if (pedido !== undefined) return pedido(init);
      }
      if (url === URL_LOBBIES) return Promise.resolve(respostaJson(200, []));
      if (url === URL_BANIDOS) {
        return Promise.resolve(respostaJson(200, opcoes.banidos ?? []));
      }
      if (url === URL_CONVITES) {
        return Promise.resolve(respostaJson(200, opcoes.convites ?? [UM_CONVITE]));
      }
      if (url === URL_CSRF) return Promise.resolve(respostaJson(200, { token: TOKEN }));
      if (url === URL_PARTIDAS) {
        const pedido = partidas.length > 1 ? partidas.shift() : partidas[0];
        if (pedido !== undefined) return pedido(init);
      }
    }
    const escrita = opcoes.escritas?.[`${metodo} ${url}`];
    if (escrita !== undefined) return escrita(init);
    return Promise.reject(new Error(`pedido não previsto: ${metodo} ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  const chamadas = (pedido: string) =>
    fetchFalso.mock.calls
      .filter(([alvo, init]) => `${init?.method ?? "GET"} ${String(alvo)}` === pedido)
      .map(([alvo, init]) => [String(alvo), init] as [string, RequestInit | undefined]);
  return {
    chamadas,
    vezes: (pedido: string) => chamadas(pedido).length,
    sinal: (pedido: string) => chamadas(pedido)[0]?.[1]?.signal,
    unmount: tela.unmount,
  };
}

const historico = () => screen.getByRole("region", { name: "Partidas" });
const botao = (nome: string) => screen.getByRole("button", { name: nome });
const botoes = (nome: string) => screen.getAllByRole("button", { name: nome });
const semBotao = (nome: string) =>
  expect(screen.queryByRole("button", { name: nome })).not.toBeInTheDocument();

async function apertar(elemento: HTMLElement, detail = 1) {
  await act(async () => {
    fireEvent.click(elemento, { detail });
    await vi.advanceTimersByTimeAsync(0);
  });
}

const clicar = (nome: string, detail = 1) => apertar(botao(nome), detail);

const ACAO_APAGAR = {
  nome: "apagar",
  botao: APAGAR,
  confirmar: CONFIRMAR_EXCLUSAO,
  pedido: `DELETE ${apagar(ID_NOVA)}`,
} as const;
const ACAO_LIMPAR = {
  nome: "limpar",
  botao: LIMPAR,
  confirmar: CONFIRMAR_LIMPEZA,
  pedido: `POST ${URL_LIMPAR}`,
} as const;
const ACOES = [ACAO_APAGAR, ACAO_LIMPAR] as const;

type Acao = (typeof ACOES)[number];

const escritasPara = (acao: Acao, resposta: Pedido): Record<string, Pedido> => ({
  [acao.pedido]: resposta,
});

async function comecar(acao: Acao) {
  if (acao === ACAO_APAGAR) await apertar(botoes(APAGAR)[0] as HTMLElement);
  else await clicar(LIMPAR);
  await clicar(acao.confirmar);
}

function digitar(time1: string, time2: string, mapa: string) {
  fireEvent.change(screen.getByLabelText("Time 1"), { target: { value: time1 } });
  fireEvent.change(screen.getByLabelText("Time 2"), { target: { value: time2 } });
  fireEvent.change(screen.getByLabelText("Mapa"), { target: { value: mapa } });
}

const ESCRITAS = [
  "Registrar resultado",
  "Cancelar partida",
  "Corrigir resultado",
  APAGAR,
  LIMPAR,
  "Abrir lobby",
  "Gerar convite",
  "Revogar",
  "Remover",
  "Banir",
];

describe("quem vê", () => {
  it("a responsável vê Apagar partida em cada encerrada, descrito pela data, e Limpar histórico", async () => {
    await abrir({
      partidas: [lista([ABERTA, partida(ID_NOVA), partida(ID_VELHA, { started_at: "2027-01-02T02:30:00Z" })])],
    });

    const botoesApagar = within(historico()).getAllByRole("button", { name: APAGAR });
    expect(botoesApagar).toHaveLength(2);
    expect(botoesApagar[0]).toHaveAccessibleDescription("03/01/2027 às 14:05");
    expect(botoesApagar[1]).toHaveAccessibleDescription("01/01/2027 às 23:30");
    expect(botao(LIMPAR)).toBeInTheDocument();
    const aberta = screen.getByRole("region", { name: "Em andamento" });
    expect(within(aberta).queryByRole("button", { name: APAGAR })).not.toBeInTheDocument();
  });

  it("quem não é responsável não vê Apagar partida nem Limpar histórico", async () => {
    await abrir({ comunidade: detalhe(), partidas: [lista([partida(ID_NOVA)])] });

    expect(within(historico()).getByText("13 x 9 · de_inferno")).toBeInTheDocument();
    semBotao(APAGAR);
    semBotao(LIMPAR);
  });

  it.each<[string, unknown[]]>([
    ["lista vazia", []],
    ["só a partida em andamento", [ABERTA]],
  ])("sem partida encerrada (%s), Limpar histórico não aparece", async (_caso, partidas) => {
    await abrir({ partidas: [lista(partidas)] });

    semBotao(LIMPAR);
    if (partidas.length === 0) expect(screen.getByText(VAZIO)).toBeInTheDocument();
  });

  it("com histórico cortado, Limpar histórico aparece", async () => {
    await abrir({
      partidas: [lista([partida(ID_NOVA)], "a+b")],
      escritas: escritasPara(ACAO_LIMPAR, responde(200, { deleted: 50 })),
    });

    await clicar(LIMPAR);

    expect(screen.getByText(FRASE_LIMPAR)).toBeInTheDocument();
  });
});

describe("dois passos", () => {
  it("Apagar partida: o 1º toque só abre a confirmação, e Cancelar fecha sem enviar", async () => {
    const tela = await abrir();

    await apertar(botoes(APAGAR)[0] as HTMLElement);

    expect(screen.getByText(FRASE_APAGAR)).toHaveFocus();
    expect(botao(CONFIRMAR_EXCLUSAO)).toBeEnabled();
    expect(botao(CONFIRMAR_EXCLUSAO)).toHaveAccessibleDescription(
      `${FRASE_APAGAR} 03/01/2027 às 14:05`,
    );
    expect(botao(CANCELAR)).toHaveAccessibleDescription(`${FRASE_APAGAR} 03/01/2027 às 14:05`);
    expect(tela.vezes(ACAO_APAGAR.pedido)).toBe(0);
    expect(tela.vezes(`GET ${URL_CSRF}`)).toBe(0);

    await clicar(CANCELAR);

    expect(screen.queryByText(FRASE_APAGAR)).not.toBeInTheDocument();
    expect(botoes(APAGAR)[0]).toBeEnabled();
    expect(botoes(APAGAR)[0]).toHaveFocus();
    expect(tela.vezes(`GET ${URL_CSRF}`)).toBe(0);
  });

  it("Apagar partida em duas linhas: Cancelar devolve o foco ao botão da linha certa", async () => {
    await abrir({
      partidas: [
        lista([partida(ID_NOVA), partida(ID_VELHA, { started_at: "2027-01-02T02:30:00Z" })]),
      ],
    });

    await apertar(botoes(APAGAR)[1] as HTMLElement);
    await clicar(CANCELAR);

    expect(botoes(APAGAR)[1]).toHaveFocus();
  });

  it("Confirmar exclusão manda DELETE da partida certa, com o token, e recarrega no 204", async () => {
    const tela = await abrir({
      partidas: [
        lista([partida(ID_NOVA), partida(ID_VELHA, { started_at: "2027-01-02T02:30:00Z" })]),
      ],
      escritas: { [`DELETE ${apagar(ID_VELHA)}`]: semCorpo },
    });

    await apertar(botoes(APAGAR)[1] as HTMLElement);
    await clicar(CONFIRMAR_EXCLUSAO);

    const pedidos = tela.chamadas(`DELETE ${apagar(ID_VELHA)}`);
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]?.[1]?.method).toBe("DELETE");
    expect(new Headers(pedidos[0]?.[1]?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(pedidos[0]?.[1]?.body).toBeUndefined();
    expect(tela.vezes(`DELETE ${apagar(ID_NOVA)}`)).toBe(0);
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    expect(tela.vezes(`GET ${URL_PARTIDAS}`)).toBe(2);
  });

  it("o segundo clique de um clique duplo em Confirmar exclusão não envia", async () => {
    const tela = await abrir({ escritas: escritasPara(ACAO_APAGAR, semCorpo) });

    await apertar(botoes(APAGAR)[0] as HTMLElement);
    await clicar(CONFIRMAR_EXCLUSAO, 2);

    expect(tela.vezes(ACAO_APAGAR.pedido)).toBe(0);
    expect(tela.vezes(`GET ${URL_CSRF}`)).toBe(0);
    expect(screen.getByText(FRASE_APAGAR)).toBeInTheDocument();
  });

  it("Limpar histórico: o 1º toque só abre a confirmação, e Cancelar fecha sem enviar", async () => {
    const tela = await abrir({
      partidas: [lista([ABERTA, partida(ID_NOVA)])],
      escritas: escritasPara(ACAO_LIMPAR, responde(200, { deleted: 1 })),
    });

    await clicar(LIMPAR);

    expect(screen.getByText(FRASE_LIMPAR)).toHaveFocus();
    expect(botao(CONFIRMAR_LIMPEZA)).toBeEnabled();
    expect(botao(CONFIRMAR_LIMPEZA)).toHaveAccessibleDescription(FRASE_LIMPAR);
    expect(botao(CANCELAR)).toHaveAccessibleDescription(FRASE_LIMPAR);
    expect(tela.vezes(ACAO_LIMPAR.pedido)).toBe(0);
    expect(tela.vezes(`GET ${URL_CSRF}`)).toBe(0);

    await clicar(CANCELAR);

    expect(screen.queryByText(FRASE_LIMPAR)).not.toBeInTheDocument();
    expect(botao(LIMPAR)).toBeEnabled();
    expect(botao(LIMPAR)).toHaveFocus();
    expect(tela.vezes(`GET ${URL_CSRF}`)).toBe(0);
  });

  it("Cancelar com o gatilho bloqueado fica no bloco de ações", async () => {
    await abrir({
      partidas: [lista([ABERTA, partida(ID_NOVA)])],
      escritas: { [`POST /api/communities/${UUID_COMUNIDADE}/lobbies/`]: preso },
    });
    await clicar(LIMPAR);
    await clicar("Abrir lobby");
    expect(botao(CONFIRMAR_LIMPEZA)).toBeDisabled();

    await clicar(CANCELAR);

    expect(botao(LIMPAR)).toBeDisabled();
    expect(botao(LIMPAR).parentElement).toHaveFocus();
  });

  it("Confirmar limpeza manda POST para matches/clear/, com o token, e recarrega no 200", async () => {
    const tela = await abrir({
      partidas: [lista([ABERTA, partida(ID_NOVA)]), lista([])],
      escritas: escritasPara(ACAO_LIMPAR, responde(200, { deleted: 1 })),
    });

    await clicar(LIMPAR);
    await clicar(CONFIRMAR_LIMPEZA);

    const pedidos = tela.chamadas(ACAO_LIMPAR.pedido);
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]?.[1]?.method).toBe("POST");
    expect(new Headers(pedidos[0]?.[1]?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(pedidos[0]?.[1]?.body).toBeUndefined();
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    expect(tela.vezes(`GET ${URL_PARTIDAS}`)).toBe(2);
    expect(screen.getByText(VAZIO)).toBeInTheDocument();
  });

  it("o segundo clique de um clique duplo em Confirmar limpeza não envia", async () => {
    const tela = await abrir({ escritas: escritasPara(ACAO_LIMPAR, responde(200, { deleted: 1 })) });

    await clicar(LIMPAR);
    await clicar(CONFIRMAR_LIMPEZA, 2);

    expect(tela.vezes(ACAO_LIMPAR.pedido)).toBe(0);
    expect(tela.vezes(`GET ${URL_CSRF}`)).toBe(0);
    expect(screen.getByText(FRASE_LIMPAR)).toBeInTheDocument();
  });

  it.each<Acao>(ACOES)(
    "$nome: Confirmar devolve o foco ao bloco de ações enquanto envia",
    async (acao) => {
      await abrir({ escritas: escritasPara(acao, preso) });
      if (acao === ACAO_APAGAR) await apertar(botoes(APAGAR)[0] as HTMLElement);
      else await clicar(LIMPAR);

      await clicar(acao.confirmar);

      const gatilho = acao === ACAO_APAGAR ? (botoes(APAGAR)[0] as HTMLElement) : botao(LIMPAR);
      expect(gatilho).toBeDisabled();
      expect(gatilho.parentElement).toHaveFocus();
    },
  );

  it.each<Acao>(ACOES)(
    "$nome: a falha depois de Confirmar deixa o foco no bloco de ações",
    async (acao) => {
      await abrir({ escritas: escritasPara(acao, responde(500, { code: "internal_error" })) });
      if (acao === ACAO_APAGAR) await apertar(botoes(APAGAR)[0] as HTMLElement);
      else await clicar(LIMPAR);

      await clicar(acao.confirmar);

      expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
      const gatilho = acao === ACAO_APAGAR ? (botoes(APAGAR)[0] as HTMLElement) : botao(LIMPAR);
      expect(gatilho).toBeEnabled();
      expect(gatilho.parentElement).toHaveFocus();
    },
  );
});

describe("respostas", () => {
  it.each<[Acao, Pedido]>([
    [ACAO_APAGAR, semCorpo],
    [ACAO_LIMPAR, responde(200, { deleted: 1 })],
  ])("$nome: o sucesso devolve o foco ao cabeçalho de Partidas", async (acao, resposta) => {
    await abrir({ escritas: escritasPara(acao, resposta) });
    const focosEm = espiarFoco();

    await comecar(acao);

    const partidas = screen.getByRole("heading", { name: "Partidas" });
    expect(partidas).toHaveFocus();
    // Apagar e limpar seguem rolando até o cabeçalho: só salvar resultado segura a posição.
    expect(focosEm(partidas)).toHaveLength(1);
    expect(focosEm(partidas)).not.toContainEqual([{ preventScroll: true }]);
  });

  it("se a recarga falha e Tentar de novo dá certo, não herda o foco da seção", async () => {
    await abrir({
      escritas: escritasPara(ACAO_APAGAR, semCorpo),
      detalhes: [
        responde(200, detalhe(DONA)),
        responde(500, { code: "internal_error" }),
        responde(200, detalhe(DONA)),
      ],
    });

    await comecar(ACAO_APAGAR);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não foi possível carregar a comunidade.",
    );

    await clicar("Tentar de novo");

    expect(screen.getByRole("heading", { name: "Partidas" })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it.each<Acao>(ACOES)("$nome: 404 not_found recarrega sem aviso", async (acao) => {
    const tela = await abrir({
      escritas: escritasPara(acao, responde(404, { code: "not_found" })),
    });

    await comecar(acao);

    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each<Acao>(ACOES)("$nome: 403 not_authenticated mostra a sessão e some o botão", async (acao) => {
    const tela = await abrir({
      escritas: escritasPara(acao, responde(403, { code: "not_authenticated" })),
    });

    await comecar(acao);

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.getByRole("alert")).toHaveFocus();
    semBotao(acao.botao);
    semBotao(acao.confirmar);
    expect(botao("Gerar convite")).toBeEnabled();
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(1);
  });

  it.each<Acao>(ACOES)("$nome: 429 throttled mostra muitas tentativas, sem Atualizar", async (acao) => {
    const tela = await abrir({
      escritas: escritasPara(acao, responde(429, { code: "throttled" })),
    });

    await comecar(acao);

    expect(screen.getByRole("alert")).toHaveTextContent(MUITAS);
    expect(screen.queryByRole("button", { name: ATUALIZAR })).not.toBeInTheDocument();
    expect(botao(acao.botao)).toBeEnabled();
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(1);
  });

  const falhas: [string, string, Pedido][] = [
    ...ACOES.flatMap((acao): [string, string, Pedido][] => [
      [acao.nome, "403 sem permissão", responde(403, { code: "permission_denied" })],
      [acao.nome, "500", responde(500, { code: "internal_error" })],
      [acao.nome, "rede", semRede],
      [acao.nome, "404 com outro código", responde(404, { code: "forbidden" })],
      [
        acao.nome,
        "sucesso com o status errado",
        acao === ACAO_APAGAR ? responde(200, {}) : responde(201, { deleted: 1 }),
      ],
    ]),
    [ACAO_APAGAR.nome, "409 partida em andamento", responde(409, { code: "match_not_finished" })],
  ];

  it.each<[string, string, Pedido]>(falhas)(
    "%s: %s mostra a falha com Atualizar, e Atualizar recarrega a página",
    async (nome, _caso, resposta) => {
      const acao = nome === "apagar" ? ACAO_APAGAR : ACAO_LIMPAR;
      const tela = await abrir({ escritas: escritasPara(acao, resposta) });

      await comecar(acao);

      expect(within(historico()).getByRole("alert")).toHaveTextContent(FALHA);
      expect(botao(ATUALIZAR)).toBeEnabled();
      expect(botao(acao.botao)).toBeEnabled();
      expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(1);

      await clicar(ATUALIZAR);

      expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    },
  );
});

describe("sair da página", () => {
  it.each<Acao>(ACOES)("$nome: pagehide aborta o pedido em voo", async (acao) => {
    const tela = await abrir({ escritas: escritasPara(acao, preso) });
    await comecar(acao);
    const sinal = tela.sinal(acao.pedido);
    expect(sinal?.aborted).toBe(false);

    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(sinal?.aborted).toBe(true);
  });

  it.each<Acao>(ACOES)("$nome: pageshow restaurado recarrega e devolve o botão", async (acao) => {
    const tela = await abrir({ escritas: escritasPara(acao, preso) });
    await comecar(acao);
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    await avancar();

    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    expect(botao(acao.botao)).toBeEnabled();
  });

  it("pageshow restaurado durante a recarga não herda o foco pendente da seção", async () => {
    await abrir({
      escritas: escritasPara(ACAO_APAGAR, semCorpo),
      detalhes: [responde(200, detalhe(DONA)), preso, responde(200, detalhe(DONA))],
    });

    await comecar(ACAO_APAGAR);
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    await avancar();

    expect(screen.getByRole("heading", { name: "Partidas" })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it.each<Acao>(ACOES)("$nome: desmontar aborta o pedido em voo", async (acao) => {
    const tela = await abrir({ escritas: escritasPara(acao, preso) });
    await comecar(acao);
    const sinal = tela.sinal(acao.pedido);
    expect(sinal?.aborted).toBe(false);

    tela.unmount();
    await avancar();

    expect(sinal?.aborted).toBe(true);
  });
});

describe("uma escrita por vez", () => {
  it.each<Acao>(ACOES)(
    "$nome em voo apaga todas as outras escritas até a resposta",
    async (acao) => {
      await abrir({
        partidas: [lista([ABERTA, partida(ID_NOVA)])],
        escritas: escritasPara(acao, preso),
      });
      for (const nome of ESCRITAS) expect(botao(nome)).toBeEnabled();

      await comecar(acao);

      for (const nome of ESCRITAS) expect(botao(nome)).toBeDisabled();

      await avancar(10_000);

      for (const nome of ESCRITAS) expect(botao(nome)).toBeEnabled();
      expect(within(historico()).getByRole("alert")).toHaveTextContent(FALHA);
    },
  );

  const outras: [string, string, () => Promise<void>][] = [
    ["abrir lobby", `POST ${URL_LOBBIES}`, () => clicar("Abrir lobby")],
    [
      "gerar convite",
      `POST ${URL_CONVITES}`,
      () => clicar("Gerar convite"),
    ],
    [
      "revogar convite",
      `DELETE ${URL_CONVITES}${ID_CONVITE}/`,
      async () => {
        await clicar("Revogar");
        await clicar("Confirmar revogação");
      },
    ],
    [
      "registrar resultado",
      `PUT ${resultadoDe(ID_ABERTA)}`,
      async () => {
        await clicar("Registrar resultado");
        digitar("13", "9", "de_dust2");
        await clicar("Continuar");
        await clicar("Confirmar resultado");
      },
    ],
    [
      "cancelar partida",
      `POST ${cancelarDe(ID_ABERTA)}`,
      async () => {
        await clicar("Cancelar partida");
        await clicar("Confirmar cancelamento");
      },
    ],
    [
      "corrigir resultado",
      `PUT ${resultadoDe(ID_NOVA)}`,
      async () => {
        await clicar("Corrigir resultado");
        digitar("13", "7", "de_dust2");
        await clicar("Continuar");
        await clicar("Confirmar correção");
      },
    ],
    [
      "remover membro",
      `DELETE ${BASE}/members/${MEMBRO_3}/`,
      async () => {
        await clicar("Remover");
        await clicar("Confirmar remoção");
      },
    ],
    [
      "banir membro",
      `PUT ${BASE}/bans/${MEMBRO_3}/`,
      async () => {
        await clicar("Banir");
        await clicar("Confirmar banimento");
      },
    ],
  ];

  it.each<[string, string, () => Promise<void>]>(outras)(
    "%s em voo apaga Apagar partida, Limpar histórico e Corrigir resultado",
    async (_nome, pedido, executar) => {
      await abrir({
        partidas: [lista([ABERTA, partida(ID_NOVA)])],
        escritas: { [pedido]: preso },
      });
      expect(botao(APAGAR)).toBeEnabled();
      expect(botao(LIMPAR)).toBeEnabled();
      expect(botao("Corrigir resultado")).toBeEnabled();

      await executar();

      expect(botao(APAGAR)).toBeDisabled();
      expect(botao(LIMPAR)).toBeDisabled();
      expect(botao("Corrigir resultado")).toBeDisabled();
    },
  );

  it.each<Acao>(ACOES)(
    "$nome: a confirmação aberta não envia se outra escrita começar",
    async (acao) => {
      const tela = await abrir({
        partidas: [lista([ABERTA, partida(ID_NOVA)])],
        escritas: { [`POST ${URL_LOBBIES}`]: preso },
      });
      if (acao === ACAO_APAGAR) await apertar(botoes(APAGAR)[0] as HTMLElement);
      else await clicar(LIMPAR);
      expect(botao(acao.confirmar)).toBeEnabled();

      await clicar("Abrir lobby");

      expect(botao(acao.confirmar)).toBeDisabled();
      await clicar(acao.confirmar);
      expect(tela.vezes(acao.pedido)).toBe(0);
    },
  );

  it("o Atualizar de uma falha fica apagado com outra escrita em voo", async () => {
    const tela = await abrir({
      partidas: [lista([ABERTA, partida(ID_NOVA)])],
      escritas: {
        [ACAO_APAGAR.pedido]: semRede,
        [`POST ${URL_LOBBIES}`]: preso,
      },
    });
    await comecar(ACAO_APAGAR);
    expect(botao(ATUALIZAR)).toBeEnabled();

    await clicar("Abrir lobby");

    expect(botao(ATUALIZAR)).toBeDisabled();
    await clicar(ATUALIZAR);
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(1);
  });
});

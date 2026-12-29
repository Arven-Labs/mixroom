import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { URL_DETALHE, URL_LOBBIES, URL_PARTIDAS, detalhe } from "../../test/comunidades";
import { MEMBRO_1, MEMBRO_2, MEMBRO_3, UUID_COMUNIDADE, respostaJson } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const ID_ABERTA = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_ENCERRADA = "cccccccc-3333-4333-8333-333333333333";
const ID_CONVITE = "bbbbbbbb-2222-4222-8222-222222222222";
const BANIDO = "dddddddd-4444-4444-8444-444444444444";
const BASE = `/api/communities/${UUID_COMUNIDADE}`;
const URL_BANIDOS = `${BASE}/bans/`;
const URL_CONVITES = `${BASE}/invites/`;
const URL_CSRF = "/api/csrf/";

const REMOVER_2 = `DELETE ${BASE}/members/${MEMBRO_2}/`;
const BANIR_2 = `PUT ${BASE}/bans/${MEMBRO_2}/`;
const DESBANIR = `DELETE ${BASE}/bans/${BANIDO}/`;
const ABRIR_LOBBY = `POST ${URL_LOBBIES}`;
const REVOGAR = `DELETE ${BASE}/invites/${ID_CONVITE}/`;
const REGISTRAR_PARTIDA = `PUT /api/matches/${ID_ABERTA}/result/`;
const CANCELAR_PARTIDA = `POST /api/matches/${ID_ABERTA}/cancel/`;

const FRASE_REMOVER = "A pessoa pode voltar com um convite ainda ativo.";
const FRASE_BANIR = "A pessoa sai e não entra mais, a não ser que você desbana.";
const FRASE_DESBANIR = "A pessoa só volta com um convite.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const LIMITE = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const NINGUEM = "Ninguém banido.";
const FALHA_DOS_BANIDOS = "Não foi possível carregar os banidos.";
const FALHA_DAS_PARTIDAS = "Não foi possível carregar as partidas.";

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

const MEMBROS = [
  { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-01T15:00:00Z" },
  { member_id: MEMBRO_2, role: "member", joined_at: "2026-12-02T17:05:00Z" },
  { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-04T11:30:00Z" },
];
const UM_BANIDO = [{ member_id: BANIDO, banned_at: "2026-12-03T12:00:00Z" }];

function partida(id: string, extras: Record<string, unknown> = {}) {
  return {
    id,
    community_id: UUID_COMUNIDADE,
    started_by: MEMBRO_1,
    started_at: "2027-01-03T17:05:00Z",
    ended_at: "2027-01-03T18:00:00Z",
    map: "de_inferno",
    score1: 13,
    score2: 9,
    source: "manual",
    players: [
      { member_id: MEMBRO_1, team: 1 },
      { member_id: MEMBRO_2, team: 2 },
    ],
    ...extras,
  };
}

const PARTIDAS = responde(200, {
  matches: [
    partida(ID_ABERTA, { ended_at: null, map: "", score1: null, score2: null }),
    partida(ID_ENCERRADA),
  ],
  next_cursor: null,
});

const UM_CONVITE = responde(200, [
  { id: ID_CONVITE, uses: 0, max_uses: 10, expires_at: "2027-01-10T12:00:00Z" },
]);

interface Opcoes {
  /** Quem olha: a responsável (`MEMBRO_1`) ou o `MEMBRO_2`. */
  eu?: string;
  /** Uma resposta por busca dos banidos; a última se repete. */
  banidos?: Pedido[];
  partidas?: Pedido;
  /** Por "MÉTODO url". */
  escritas?: Record<string, Pedido>;
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** `fetch` falso por método e URL; pedido não previsto é erro. */
async function abrir(opcoes: Opcoes = {}) {
  vi.stubEnv("TZ", "America/Sao_Paulo");
  vi.useFakeTimers();
  const banidos = [...(opcoes.banidos ?? [responde(200, UM_BANIDO)])];
  const corpo = detalhe({ member_id: opcoes.eu ?? MEMBRO_1, members: MEMBROS });

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    const metodo = init?.method ?? "GET";
    if (metodo === "GET") {
      if (url === URL_DETALHE) return Promise.resolve(respostaJson(200, corpo));
      if (url === URL_LOBBIES) return Promise.resolve(respostaJson(200, []));
      if (url === URL_PARTIDAS) return (opcoes.partidas ?? PARTIDAS)(init);
      if (url === URL_CONVITES) return UM_CONVITE(init);
      if (url === URL_CSRF) return Promise.resolve(respostaJson(200, { token: "t".repeat(64) }));
      if (url === URL_BANIDOS) {
        const lista = banidos.length > 1 ? banidos.shift() : banidos[0];
        if (lista) return lista(init);
      }
    }
    const escrita = opcoes.escritas?.[`${metodo} ${url}`];
    if (escrita) return escrita(init);
    return Promise.reject(new Error(`pedido não previsto: ${metodo} ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  const pedidos = () =>
    fetchFalso.mock.calls.map(([alvo, init]) => `${init?.method ?? "GET"} ${String(alvo)}`);
  const vezes = (pedido: string) => pedidos().filter((feito) => feito === pedido).length;
  const sinal = (pedido: string) =>
    fetchFalso.mock.calls.find(
      ([alvo, init]) => `${init?.method ?? "GET"} ${String(alvo)}` === pedido,
    )?.[1]?.signal;
  return { pedidos, vezes, sinal, unmount: tela.unmount };
}

function linhaDoMembro(numero: number): HTMLElement {
  const linha = screen.getByText(`Membro ${numero}`).closest("li");
  if (linha === null) throw new Error(`Membro ${numero} fora de uma linha`);
  return linha;
}

const secaoDosBanidos = () => screen.getByRole("region", { name: "Banidos" });
const botoes = (nome: string) => screen.getAllByRole("button", { name: nome });
const semBotao = (nome: string) =>
  expect(screen.queryByRole("button", { name: nome })).not.toBeInTheDocument();

async function clicarEm(botao: HTMLElement, detail = 1) {
  await act(async () => {
    fireEvent.click(botao, { detail });
    await vi.advanceTimersByTimeAsync(0);
  });
}

const clicar = (nome: string, detail = 1) =>
  clicarEm(screen.getByRole("button", { name: nome }), detail);

const noMembro2 = (nome: string) => within(linhaDoMembro(2)).getByRole("button", { name: nome });

const remover2 = async () => {
  await clicarEm(noMembro2("Remover"));
  await clicar("Confirmar remoção");
};

const banir2 = async () => {
  await clicarEm(noMembro2("Banir"));
  await clicar("Confirmar banimento");
};

const desbanir = async () => {
  await clicar("Desbanir");
  await clicar("Confirmar desbanimento");
};

describe("quem vê a moderação", () => {
  it("a responsável vê a data de cada um, os botões só nos outros, e os banidos", async () => {
    await abrir();

    expect(linhaDoMembro(1)).toHaveTextContent("entrou em 01/12/2026 às 12:00");
    expect(linhaDoMembro(2)).toHaveTextContent("entrou em 02/12/2026 às 14:05");
    expect(linhaDoMembro(3)).toHaveTextContent("entrou em 04/12/2026 às 08:30");
    expect(within(linhaDoMembro(1)).queryByRole("button")).not.toBeInTheDocument();
    for (const numero of [2, 3]) {
      const linha = within(linhaDoMembro(numero));
      expect(linha.getByRole("button", { name: "Remover" })).toBeEnabled();
      expect(linha.getByRole("button", { name: "Banir" })).toBeEnabled();
    }
    expect(noMembro2("Remover")).toHaveAccessibleDescription(
      "Membro 2 entrou em 02/12/2026 às 14:05",
    );
    expect(secaoDosBanidos()).toHaveTextContent("Banido em 03/12/2026 às 09:00");
  });

  it("um membro comum vê as datas, sem botões nem banidos, e não pede a lista", async () => {
    const tela = await abrir({ eu: MEMBRO_2 });

    expect(linhaDoMembro(3)).toHaveTextContent("entrou em 04/12/2026 às 08:30");
    semBotao("Remover");
    semBotao("Banir");
    expect(screen.queryByRole("region", { name: "Banidos" })).not.toBeInTheDocument();
    expect(tela.vezes(`GET ${URL_BANIDOS}`)).toBe(0);
  });
});

describe("os dois passos", () => {
  it.each([
    ["Remover", FRASE_REMOVER, "Confirmar remoção"],
    ["Banir", FRASE_BANIR, "Confirmar banimento"],
  ])("%s só abre a confirmação, e Cancelar volta", async (nome, frase, confirmar) => {
    const tela = await abrir();
    const antes = tela.pedidos().length;

    await clicarEm(noMembro2(nome));

    expect(linhaDoMembro(2)).toHaveTextContent(frase);
    expect(screen.getByRole("button", { name: confirmar })).toBeEnabled();
    expect(tela.pedidos()).toHaveLength(antes);

    await clicar("Cancelar");

    expect(screen.queryByText(frase)).not.toBeInTheDocument();
    expect(noMembro2(nome)).toBeEnabled();
    expect(tela.pedidos()).toHaveLength(antes);
  });

  it.each([
    ["Remover", "Confirmar remoção", REMOVER_2],
    ["Banir", "Confirmar banimento", BANIR_2],
  ])("%s: o segundo clique de um clique duplo não confirma", async (nome, confirmar, pedido) => {
    const tela = await abrir({ escritas: { [pedido]: preso } });
    await clicarEm(noMembro2(nome));

    await clicar(confirmar, 2);

    expect(screen.getByRole("button", { name: confirmar })).toBeInTheDocument();
    expect(tela.vezes(pedido)).toBe(0);
  });

  it("Desbanir: abre a frase, ignora o clique duplo e então manda um DELETE", async () => {
    const tela = await abrir({ escritas: { [DESBANIR]: semCorpo } });

    await clicar("Desbanir");
    expect(secaoDosBanidos()).toHaveTextContent(FRASE_DESBANIR);
    await clicar("Confirmar desbanimento", 2);
    expect(tela.vezes(DESBANIR)).toBe(0);

    await clicar("Confirmar desbanimento");

    expect(tela.vezes(DESBANIR)).toBe(1);
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    expect(tela.vezes(`GET ${URL_BANIDOS}`)).toBe(2);
  });
});

describe("o que é enviado e o que volta", () => {
  it.each([
    ["remover", remover2, REMOVER_2],
    ["banir", banir2, BANIR_2],
  ])("%s manda um pedido só e recarrega a página", async (_nome, agir, pedido) => {
    const tela = await abrir({ escritas: { [pedido]: semCorpo } });

    await agir();

    expect(tela.vezes(pedido)).toBe(1);
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["remover", remover2, REMOVER_2],
    ["banir", banir2, BANIR_2],
    ["desbanir", desbanir, DESBANIR],
  ])("%s com 404 recarrega sem aviso", async (_nome, agir, pedido) => {
    const tela = await abrir({ escritas: { [pedido]: responde(404, { code: "not_found" }) } });

    await agir();

    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    [429, "throttled", LIMITE],
    [403, "not_authenticated", SESSAO],
    [500, "internal_error", FALHA],
  ])("%i %s avisa e não recarrega", async (status, code, texto) => {
    const tela = await abrir({ escritas: { [REMOVER_2]: responde(status, { code }) } });

    await remover2();

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(1);
    expect(noMembro2("Remover")).toBeEnabled();
  });

  it("a falha de desbanir aparece na seção dos banidos", async () => {
    await abrir({ escritas: { [DESBANIR]: responde(500, { code: "internal_error" }) } });

    await desbanir();

    expect(within(secaoDosBanidos()).getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("sair da página com o envio em voo aborta, e voltar avisa", async () => {
    const tela = await abrir({ escritas: { [REMOVER_2]: preso } });
    await remover2();
    const enviado = tela.sinal(REMOVER_2);
    expect(enviado?.aborted).toBe(false);

    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(enviado?.aborted).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(noMembro2("Remover")).toBeEnabled();
  });
});

describe("uma escrita por vez", () => {
  it.each([
    "Abrir lobby",
    "Gerar convite",
    "Revogar",
    "Registrar resultado",
    "Cancelar partida",
    "Corrigir resultado",
    "Desbanir",
  ])("remoção em voo apaga %s", async (nome) => {
    await abrir({ escritas: { [REMOVER_2]: preso } });
    expect(screen.getByRole("button", { name: nome })).toBeEnabled();

    await remover2();

    expect(screen.getByRole("button", { name: nome })).toBeDisabled();
  });

  it("remoção em voo apaga os botões dos membros", async () => {
    await abrir({ escritas: { [REMOVER_2]: preso } });

    await remover2();

    const todos = [...botoes("Remover"), ...botoes("Banir")];
    expect(todos).toHaveLength(4);
    for (const botao of todos) expect(botao).toBeDisabled();
  });

  it("remoção em voo apaga a confirmação de revogação já aberta", async () => {
    await abrir({ escritas: { [REMOVER_2]: preso } });
    await clicar("Revogar");

    await clicarEm(noMembro2("Remover"));
    await clicar("Confirmar remoção");

    expect(screen.getByRole("button", { name: "Confirmar revogação" })).toBeDisabled();
  });

  it("remoção em voo apaga o Tentar de novo das partidas", async () => {
    await abrir({
      partidas: responde(500, { code: "internal_error" }),
      escritas: { [REMOVER_2]: preso },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA_DAS_PARTIDAS);

    await remover2();

    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeDisabled();
  });

  it.each<[string, string, string[]]>([
    ["abrir lobby", ABRIR_LOBBY, ["Abrir lobby"]],
    ["revogar convite", REVOGAR, ["Revogar", "Confirmar revogação"]],
    ["registrar resultado", REGISTRAR_PARTIDA, ["Registrar resultado"]],
    ["cancelar partida", CANCELAR_PARTIDA, ["Cancelar partida", "Confirmar cancelamento"]],
  ])("%s em voo apaga a moderação", async (_nome, pedido, passos) => {
    const tela = await abrir({ escritas: { [pedido]: preso } });

    for (const passo of passos) {
      await clicar(passo);
      if (passo === "Registrar resultado") {
        fireEvent.change(screen.getByLabelText("Time 1"), { target: { value: "13" } });
        fireEvent.change(screen.getByLabelText("Time 2"), { target: { value: "7" } });
        fireEvent.change(screen.getByLabelText("Mapa"), { target: { value: "de_dust2" } });
        await clicar("Continuar");
        await clicar("Confirmar resultado");
      }
    }

    expect(tela.vezes(pedido)).toBe(1);
    for (const botao of [...botoes("Remover"), ...botoes("Banir"), ...botoes("Desbanir")]) {
      expect(botao).toBeDisabled();
    }
  });

  it("uma confirmação já aberta se apaga com outra escrita em voo", async () => {
    await abrir({ escritas: { [ABRIR_LOBBY]: preso } });
    await clicarEm(noMembro2("Remover"));

    await clicar("Abrir lobby");

    expect(screen.getByRole("button", { name: "Confirmar remoção" })).toBeDisabled();
  });
});

describe("lista de banidos", () => {
  it("vazia diz que ninguém foi banido", async () => {
    await abrir({ banidos: [responde(200, [])] });

    expect(within(secaoDosBanidos()).getByText(NINGUEM)).toBeInTheDocument();
  });

  it("na falha, Tentar de novo pede só essa lista", async () => {
    const tela = await abrir({
      banidos: [responde(500, { code: "internal_error" }), responde(200, UM_BANIDO)],
    });
    expect(within(secaoDosBanidos()).getByRole("alert")).toHaveTextContent(FALHA_DOS_BANIDOS);

    await clicarEm(within(secaoDosBanidos()).getByRole("button", { name: "Tentar de novo" }));

    expect(secaoDosBanidos()).toHaveTextContent("Banido em 03/12/2026 às 09:00");
    expect(tela.vezes(`GET ${URL_BANIDOS}`)).toBe(2);
    expect(tela.vezes(`GET ${URL_DETALHE}`)).toBe(1);
  });

  it.each([
    ["que não é lista", {}],
    ["com member_id inválido", [{ member_id: "1", banned_at: "2026-12-03T12:00:00Z" }]],
    ["sem data", [{ member_id: BANIDO }]],
    ["com data inválida", [{ member_id: BANIDO, banned_at: "ontem" }]],
    ["com um item bom e um ruim", [...UM_BANIDO, null]],
  ])("resposta %s é falha, sem lista parcial", async (_nome, corpo) => {
    await abrir({ banidos: [responde(200, corpo)] });

    expect(within(secaoDosBanidos()).getByRole("alert")).toHaveTextContent(FALHA_DOS_BANIDOS);
    expect(within(secaoDosBanidos()).queryByRole("listitem")).not.toBeInTheDocument();
  });
});

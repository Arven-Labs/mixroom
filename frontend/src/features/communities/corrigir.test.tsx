import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  URL_BANIDOS,
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
  semBanidos,
} from "../../test/comunidades";
import { espiarFoco } from "../../test/foco";
import { MEMBRO_1, MEMBRO_2, MEMBRO_3, UUID_COMUNIDADE, respostaJson } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const ID_ABERTA = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_NOVA = "cccccccc-3333-4333-8333-333333333333";
const ID_VELHA = "dddddddd-4444-4444-8444-444444444444";
const ID_CONVITE = "bbbbbbbb-2222-4222-8222-222222222222";
const resultadoDe = (id: string) => `/api/matches/${id}/result/`;
const URL_CONVITES = `/api/communities/${UUID_COMUNIDADE}/invites/`;
const URL_CONVITE = `/api/communities/${UUID_COMUNIDADE}/invites/${ID_CONVITE}/`;

const CORRIGIR = "Corrigir resultado";
const APAGAR = "Apagar partida";
const LIMPAR = "Limpar histórico";
const CONTINUAR = "Continuar";
const VOLTAR = "Voltar";
const CONFIRMAR = "Confirmar correção";
const ATUALIZAR = "Atualizar";
const FRASE = "Trocar 13 x 9 em de_inferno por 13 x 7 em de_dust2?";
const FALHA = "Não foi possível confirmar. Atualize e confira a partida.";
const MAPA_RECUSADO = "Esse mapa não foi aceito. Digite o nome em vez de colar.";
const SESSAO = "Sessão não ativa. Entre novamente.";

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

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
      { member_id: MEMBRO_2, team: 2 },
    ],
    ...extras,
  };
}

const ABERTA = partida(ID_ABERTA, { ended_at: null, map: "", score1: null, score2: null });

/** Quem olha é o `MEMBRO_1`, membro comum, salvo em `donaOlha`. */
const donaOlha = {
  members: [
    { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-01T00:00:00Z" },
    { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
  ],
};

interface Opcoes {
  partidas?: Record<string, unknown>[];
  comunidade?: Record<string, unknown>;
  resultado?: Pedido;
  abrirLobby?: Pedido;
  revogar?: Pedido;
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function abrir(opcoes: Opcoes = {}) {
  vi.useFakeTimers();
  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    if (url === URL_DETALHE) {
      return Promise.resolve(respostaJson(200, detalhe(opcoes.comunidade ?? donaOlha)));
    }
    if (url === "/api/csrf/") return Promise.resolve(respostaJson(200, { token: "t".repeat(64) }));
    if (url === URL_BANIDOS) return Promise.resolve(semBanidos());
    if (url === URL_PARTIDAS) {
      const matches = opcoes.partidas ?? [partida(ID_NOVA)];
      return Promise.resolve(respostaJson(200, { matches, next_cursor: null }));
    }
    if (url === URL_LOBBIES) {
      if (init?.method !== "POST") return Promise.resolve(respostaJson(200, []));
      if (opcoes.abrirLobby !== undefined) return opcoes.abrirLobby(init);
    }
    if (url === URL_CONVITES) {
      const convite = {
        id: ID_CONVITE,
        expires_at: "2027-01-10T12:00:00Z",
        max_uses: 10,
        uses: 0,
      };
      return Promise.resolve(respostaJson(200, [convite]));
    }
    if (url.startsWith("/api/matches/") && opcoes.resultado !== undefined) {
      return opcoes.resultado(init);
    }
    if (url === URL_CONVITE && opcoes.revogar !== undefined) return opcoes.revogar(init);
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  const chamadas = (url: string) => fetchFalso.mock.calls.filter(([alvo]) => String(alvo) === url);
  return { chamadas, unmount: tela.unmount };
}

const historico = () => screen.getByRole("region", { name: "Partidas" });
const botao = (nome: string) => screen.getByRole("button", { name: nome });
const botoes = (nome: string) => screen.getAllByRole("button", { name: nome });
const semBotao = (nome: string) =>
  expect(screen.queryByRole("button", { name: nome })).not.toBeInTheDocument();
const campo = (nome: string) => screen.getByLabelText(nome);

async function apertar(elemento: HTMLElement, detail = 1) {
  await act(async () => {
    fireEvent.click(elemento, { detail });
    await vi.advanceTimersByTimeAsync(0);
  });
}

const clicar = (nome: string, detail = 1) => apertar(botao(nome), detail);

function digitar(time1: string, time2: string, mapa: string) {
  fireEvent.change(campo("Time 1"), { target: { value: time1 } });
  fireEvent.change(campo("Time 2"), { target: { value: time2 } });
  fireEvent.change(campo("Mapa"), { target: { value: mapa } });
}

async function ateConfirmar() {
  await clicar(CORRIGIR);
  digitar("13", "7", "de_dust2");
  await clicar(CONTINUAR);
}

async function salvar() {
  await ateConfirmar();
  await clicar(CONFIRMAR);
}

describe("quem vê o botão", () => {
  it("a responsável vê, mesmo sem ter iniciado", async () => {
    vi.stubEnv("TZ", "America/Sao_Paulo");
    await abrir({ partidas: [partida(ID_NOVA, { started_by: MEMBRO_3 })] });

    const corrigir = within(historico()).getByRole("button", { name: CORRIGIR });
    expect(corrigir).toHaveAccessibleDescription("03/01/2027 às 14:05");
  });

  it("cada botão é descrito pela data da própria partida, também na confirmação", async () => {
    vi.stubEnv("TZ", "America/Sao_Paulo");
    await abrir({
      partidas: [partida(ID_NOVA), partida(ID_VELHA, { started_at: "2027-01-02T02:30:00Z" })],
    });

    const [nova, velha] = botoes(CORRIGIR);
    expect(nova).toHaveAccessibleDescription("03/01/2027 às 14:05");
    expect(velha).toHaveAccessibleDescription("01/01/2027 às 23:30");

    await apertar(velha as HTMLElement);
    digitar("13", "7", "de_dust2");
    await clicar(CONTINUAR);

    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(`${FRASE} 01/01/2027 às 23:30`);
  });

  it.each([
    ["quem iniciou", MEMBRO_1],
    ["outro membro", MEMBRO_3],
  ])("%s, sem ser a responsável, não vê", async (_caso, iniciador) => {
    await abrir({ comunidade: {}, partidas: [partida(ID_NOVA, { started_by: iniciador })] });

    expect(within(historico()).getByText("13 x 9 · de_inferno")).toBeInTheDocument();
    semBotao(CORRIGIR);
  });
});

describe("formulário", () => {
  it("o primeiro toque só abre, preenchido, e Voltar fecha", async () => {
    const tela = await abrir();

    await clicar(CORRIGIR);

    expect(campo("Time 1")).toHaveValue("13");
    expect(campo("Time 2")).toHaveValue("9");
    expect(campo("Mapa")).toHaveValue("de_inferno");
    semBotao(CORRIGIR);

    await clicar(VOLTAR);

    expect(screen.queryByLabelText("Time 1")).not.toBeInTheDocument();
    expect(botao(CORRIGIR)).toBeEnabled();
    expect(tela.chamadas(resultadoDe(ID_NOVA))).toHaveLength(0);
  });

  it("abre com o foco no Time 1, e Voltar devolve o foco ao botão da linha certa", async () => {
    await abrir({ partidas: [partida(ID_NOVA), partida(ID_VELHA)] });

    await apertar(botoes(CORRIGIR)[1] as HTMLElement);

    expect(campo("Time 1")).toHaveFocus();

    await clicar(VOLTAR);

    expect(botoes(CORRIGIR)[1]).toHaveFocus();
  });

  it("a frase da confirmação recebe o foco, descreve Confirmar e Voltar com a data, e Voltar devolve ao Continuar", async () => {
    vi.stubEnv("TZ", "America/Sao_Paulo");
    await abrir({ partidas: [partida(ID_NOVA)] });
    await clicar(CORRIGIR);
    digitar("13", "7", "de_dust2");

    await clicar(CONTINUAR);

    const descricao = `${FRASE} 03/01/2027 às 14:05`;
    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(descricao);
    expect(botao(VOLTAR)).toHaveAccessibleDescription(descricao);

    await clicar(VOLTAR);

    expect(botao(CONTINUAR)).toHaveFocus();
    expect(campo("Time 2")).toHaveValue("7");
  });

  it("desistir pelo Voltar esquece o digitado: reabre com o resultado atual", async () => {
    await abrir();
    await clicar(CORRIGIR);
    digitar("7", "2", "de_nuke");

    await clicar(VOLTAR);
    await clicar(CORRIGIR);

    expect(campo("Time 1")).toHaveValue("13");
    expect(campo("Time 2")).toHaveValue("9");
    expect(campo("Mapa")).toHaveValue("de_inferno");
  });

  it.each([
    ["nada mudou", "13", "9", "de_inferno"],
    ["só espaços no mapa", "13", "9", "  de_inferno "],
    ["placar 100", "100", "9", "de_inferno"],
    ["placar vazio", "13", "", "de_inferno"],
    ["mapa em branco", "13", "7", "   "],
  ])("%s: não avança", async (_caso, time1, time2, mapa) => {
    await abrir();
    await clicar(CORRIGIR);

    digitar(time1, time2, mapa);

    expect(botao(CONTINUAR)).toBeDisabled();
  });

  it.each([
    ["o time 1", "16", "9", "de_inferno"],
    ["o time 2", "13", "7", "de_inferno"],
    ["o mapa", "13", "9", "de_nuke"],
  ])("mudar só %s já avança", async (_caso, time1, time2, mapa) => {
    await abrir();
    await clicar(CORRIGIR);

    digitar(time1, time2, mapa);

    expect(botao(CONTINUAR)).toBeEnabled();
  });

  it("Continuar mostra o antes e o depois sem enviar, e Voltar mantém o digitado", async () => {
    const tela = await abrir();

    await ateConfirmar();

    expect(screen.getByText(FRASE)).toBeInTheDocument();
    expect(botao(CONFIRMAR)).toBeEnabled();
    expect(tela.chamadas(resultadoDe(ID_NOVA))).toHaveLength(0);

    await clicar(VOLTAR);

    expect(campo("Time 2")).toHaveValue("7");
    expect(campo("Mapa")).toHaveValue("de_dust2");
  });
});

describe("salvar", () => {
  it("manda um PUT daquela partida, com o token, e recarrega no 200", async () => {
    const tela = await abrir({
      partidas: [partida(ID_NOVA), partida(ID_VELHA)],
      resultado: responde(200, {}),
    });
    await apertar(botoes(CORRIGIR)[1] as HTMLElement);
    digitar("13", "7", "de_dust2");
    await clicar(CONTINUAR);
    const focosEm = espiarFoco();

    await clicar(CONFIRMAR);

    const pedidos = tela.chamadas(resultadoDe(ID_VELHA));
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]?.[1]?.method).toBe("PUT");
    expect(new Headers(pedidos[0]?.[1]?.headers).get("X-CSRFToken")).toBe("t".repeat(64));
    expect(JSON.parse(String(pedidos[0]?.[1]?.body))).toEqual({
      score1: 13,
      score2: 7,
      map: "de_dust2",
    });
    expect(tela.chamadas(resultadoDe(ID_NOVA))).toHaveLength(0);
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(2);
    const historico = screen.getByRole("heading", { name: "Partidas" });
    expect(historico).toHaveFocus();
    expect(focosEm(historico)).toEqual([[{ preventScroll: true }]]);
  });

  it("o segundo clique de um clique duplo não confirma", async () => {
    const tela = await abrir({ resultado: preso });
    await ateConfirmar();

    await clicar(CONFIRMAR, 2);

    expect(tela.chamadas(resultadoDe(ID_NOVA))).toHaveLength(0);
  });

  it("Confirmar correção devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrir({ resultado: preso });
    await ateConfirmar();

    await clicar(CONFIRMAR);

    expect(botao(CORRIGIR)).toBeDisabled();
    expect(botao(CORRIGIR).parentElement).toHaveFocus();
  });

  it("a falha depois de Confirmar correção deixa o foco no bloco de ações", async () => {
    await abrir({ resultado: responde(500, { code: "internal_error" }) });
    await ateConfirmar();

    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(CORRIGIR)).toBeEnabled();
    expect(botao(CORRIGIR).parentElement).toHaveFocus();
  });

  it.each<[string, Pedido]>([
    ["409", responde(409, { code: "match_finished" })],
    ["404", responde(404, { code: "not_found" })],
    ["403 sem permissão", responde(403, { code: "permission_denied" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["201 no lugar do 200", responde(201, {})],
    ["rede", semRede],
  ])("%s: o aviso com Atualizar, que recarrega", async (_caso, pedido) => {
    const tela = await abrir({ resultado: pedido });

    await salvar();

    expect(within(historico()).getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(1);

    await clicar(ATUALIZAR);

    expect(tela.chamadas(URL_DETALHE)).toHaveLength(2);
  });

  it("mapa recusado: avisa, mantém o formulário e some ao mudar o nome", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });

    await salvar();

    expect(screen.getByRole("alert")).toHaveTextContent(MAPA_RECUSADO);
    expect(campo("Mapa")).toHaveValue("de_dust2");

    fireEvent.change(campo("Mapa"), { target: { value: "de_nuke" } });

    expect(screen.queryByText(MAPA_RECUSADO)).not.toBeInTheDocument();
  });

  it("o aviso de mapa descreve o campo Mapa só enquanto há recusa", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });

    await salvar();

    expect(campo("Mapa")).toHaveAccessibleDescription(MAPA_RECUSADO);
    expect(campo("Mapa")).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(campo("Mapa"), { target: { value: "de_nuke" } });

    expect(campo("Mapa")).not.toHaveAttribute("aria-describedby");
    expect(campo("Mapa")).not.toHaveAttribute("aria-invalid");
  });

  it("a recusa do mapa leva o foco ao campo Mapa, e reabrir o formulário foca Time 1", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });

    await salvar();

    expect(campo("Mapa")).toHaveFocus();

    await clicar(VOLTAR);
    await clicar(CORRIGIR);

    expect(campo("Time 1")).toHaveFocus();
  });

  it("sem sessão, o aviso de sessão no lugar do botão", async () => {
    await abrir({ resultado: responde(403, { code: "not_authenticated" }) });

    await salvar();

    expect(within(historico()).getByRole("alert")).toHaveTextContent(SESSAO);
    expect(within(historico()).getByRole("alert")).toHaveFocus();
    semBotao(CORRIGIR);
    semBotao(ATUALIZAR);
    expect(botao("Gerar convite")).toBeEnabled();
  });

  it("sair da página aborta o pedido", async () => {
    const tela = await abrir({ resultado: preso });
    await salvar();
    const sinal = tela.chamadas(resultadoDe(ID_NOVA))[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });
});

describe("uma escrita por vez", () => {
  const tudo = () => [
    ...botoes(CORRIGIR),
    ...botoes(APAGAR),
    botao(LIMPAR),
    botao("Registrar resultado"),
    botao("Cancelar partida"),
    botao("Abrir lobby"),
    botao("Gerar convite"),
    botao("Revogar"),
  ];

  it("com a correção em voo, tudo que escreve fica apagado até a resposta", async () => {
    await abrir({ partidas: [ABERTA, partida(ID_NOVA), partida(ID_VELHA)], resultado: preso });
    for (const elemento of tudo()) expect(elemento).toBeEnabled();
    await apertar(botoes(CORRIGIR)[0] as HTMLElement);
    digitar("13", "7", "de_dust2");
    await clicar(CONTINUAR);

    await clicar(CONFIRMAR);

    expect(botoes(CORRIGIR)).toHaveLength(2);
    for (const elemento of tudo()) expect(elemento).toBeDisabled();

    await avancar(10_000);

    for (const elemento of tudo()) expect(elemento).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("com o registro em voo, o botão de corrigir fica apagado", async () => {
    await abrir({ partidas: [ABERTA, partida(ID_NOVA)], resultado: preso });
    await clicar("Registrar resultado");
    digitar("13", "7", "de_dust2");
    await clicar(CONTINUAR);
    expect(botao(CORRIGIR)).toBeEnabled();

    await clicar("Confirmar resultado");

    expect(botao(CORRIGIR)).toBeDisabled();
  });

  it("com outra correção em voo, o Atualizar de uma falha fica apagado", async () => {
    let envios = 0;
    await abrir({
      partidas: [partida(ID_NOVA), partida(ID_VELHA)],
      resultado: (init) => (envios++ === 0 ? semRede(init) : preso(init)),
    });
    await apertar(botoes(CORRIGIR)[0] as HTMLElement);
    digitar("13", "7", "de_dust2");
    await clicar(CONTINUAR);
    await clicar(CONFIRMAR);
    expect(botao(ATUALIZAR)).toBeEnabled();

    await apertar(botoes(CORRIGIR)[1] as HTMLElement);
    digitar("13", "7", "de_dust2");
    await clicar(CONTINUAR);
    await clicar(CONFIRMAR);

    expect(botao(ATUALIZAR)).toBeDisabled();
  });

  it("a confirmação da correção aberta não envia se o cancelamento começar", async () => {
    await abrir({ partidas: [ABERTA, partida(ID_NOVA)], resultado: preso });
    await clicar("Cancelar partida");
    await ateConfirmar();
    expect(botao(CONFIRMAR)).toBeEnabled();

    await clicar("Confirmar cancelamento");

    expect(botao(CONFIRMAR)).toBeDisabled();
  });

  it("com o lobby abrindo, o botão de corrigir fica apagado", async () => {
    await abrir({ abrirLobby: preso });
    expect(botao(CORRIGIR)).toBeEnabled();

    await clicar("Abrir lobby");

    expect(botao(CORRIGIR)).toBeDisabled();
  });

  it("com uma revogação em voo, o botão de corrigir fica apagado", async () => {
    await abrir({ revogar: preso });
    await clicar("Revogar");

    await clicar("Confirmar revogação");

    expect(botao(CORRIGIR)).toBeDisabled();
  });

  it("o formulário aberto não avança se o lobby começar a abrir", async () => {
    await abrir({ abrirLobby: preso });
    await clicar(CORRIGIR);
    digitar("13", "7", "de_dust2");
    expect(botao(CONTINUAR)).toBeEnabled();

    await clicar("Abrir lobby");

    expect(botao(CONTINUAR)).toBeDisabled();
  });

  it("a confirmação aberta não envia se o lobby começar a abrir", async () => {
    await abrir({ abrirLobby: preso });
    await ateConfirmar();
    expect(botao(CONFIRMAR)).toBeEnabled();

    await clicar("Abrir lobby");

    expect(botao(CONFIRMAR)).toBeDisabled();
    expect(botao(VOLTAR)).toBeEnabled();
  });

  it("Voltar do formulário com o gatilho bloqueado fica no bloco de ações", async () => {
    await abrir({ abrirLobby: preso });
    await clicar(CORRIGIR);
    await clicar("Abrir lobby");

    await clicar(VOLTAR);

    expect(botao(CORRIGIR)).toBeDisabled();
    expect(botao(CORRIGIR).parentElement).toHaveFocus();
  });

  it("Voltar da confirmação com o Continuar bloqueado fica no bloco de ações", async () => {
    await abrir({ abrirLobby: preso });
    await ateConfirmar();

    await clicar("Abrir lobby");
    expect(botao(CONFIRMAR)).toBeDisabled();

    await clicar(VOLTAR);

    expect(botao(CONTINUAR)).toBeDisabled();
    expect(botao(CONTINUAR).parentElement).toHaveFocus();
  });
});

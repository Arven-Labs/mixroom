import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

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

const ID_PARTIDA = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_CONVITE = "bbbbbbbb-2222-4222-8222-222222222222";
const URL_RESULTADO = `/api/matches/${ID_PARTIDA}/result/`;
const URL_CANCELAR = `/api/matches/${ID_PARTIDA}/cancel/`;
const URL_CONVITES = `/api/communities/${UUID_COMUNIDADE}/invites/`;
const URL_CONVITE = `/api/communities/${UUID_COMUNIDADE}/invites/${ID_CONVITE}/`;
const URL_SAIDA = `/api/communities/${UUID_COMUNIDADE}/leave/`;

const REGISTRAR = "Registrar resultado";
const CANCELAR = "Cancelar partida";
const CONTINUAR = "Continuar";
const VOLTAR = "Voltar";
const CONFIRMAR = "Confirmar resultado";
const CONFIRMAR_CANCELAMENTO = "Confirmar cancelamento";
const ATUALIZAR = "Atualizar";
const FRASE = "13 x 7 em de_dust2. Depois de salvar, só a responsável pode corrigir.";
const FRASE_CANCELAR = "A partida é apagada e não entra no histórico.";
const FALHA = "Não foi possível confirmar. Atualize e confira a partida.";
const MAPA_RECUSADO = "Esse mapa não foi aceito. Digite o nome em vez de colar.";
const SESSAO = "Sessão não ativa. Entre novamente.";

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

function aberta(extras: Record<string, unknown> = {}) {
  return {
    id: ID_PARTIDA,
    community_id: UUID_COMUNIDADE,
    started_by: MEMBRO_1,
    started_by_active: true,
    started_at: "2027-01-03T17:05:00Z",
    ended_at: null,
    map: "",
    score1: null,
    score2: null,
    source: "manual",
    players: [
      { member_id: MEMBRO_1, team: 1 },
      { member_id: MEMBRO_2, team: 2 },
    ],
    ...extras,
  };
}

/** Quem olha é o `MEMBRO_1`, membro comum, salvo em `donaOlha`. */
const donaOlha = {
  members: [
    { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-01T00:00:00Z" },
    { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
  ],
};

interface Opcoes {
  partida?: Record<string, unknown>;
  comunidade?: Record<string, unknown>;
  resultado?: Pedido;
  cancelar?: Pedido;
  abrirLobby?: Pedido;
  sair?: Pedido;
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
      return Promise.resolve(respostaJson(200, detalhe(opcoes.comunidade)));
    }
    if (url === "/api/csrf/") return Promise.resolve(respostaJson(200, { token: "t".repeat(64) }));
    if (url === URL_BANIDOS) return Promise.resolve(semBanidos());
    if (url === URL_PARTIDAS) {
      const matches = [aberta(opcoes.partida)];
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
    if (url === URL_RESULTADO && opcoes.resultado !== undefined) return opcoes.resultado(init);
    if (url === URL_CANCELAR && opcoes.cancelar !== undefined) return opcoes.cancelar(init);
    if (url === URL_SAIDA && opcoes.sair !== undefined) return opcoes.sair(init);
    if (url === URL_CONVITE && opcoes.revogar !== undefined) return opcoes.revogar(init);
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  const chamadas = (url: string) => fetchFalso.mock.calls.filter(([alvo]) => String(alvo) === url);
  return { chamadas, unmount: tela.unmount };
}

const secao = () => screen.getByRole("region", { name: "Em andamento" });
const botao = (nome: string) => screen.getByRole("button", { name: nome });
const semBotao = (nome: string) =>
  expect(screen.queryByRole("button", { name: nome })).not.toBeInTheDocument();
const campo = (nome: string) => screen.getByLabelText(nome);

async function clicar(nome: string, detail = 1) {
  await act(async () => {
    fireEvent.click(botao(nome), { detail });
    await vi.advanceTimersByTimeAsync(0);
  });
}

function digitar(time1: string, time2: string, mapa: string) {
  fireEvent.change(campo("Time 1"), { target: { value: time1 } });
  fireEvent.change(campo("Time 2"), { target: { value: time2 } });
  fireEvent.change(campo("Mapa"), { target: { value: mapa } });
}

async function ateConfirmar(time1 = "13", time2 = "7", mapa = "de_dust2") {
  await clicar(REGISTRAR);
  digitar(time1, time2, mapa);
  await clicar(CONTINUAR);
}

async function salvar() {
  await ateConfirmar();
  await clicar(CONFIRMAR);
}

async function cancelar() {
  await clicar(CANCELAR);
  await clicar(CONFIRMAR_CANCELAMENTO);
}

describe("quem vê os botões", () => {
  it("quem iniciou vê, dentro da seção", async () => {
    await abrir();

    expect(within(secao()).getByRole("button", { name: REGISTRAR })).toBeEnabled();
    expect(within(secao()).getByRole("button", { name: CANCELAR })).toBeEnabled();
  });

  it("a responsável vê, mesmo sem ter iniciado", async () => {
    await abrir({ comunidade: donaOlha, partida: { started_by: MEMBRO_3 } });

    expect(botao(REGISTRAR)).toBeInTheDocument();
    expect(botao(CANCELAR)).toBeInTheDocument();
  });

  it("outro membro não vê", async () => {
    await abrir({ partida: { started_by: MEMBRO_3 } });

    expect(secao()).toBeInTheDocument();
    semBotao(REGISTRAR);
    semBotao(CANCELAR);
  });

  it("quem iniciou, saiu e voltou não vê", async () => {
    await abrir({ partida: { started_by_active: false } });

    expect(secao()).toBeInTheDocument();
    semBotao(REGISTRAR);
    semBotao(CANCELAR);
  });

  it.each([undefined, null, "x"])("started_by %s: a carga das partidas falha", async (valor) => {
    await abrir({ partida: { started_by: valor } });

    expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível carregar as partidas.");
    semBotao(REGISTRAR);
  });
});

describe("registrar resultado", () => {
  it("o primeiro toque só abre o formulário, e Voltar fecha", async () => {
    const tela = await abrir();

    await clicar(REGISTRAR);

    expect(campo("Time 1")).toBeInTheDocument();
    expect(campo("Mapa")).toHaveAttribute("maxlength", "32");
    semBotao(CANCELAR);

    await clicar(VOLTAR);

    expect(botao(CANCELAR)).toBeInTheDocument();
    expect(screen.queryByLabelText("Time 1")).not.toBeInTheDocument();
    expect(tela.chamadas(URL_RESULTADO)).toHaveLength(0);
  });

  it("abre o formulário com o foco no Time 1, e Voltar devolve o foco ao botão", async () => {
    await abrir();

    await clicar(REGISTRAR);

    expect(campo("Time 1")).toHaveFocus();

    await clicar(VOLTAR);

    expect(botao(REGISTRAR)).toHaveFocus();
  });

  it("a frase do resultado recebe o foco, descreve Confirmar e Voltar, e Voltar devolve ao Continuar", async () => {
    await abrir();
    await clicar(REGISTRAR);
    digitar("13", "7", "de_dust2");

    await clicar(CONTINUAR);

    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(FRASE);
    expect(botao(VOLTAR)).toHaveAccessibleDescription(FRASE);

    await clicar(VOLTAR);

    expect(botao(CONTINUAR)).toHaveFocus();
    expect(campo("Time 1")).toHaveValue("13");
  });

  it("Confirmar resultado devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrir({ resultado: preso });
    await ateConfirmar();

    await clicar(CONFIRMAR);

    expect(botao(REGISTRAR)).toBeDisabled();
    expect(botao(REGISTRAR).parentElement).toHaveFocus();
  });

  it("a falha depois de Confirmar resultado deixa o foco no bloco de ações", async () => {
    await abrir({ resultado: responde(500, { code: "internal_error" }) });
    await ateConfirmar();

    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(REGISTRAR)).toBeEnabled();
    expect(botao(REGISTRAR).parentElement).toHaveFocus();
  });

  it("o mapa sugere os nomes comuns e aceita outro", async () => {
    await abrir();
    await clicar(REGISTRAR);
    digitar("13", "7", "aim_redline");
    expect(botao(CONTINUAR)).toBeEnabled();

    const lista = document.getElementById(campo("Mapa").getAttribute("list") ?? "");
    const sugestoes = Array.from(lista?.querySelectorAll("option") ?? [], (um) => um.value);
    expect(sugestoes).toContain("de_dust2");
    expect(sugestoes).toContain("de_mirage");
  });

  it.each([
    ["", "7", "de_dust2"],
    ["13", "", "de_dust2"],
    ["100", "7", "de_dust2"],
    ["13", "-1", "de_dust2"],
    ["1.5", "7", "de_dust2"],
    ["13", "7", ""],
    ["13", "7", "   "],
  ])("placar '%s' x '%s' no mapa '%s' não avança", async (time1, time2, mapa) => {
    await abrir();
    await clicar(REGISTRAR);
    digitar("0", "99", "x");
    expect(botao(CONTINUAR)).toBeEnabled();

    digitar(time1, time2, mapa);

    expect(botao(CONTINUAR)).toBeDisabled();
    fireEvent.submit(campo("Mapa"));
    semBotao(CONFIRMAR);
    expect(campo("Mapa")).toBeInTheDocument();
  });

  it("Continuar mostra a frase sem enviar, e Voltar mantém o digitado", async () => {
    const tela = await abrir();

    await ateConfirmar("13", "7", "  de_dust2 ");

    expect(screen.getByText(FRASE)).toBeInTheDocument();
    expect(botao(CONFIRMAR)).toBeInTheDocument();
    expect(tela.chamadas(URL_RESULTADO)).toHaveLength(0);

    await clicar(VOLTAR);

    expect(campo("Time 1")).toHaveValue("13");
    expect(campo("Time 2")).toHaveValue("7");
    expect(campo("Mapa")).toHaveValue("  de_dust2 ");
  });

  it("confirmar manda um PUT com o token e recarrega a página no 200", async () => {
    const tela = await abrir({ resultado: responde(200, {}) });
    const focosEm = espiarFoco();

    await salvar();

    const [envio] = tela.chamadas(URL_RESULTADO);
    expect(tela.chamadas(URL_RESULTADO)).toHaveLength(1);
    expect(envio?.[1]?.method).toBe("PUT");
    expect(envio?.[1]?.headers).toMatchObject({ "X-CSRFToken": "t".repeat(64) });
    expect(JSON.parse(String(envio?.[1]?.body))).toEqual({
      score1: 13,
      score2: 7,
      map: "de_dust2",
    });
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(2);
    expect(tela.chamadas(URL_PARTIDAS)).toHaveLength(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const partidas = screen.getByRole("heading", { name: "Partidas" });
    expect(partidas).toHaveFocus();
    // A página não se move depois de salvar (ADR 0008).
    expect(focosEm(partidas)).toEqual([[{ preventScroll: true }]]);
  });

  it("o segundo clique de um clique duplo não confirma", async () => {
    const tela = await abrir({ resultado: preso });
    await ateConfirmar();

    await clicar(CONFIRMAR, 2);

    expect(botao(CONFIRMAR)).toBeInTheDocument();
    expect(tela.chamadas(URL_RESULTADO)).toHaveLength(0);
  });

  it("400 de pedido inválido: avisa o mapa e mantém o formulário", async () => {
    const tela = await abrir({ resultado: responde(400, { code: "invalid_request" }) });

    await salvar();

    expect(screen.getByRole("alert")).toHaveTextContent(MAPA_RECUSADO);
    expect(campo("Mapa")).toHaveValue("de_dust2");
    semBotao(ATUALIZAR);
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(1);
  });

  it("a recusa do mapa leva o foco ao campo Mapa", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });

    await salvar();

    expect(campo("Mapa")).toHaveFocus();
  });

  it("depois da recusa, voltar e reabrir o formulário foca Time 1", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });
    await salvar();
    expect(campo("Mapa")).toHaveFocus();

    await clicar(VOLTAR);
    await clicar(REGISTRAR);

    expect(campo("Time 1")).toHaveFocus();
  });

  it("o aviso de mapa some ao mudar o nome", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });
    await salvar();
    expect(screen.getByText(MAPA_RECUSADO)).toBeInTheDocument();

    fireEvent.change(campo("Mapa"), { target: { value: "de_mirage" } });

    expect(screen.queryByText(MAPA_RECUSADO)).not.toBeInTheDocument();
  });

  it("o aviso de mapa descreve o campo Mapa só enquanto há recusa", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });

    await salvar();

    expect(campo("Mapa")).toHaveAccessibleDescription(MAPA_RECUSADO);
    expect(campo("Time 1")).not.toHaveAttribute("aria-describedby");
    expect(campo("Mapa")).toHaveAttribute("aria-invalid", "true");
    expect(campo("Time 1")).not.toHaveAttribute("aria-invalid");

    fireEvent.change(campo("Mapa"), { target: { value: "de_mirage" } });

    expect(campo("Mapa")).not.toHaveAttribute("aria-describedby");
    expect(campo("Mapa")).not.toHaveAttribute("aria-invalid");
  });

  it("400 com outro código é falha, e o digitado fica", async () => {
    await abrir({ resultado: responde(400, { code: "bad_request" }) });

    await salvar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    await clicar(REGISTRAR);
    expect(campo("Time 1")).toHaveValue("13");
    expect(campo("Mapa")).toHaveValue("de_dust2");
  });

  it("o aviso de mapa some ao continuar de novo", async () => {
    await abrir({ resultado: responde(400, { code: "invalid_request" }) });
    await salvar();
    expect(screen.getByText(MAPA_RECUSADO)).toBeInTheDocument();

    await clicar(CONTINUAR);

    expect(botao(CONFIRMAR)).toBeInTheDocument();
    expect(screen.queryByText(MAPA_RECUSADO)).not.toBeInTheDocument();
  });
});

describe("cancelar partida", () => {
  it("o primeiro toque só mostra a frase, e Voltar fecha", async () => {
    const tela = await abrir();

    await clicar(CANCELAR);

    expect(screen.getByText(FRASE_CANCELAR)).toBeInTheDocument();
    semBotao(REGISTRAR);

    await clicar(VOLTAR);

    expect(botao(REGISTRAR)).toBeInTheDocument();
    expect(screen.queryByText(FRASE_CANCELAR)).not.toBeInTheDocument();
    expect(tela.chamadas(URL_CANCELAR)).toHaveLength(0);
  });

  it("a frase do cancelamento recebe o foco, descreve Confirmar e Voltar, e Voltar devolve ao botão", async () => {
    await abrir();

    await clicar(CANCELAR);

    expect(screen.getByText(FRASE_CANCELAR)).toHaveFocus();
    expect(botao(CONFIRMAR_CANCELAMENTO)).toHaveAccessibleDescription(FRASE_CANCELAR);
    expect(botao(VOLTAR)).toHaveAccessibleDescription(FRASE_CANCELAR);

    await clicar(VOLTAR);

    expect(botao(CANCELAR)).toHaveFocus();
  });

  it("Confirmar cancelamento devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrir({ cancelar: preso });
    await clicar(CANCELAR);

    await clicar(CONFIRMAR_CANCELAMENTO);

    expect(botao(CANCELAR)).toBeDisabled();
    expect(botao(CANCELAR).parentElement).toHaveFocus();
  });

  it("confirmar manda um POST com o token e recarrega a página no 204", async () => {
    const tela = await abrir({ cancelar: semCorpo });
    const focosEm = espiarFoco();

    await cancelar();

    const [envio] = tela.chamadas(URL_CANCELAR);
    expect(tela.chamadas(URL_CANCELAR)).toHaveLength(1);
    expect(envio?.[1]?.method).toBe("POST");
    expect(envio?.[1]?.headers).toMatchObject({ "X-CSRFToken": "t".repeat(64) });
    expect(envio?.[1]?.body).toBeUndefined();
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(2);
    const partidas = screen.getByRole("heading", { name: "Partidas" });
    expect(partidas).toHaveFocus();
    expect(focosEm(partidas)).toEqual([[{ preventScroll: true }]]);
  });

  it("o segundo clique de um clique duplo não confirma", async () => {
    const tela = await abrir({ cancelar: preso });
    await clicar(CANCELAR);

    await clicar(CONFIRMAR_CANCELAMENTO, 2);

    expect(botao(CONFIRMAR_CANCELAMENTO)).toBeInTheDocument();
    expect(tela.chamadas(URL_CANCELAR)).toHaveLength(0);
  });
});

describe("quando não se sabe se valeu", () => {
  it.each<[string, Pedido]>([
    ["409", responde(409, { code: "match_finished" })],
    ["404", responde(404, { code: "not_found" })],
    ["403 sem permissão", responde(403, { code: "permission_denied" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["201 no lugar do 200", responde(201, {})],
    ["rede", semRede],
  ])("resultado, %s: o aviso com Atualizar, que recarrega", async (_caso, pedido) => {
    const tela = await abrir({ resultado: pedido });

    await salvar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(1);

    await clicar(ATUALIZAR);

    expect(tela.chamadas(URL_DETALHE)).toHaveLength(2);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it.each<[string, Pedido]>([
    ["409", responde(409, { code: "match_finished" })],
    ["200 no lugar do 204", responde(200, {})],
    ["400, que no cancelamento não é do mapa", responde(400, { code: "invalid_request" })],
    ["rede", semRede],
  ])("cancelamento, %s: o aviso com Atualizar", async (_caso, pedido) => {
    await abrir({ cancelar: pedido });

    await cancelar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(ATUALIZAR)).toBeEnabled();
  });

  it("passados 10 s sem resposta, o aviso", async () => {
    await abrir({ resultado: preso });
    await salvar();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(REGISTRAR)).toBeEnabled();
    expect(botao("Abrir lobby")).toBeEnabled();
    expect(botao("Sair da comunidade")).toBeEnabled();
  });

  it("com outro envio em voo, Atualizar fica apagado", async () => {
    await abrir({ resultado: semRede, abrirLobby: preso });
    await salvar();
    expect(botao(ATUALIZAR)).toBeEnabled();

    await clicar("Abrir lobby");

    expect(botao(ATUALIZAR)).toBeDisabled();
  });

  it("o aviso some quando tento de novo", async () => {
    await abrir({ cancelar: semRede });
    await cancelar();
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await clicar(CANCELAR);

    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("sem sessão, o aviso de sessão no lugar dos botões", async () => {
    await abrir({ resultado: responde(403, { code: "not_authenticated" }) });

    await salvar();

    expect(within(secao()).getByRole("alert")).toHaveTextContent(SESSAO);
    expect(within(secao()).getByRole("alert")).toHaveFocus();
    semBotao(REGISTRAR);
    semBotao(ATUALIZAR);
    expect(botao("Abrir lobby")).toBeEnabled();
    expect(botao("Sair da comunidade")).toBeEnabled();
  });
});

describe("enquanto um envio está em voo", () => {
  it.each<[string, Opcoes, () => Promise<void>, string]>([
    ["o resultado", { resultado: preso }, salvar, URL_RESULTADO],
    ["o cancelamento", { cancelar: preso }, cancelar, URL_CANCELAR],
  ])("%s: tudo apagado, um só envio", async (_caso, opcoes, enviar, url) => {
    const tela = await abrir(opcoes);

    await enviar();

    expect(botao(REGISTRAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeDisabled();
    expect(botao("Abrir lobby")).toBeDisabled();
    expect(botao("Sair da comunidade")).toBeDisabled();
    expect(tela.chamadas(url)).toHaveLength(1);
  });

  // Em 390 a 430 px, "Gerar convite" sobe para o lugar do botão que acabou de ser tocado.
  it.each<[string, Opcoes, () => Promise<void>]>([
    ["o resultado", { resultado: preso }, salvar],
    ["o cancelamento", { cancelar: preso }, cancelar],
  ])("%s: Gerar convite e Revogar ficam apagados até a resposta", async (_caso, opcoes, enviar) => {
    await abrir({ ...opcoes, comunidade: donaOlha });
    expect(botao("Gerar convite")).toBeEnabled();
    expect(botao("Revogar")).toBeEnabled();

    await enviar();

    expect(botao("Gerar convite")).toBeDisabled();
    expect(botao("Revogar")).toBeDisabled();

    await avancar(10_000);

    expect(botao("Gerar convite")).toBeEnabled();
    expect(botao("Revogar")).toBeEnabled();
  });

  it("sair da página aborta o pedido", async () => {
    const tela = await abrir({ resultado: preso });
    await salvar();
    const sinal = tela.chamadas(URL_RESULTADO)[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });

  it("Voltar com o gatilho bloqueado fica no bloco de ações", async () => {
    await abrir({ abrirLobby: preso });
    await clicar(CANCELAR);
    await clicar("Abrir lobby");
    expect(botao(CONFIRMAR_CANCELAMENTO)).toBeDisabled();

    await clicar(VOLTAR);

    expect(botao(CANCELAR)).toBeDisabled();
    expect(botao(CANCELAR).parentElement).toHaveFocus();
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

  it("com o lobby abrindo, os dois botões ficam apagados", async () => {
    await abrir({ abrirLobby: preso });
    expect(botao(REGISTRAR)).toBeEnabled();

    await clicar("Abrir lobby");

    expect(botao(REGISTRAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeDisabled();
  });

  it("com a saída em voo, os dois botões ficam apagados", async () => {
    await abrir({ sair: preso });
    await clicar("Sair da comunidade");

    await clicar("Confirmar saída");

    expect(botao(REGISTRAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeDisabled();
  });

  it("com uma revogação em voo, os dois botões ficam apagados", async () => {
    await abrir({ comunidade: donaOlha, revogar: preso });
    await clicar("Revogar");

    await clicar("Confirmar revogação");

    expect(botao(REGISTRAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeDisabled();
  });

  it.each<[string, () => Promise<void>, string]>([
    ["do resultado", () => ateConfirmar(), CONFIRMAR],
    ["do cancelamento", () => clicar(CANCELAR), CONFIRMAR_CANCELAMENTO],
  ])("a confirmação %s aberta não envia se o lobby começar a abrir", async (_caso, ate, nome) => {
    await abrir({ abrirLobby: preso });
    await ate();
    expect(botao(nome)).toBeEnabled();

    await clicar("Abrir lobby");

    expect(botao(nome)).toBeDisabled();
    expect(botao(VOLTAR)).toBeEnabled();
  });
});

it("os limites do formulário são os do servidor", async () => {
  const regras = readFileSync(resolve(cwd(), "../backend/apps/matches/rules.py"), "utf-8");
  const placar = Number(/^MAX_SCORE = (\d+)$/m.exec(regras)?.[1]);
  const mapa = /^MAX_MAP_LENGTH = (\d+)$/m.exec(regras)?.[1];
  await abrir();
  await clicar(REGISTRAR);

  expect(campo("Mapa")).toHaveAttribute("maxlength", mapa);
  digitar(String(placar), "0", "x");
  expect(botao(CONTINUAR)).toBeEnabled();
  digitar(String(placar + 1), "0", "x");
  expect(botao(CONTINUAR)).toBeDisabled();
});

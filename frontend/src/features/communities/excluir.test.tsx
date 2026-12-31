import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  URL_BANIDOS,
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
  semBanidos,
  semPartidas,
} from "../../test/comunidades";
import { MEMBRO_1, MEMBRO_3, UUID_COMUNIDADE, respostaJson } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const URL_CSRF = "/api/csrf/";
const URL_CONVITES = `/api/communities/${UUID_COMUNIDADE}/invites/`;
const TOKEN = "t".repeat(64);

const EXCLUIR = "Excluir comunidade";
const CONFIRMAR = "Confirmar exclusão";
const CANCELAR = "Cancelar";
const FRASE =
  "A comunidade, membros, ex-membros, convites, lobby aberto e todas as partidas (inclusive a em andamento) serão apagados. Não dá para desfazer.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const MUITAS = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const RENOMEAR = "Renomear comunidade";

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

const semRede: Pedido = () => Promise.reject(new TypeError("Failed to fetch"));

/** Nunca responde; rejeita quando o sinal é abortado, como o `fetch` do navegador. */
const preso: Pedido = (init) =>
  new Promise<Response>((_resolver, rejeitar) => {
    init?.signal?.addEventListener("abort", () =>
      rejeitar(new DOMException("Aborted", "AbortError")),
    );
  });

function atrasado() {
  let responder: (resposta: Response) => void = () => undefined;
  const promessa = new Promise<Response>((resolver) => {
    responder = resolver;
  });
  const pedido: Pedido = () => promessa;
  return { pedido, entregar: (resposta: Response) => responder(resposta) };
}

const dona = (role: "owner" | "member" = "owner") =>
  detalhe({
    role,
    members: [
      { member_id: MEMBRO_1, role, joined_at: "2026-12-01T00:00:00Z" },
      { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
    ],
  });

const semConteudo = () => new Response(null, { status: 204 });

interface Opcoes {
  excluir?: Pedido[];
  cargas?: Pedido[];
  csrf?: Pedido;
  abrirLobby?: Pedido[];
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** `fetch` falso por método e URL; pedido não previsto é erro. */
async function abrir(opcoes: Opcoes = {}) {
  vi.useFakeTimers();
  const excluir = [...(opcoes.excluir ?? [])];
  const cargas = [...(opcoes.cargas ?? [responde(200, dona())])];
  const aberturas = [...(opcoes.abrirLobby ?? [])];

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    const metodo = init?.method ?? "GET";
    const inesperado = () => Promise.reject(new Error(`pedido não previsto: ${metodo} ${url}`));
    if (url === URL_DETALHE && metodo === "GET") {
      const carga = cargas.length > 1 ? cargas.shift() : cargas[0];
      return carga ? carga(init) : inesperado();
    }
    if (url === URL_DETALHE && metodo === "DELETE") {
      return excluir.shift()?.(init) ?? inesperado();
    }
    if (url === URL_PARTIDAS) return Promise.resolve(semPartidas());
    if (url === URL_BANIDOS) return Promise.resolve(semBanidos());
    if (url === URL_LOBBIES && metodo === "GET") return Promise.resolve(respostaJson(200, []));
    if (url === URL_LOBBIES && metodo === "POST") return aberturas.shift()?.(init) ?? inesperado();
    if (url === URL_CONVITES && metodo === "GET") return Promise.resolve(respostaJson(200, []));
    if (url === URL_CSRF) return (opcoes.csrf ?? responde(200, { token: TOKEN }))(init);
    return inesperado();
  });
  vi.stubGlobal("fetch", fetchFalso);

  const assign = vi.fn();
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign, replace });

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  return {
    ...tela,
    assign,
    replace,
    deletes: () =>
      fetchFalso.mock.calls.filter(
        ([url, init]) => String(url) === URL_DETALHE && init?.method === "DELETE",
      ),
    aberturas: () =>
      fetchFalso.mock.calls.filter(
        ([url, init]) => String(url) === URL_LOBBIES && init?.method === "POST",
      ),
  };
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });
const semBotao = (nome: string) => expect(screen.queryByRole("button", { name: nome })).toBeNull();

async function clicar(nome: string, detail = 1) {
  fireEvent.click(botao(nome), { detail });
  await avancar();
}

describe("excluir comunidade: quem vê", () => {
  it("a responsável vê o botão, sem confirmação aberta", async () => {
    await abrir();

    expect(botao(EXCLUIR)).toBeEnabled();
    semBotao(CONFIRMAR);
    expect(screen.queryByText(FRASE)).toBeNull();
  });

  it("membro comum não vê o botão", async () => {
    await abrir({ cargas: [responde(200, dona("member"))] });

    expect(screen.getByRole("heading", { name: "Membros" })).toBeInTheDocument();
    semBotao(EXCLUIR);
    semBotao(CONFIRMAR);
  });
});

describe("excluir comunidade: a confirmação", () => {
  it("o primeiro clique só mostra a frase, 'Confirmar exclusão' e 'Cancelar'", async () => {
    const tela = await abrir();
    const antes = tela.deletes().length;

    await clicar(EXCLUIR);

    expect(screen.getByText(FRASE)).toBeInTheDocument();
    expect(botao(CONFIRMAR)).toBeEnabled();
    expect(botao(CANCELAR)).toBeEnabled();
    semBotao(EXCLUIR);
    expect(tela.deletes()).toHaveLength(antes);
  });

  it("'Cancelar' volta ao botão, sem pedido", async () => {
    const tela = await abrir();
    await clicar(EXCLUIR);

    await clicar(CANCELAR);

    expect(botao(EXCLUIR)).toBeEnabled();
    semBotao(CONFIRMAR);
    expect(screen.queryByText(FRASE)).toBeNull();
    expect(tela.deletes()).toHaveLength(0);
  });

  it("abre com o foco na frase, descreve os botões e Cancelar devolve o foco ao botão", async () => {
    await abrir();

    await clicar(EXCLUIR);

    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(FRASE);
    expect(botao(CANCELAR)).toHaveAccessibleDescription(FRASE);

    await clicar(CANCELAR);

    expect(botao(EXCLUIR)).toHaveFocus();
  });

  it("Confirmar exclusão devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrir({ excluir: [preso] });

    await clicar(EXCLUIR);
    await clicar(CONFIRMAR);

    expect(botao(EXCLUIR)).toBeDisabled();
    expect(botao(EXCLUIR).parentElement).toHaveFocus();
  });

  it("a falha depois de Confirmar exclusão deixa o foco no bloco de ações", async () => {
    await abrir({ excluir: [responde(500, { code: "internal_error" })] });

    await clicar(EXCLUIR);
    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(EXCLUIR)).toBeEnabled();
    expect(botao(EXCLUIR).parentElement).toHaveFocus();
  });

  it("o 2º clique de um clique duplo em 'Confirmar exclusão' não envia", async () => {
    const tela = await abrir();
    await clicar(EXCLUIR);

    fireEvent.click(botao(CONFIRMAR), { detail: 2 });
    await avancar();

    expect(tela.deletes()).toHaveLength(0);
    expect(botao(CONFIRMAR)).toBeInTheDocument();
  });

  it("confirmar envia DELETE com CSRF e vai para a lista com replace", async () => {
    const tela = await abrir({ excluir: [() => Promise.resolve(semConteudo())] });
    await clicar(EXCLUIR);

    await clicar(CONFIRMAR);

    expect(tela.deletes()).toHaveLength(1);
    const init = tela.deletes()[0]?.[1];
    expect(init?.method).toBe("DELETE");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(tela.replace).toHaveBeenCalledWith("/");
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it("404 not_found também vai para a lista com replace", async () => {
    const tela = await abrir({ excluir: [responde(404, { code: "not_found" })] });
    await clicar(EXCLUIR);

    await clicar(CONFIRMAR);

    expect(tela.replace).toHaveBeenCalledWith("/");
    expect(tela.deletes()).toHaveLength(1);
  });

  it.each<[string, Pedido, string]>([
    ["muitas tentativas", responde(429, { code: "throttled" }), MUITAS],
    ["500", responde(500, {}), FALHA],
    ["rede", semRede, FALHA],
    ["403 de CSRF", responde(403, { code: "permission_denied" }), FALHA],
    ["429 sem código", responde(429, {}), FALHA],
    ["404 sem código", responde(404, {}), FALHA],
    ["400", responde(400, { code: "invalid_request" }), FALHA],
  ])("falha (%s): aviso próprio e o botão volta para repetir", async (_caso, resposta, texto) => {
    const tela = await abrir({ excluir: [resposta] });
    await clicar(EXCLUIR);
    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    expect(botao(EXCLUIR)).toBeEnabled();
    semBotao(CONFIRMAR);
    expect(tela.replace).not.toHaveBeenCalled();
    expect(tela.deletes()).toHaveLength(1);
  });

  it("sem sessão avisa e tira o controle", async () => {
    await abrir({ excluir: [responde(403, { code: "not_authenticated" })] });
    await clicar(EXCLUIR);

    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.getByRole("alert")).toHaveFocus();
    semBotao(EXCLUIR);
    semBotao(CONFIRMAR);
  });

  it("sem resposta: desiste em 10 s e avisa", async () => {
    await abrir({ excluir: [preso] });
    await clicar(EXCLUIR);
    await clicar(CONFIRMAR);

    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(EXCLUIR)).toBeEnabled();
  });

  it("reabrir a confirmação limpa o aviso da falha e o retry envia de novo", async () => {
    const tela = await abrir({
      excluir: [responde(500, {}), () => Promise.resolve(semConteudo())],
    });
    await clicar(EXCLUIR);
    await clicar(CONFIRMAR);
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await clicar(EXCLUIR);
    expect(screen.queryByRole("alert")).toBeNull();
    await clicar(CONFIRMAR);

    expect(tela.deletes()).toHaveLength(2);
    expect(tela.replace).toHaveBeenCalledWith("/");
  });

  it("enquanto a exclusão está em voo, as outras escritas ficam apagadas", async () => {
    const adiado = atrasado();
    const tela = await abrir({ excluir: [adiado.pedido] });
    await clicar(EXCLUIR);

    fireEvent.click(botao(CONFIRMAR), { detail: 1 });
    await avancar();

    expect(tela.deletes()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: CONFIRMAR })).toBeNull();
    expect(botao("Abrir lobby")).toBeDisabled();
    expect(botao("Gerar convite")).toBeDisabled();
    expect(botao(RENOMEAR)).toBeDisabled();

    adiado.entregar(respostaJson(500, { code: "internal_error" }));
    await avancar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao("Abrir lobby")).toBeEnabled();
    expect(botao(RENOMEAR)).toBeEnabled();
  });

  it("enquanto outra escrita está em voo, o botão de excluir fica apagado", async () => {
    const adiado = atrasado();
    const tela = await abrir({ abrirLobby: [adiado.pedido] });
    await clicar("Abrir lobby");

    expect(tela.aberturas()).toHaveLength(1);
    expect(botao(EXCLUIR)).toBeDisabled();
    expect(botao(RENOMEAR)).toBeDisabled();

    adiado.entregar(respostaJson(500, { code: "internal_error" }));
    await avancar();

    expect(botao(EXCLUIR)).toBeEnabled();
  });

  it("com a confirmação aberta, outra escrita em voo apaga 'Confirmar exclusão'", async () => {
    const adiado = atrasado();
    const tela = await abrir({ abrirLobby: [adiado.pedido] });
    await clicar(EXCLUIR);

    fireEvent.click(botao("Abrir lobby"), { detail: 1 });
    await avancar();

    expect(botao(CONFIRMAR)).toBeDisabled();
    fireEvent.click(botao(CONFIRMAR), { detail: 1 });
    await avancar();
    expect(tela.deletes()).toHaveLength(0);

    adiado.entregar(respostaJson(500, { code: "internal_error" }));
    await avancar();
    expect(botao(CONFIRMAR)).toBeEnabled();
  });

  it("pagehide aborta o pedido em voo", async () => {
    let sinal: AbortSignal | null | undefined;
    const carregando: Pedido = (init) => {
      sinal = init?.signal;
      return new Promise<Response>((_resolver, rejeitar) => {
        init?.signal?.addEventListener("abort", () =>
          rejeitar(new DOMException("Aborted", "AbortError")),
        );
      });
    };
    await abrir({ excluir: [carregando] });
    await clicar(EXCLUIR);
    fireEvent.click(botao(CONFIRMAR), { detail: 1 });
    await avancar();

    expect(sinal?.aborted).toBe(false);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(sinal?.aborted).toBe(true);
  });
});

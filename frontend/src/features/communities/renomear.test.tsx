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

const RENOMEAR = "Renomear comunidade";
const SALVAR = "Salvar nome";
const CANCELAR = "Cancelar";
const CAMPO = "Nome da comunidade";
const NOME_RECUSADO = "Esse nome não foi aceito. Use até 60 caracteres visíveis.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const MUITAS = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const NAO_ENCONTRADA = "Comunidade não encontrada ou você não é membro.";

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

const dona = (name = "CS de sexta", role: "owner" | "member" = "owner") =>
  detalhe({
    name,
    role,
    members: [
      { member_id: MEMBRO_1, role, joined_at: "2026-12-01T00:00:00Z" },
      { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
    ],
  });

interface Opcoes {
  renomear?: Pedido[];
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
  const renomear = [...(opcoes.renomear ?? [])];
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
    if (url === URL_DETALHE && metodo === "PATCH") {
      return renomear.shift()?.(init) ?? inesperado();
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

  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign: vi.fn(), replace });

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  return {
    ...tela,
    replace,
    patches: () =>
      fetchFalso.mock.calls.filter(
        ([url, init]) => String(url) === URL_DETALHE && init?.method === "PATCH",
      ),
    cargasDoDetalhe: () =>
      fetchFalso.mock.calls.filter(
        ([url, init]) =>
          String(url) === URL_DETALHE && (init?.method ?? "GET") === "GET",
      ).length,
    aberturas: () =>
      fetchFalso.mock.calls.filter(
        ([url, init]) => String(url) === URL_LOBBIES && init?.method === "POST",
      ),
  };
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });
const semBotao = (nome: string) => expect(screen.queryByRole("button", { name: nome })).toBeNull();
const campo = () => screen.getByRole("textbox", { name: CAMPO });

async function clicar(nome: string, detail = 1) {
  fireEvent.click(botao(nome), { detail });
  await avancar();
}

describe("renomear comunidade: quem vê", () => {
  it("a responsável vê o botão e nenhum formulário aberto", async () => {
    await abrir();

    expect(screen.getByRole("heading", { name: "CS de sexta" })).toBeInTheDocument();
    expect(botao(RENOMEAR)).toBeEnabled();
    semBotao(SALVAR);
    expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();
  });

  it("membro comum não vê o botão", async () => {
    await abrir({ cargas: [responde(200, dona("CS de sexta", "member"))] });

    expect(screen.getByRole("heading", { name: "CS de sexta" })).toBeInTheDocument();
    semBotao(RENOMEAR);
  });
});

describe("renomear comunidade: o formulário", () => {
  it("abre com o nome atual, cancela sem pedido e volta ao botão", async () => {
    const tela = await abrir();

    await clicar(RENOMEAR);

    expect(campo()).toHaveValue("CS de sexta");
    expect(botao(SALVAR)).toBeEnabled();
    expect(botao(CANCELAR)).toBeEnabled();
    semBotao(RENOMEAR);
    expect(tela.patches()).toHaveLength(0);

    await clicar(CANCELAR);

    expect(botao(RENOMEAR)).toBeEnabled();
    expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();
    expect(tela.patches()).toHaveLength(0);
  });

  it("abre com o foco no campo, e Cancelar devolve o foco ao botão", async () => {
    await abrir();

    await clicar(RENOMEAR);

    expect(campo()).toHaveFocus();

    await clicar(CANCELAR);

    expect(botao(RENOMEAR)).toHaveFocus();
  });

  it("não envia nome vazio ou só com espaços", async () => {
    const tela = await abrir();
    await clicar(RENOMEAR);

    fireEvent.change(campo(), { target: { value: "   " } });
    await avancar();

    expect(botao(SALVAR)).toBeDisabled();
    fireEvent.submit(campo().closest("form") as HTMLFormElement);
    await avancar();
    expect(tela.patches()).toHaveLength(0);
  });

  it("salva com PATCH e CSRF, recarrega e mostra o nome novo", async () => {
    const tela = await abrir({
      renomear: [responde(200, { id: UUID_COMUNIDADE, name: "Várzea São João" })],
      cargas: [responde(200, dona()), responde(200, dona("Várzea São João"))],
    });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "  Várzea São João  " } });

    await clicar(SALVAR);

    expect(tela.patches()).toHaveLength(1);
    const init = tela.patches()[0]?.[1];
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ name: "  Várzea São João  " });
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(tela.cargasDoDetalhe()).toBe(2);
    expect(screen.getByRole("heading", { name: "Várzea São João" })).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("se a recarga falha e Tentar de novo dá certo, o título não herda o foco", async () => {
    const tela = await abrir({
      renomear: [responde(200, { id: UUID_COMUNIDADE, name: "Outra" })],
      cargas: [responde(200, dona()), responde(500, {}), responde(200, dona("Outra"))],
    });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });
    await clicar(SALVAR);
    expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível carregar a comunidade.");

    await clicar("Tentar de novo");

    expect(tela.cargasDoDetalhe()).toBe(3);
    expect(screen.getByRole("heading", { name: "Outra" })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it("clique duplo em salvar manda um só PATCH, e o envio em voo bloqueia as outras escritas", async () => {
    const adiado = atrasado();
    const tela = await abrir({ renomear: [adiado.pedido] });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });
    await avancar();

    fireEvent.click(botao(SALVAR), { detail: 1 });
    await avancar();
    fireEvent.click(botao(SALVAR), { detail: 1 });
    await avancar();

    expect(tela.patches()).toHaveLength(1);
    expect(botao(CANCELAR)).toBeDisabled();
    expect(botao("Abrir lobby")).toBeDisabled();
    expect(botao("Gerar convite")).toBeDisabled();
    expect(botao("Excluir comunidade")).toBeDisabled();

    adiado.entregar(respostaJson(500, { code: "internal_error" }));
    await avancar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(SALVAR)).toBeEnabled();
    expect(botao("Abrir lobby")).toBeEnabled();
  });

  it("enquanto outra escrita está em voo, o botão de renomear fica apagado", async () => {
    const adiado = atrasado();
    const tela = await abrir({ abrirLobby: [adiado.pedido] });
    await clicar("Abrir lobby");

    expect(tela.aberturas()).toHaveLength(1);
    expect(botao(RENOMEAR)).toBeDisabled();
    expect(botao("Excluir comunidade")).toBeDisabled();

    adiado.entregar(respostaJson(500, { code: "internal_error" }));
    await avancar();

    expect(botao(RENOMEAR)).toBeEnabled();
  });

  it("Enter com outra escrita em voo não envia o PATCH", async () => {
    const adiado = atrasado();
    const tela = await abrir({ abrirLobby: [adiado.pedido] });
    await clicar(RENOMEAR);

    fireEvent.click(botao("Abrir lobby"), { detail: 1 });
    await avancar();
    expect(screen.getByRole("textbox", { name: CAMPO })).toBeInTheDocument();
    fireEvent.submit(campo().closest("form") as HTMLFormElement);
    await avancar();

    expect(tela.patches()).toHaveLength(0);
    adiado.entregar(respostaJson(500, { code: "internal_error" }));
    await avancar();
    expect(botao(SALVAR)).toBeEnabled();
    expect(campo()).toHaveValue("CS de sexta");
  });

  it.each<[string, Pedido, string]>([
    ["nome recusado", responde(400, { code: "invalid_request" }), NOME_RECUSADO],
    ["muitas tentativas", responde(429, { code: "throttled" }), MUITAS],
    ["500", responde(500, {}), FALHA],
    ["rede", semRede, FALHA],
    ["403 de CSRF", responde(403, { code: "permission_denied" }), FALHA],
    ["400 de outro tipo", responde(400, { code: "outro" }), FALHA],
    ["429 sem código", responde(429, {}), FALHA],
    ["404 sem código", responde(404, {}), FALHA],
  ])("falha (%s): aviso próprio, formulário e digitado ficam", async (_caso, resposta, texto) => {
    const tela = await abrir({ renomear: [resposta] });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });

    await clicar(SALVAR);

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    expect(campo()).toHaveValue("Outra");
    expect(botao(SALVAR)).toBeEnabled();
    expect(tela.patches()).toHaveLength(1);
    expect(tela.cargasDoDetalhe()).toBe(1);
  });

  it("sem sessão avisa e tira o formulário", async () => {
    await abrir({ renomear: [responde(403, { code: "not_authenticated" })] });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });

    await clicar(SALVAR);

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();
    semBotao(SALVAR);
  });

  it("depois de um 404, o título não recebe o foco mesmo que a recarga traga a página", async () => {
    const tela = await abrir({
      renomear: [responde(404, { code: "not_found" })],
      cargas: [responde(200, dona()), responde(200, dona())],
    });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });

    await clicar(SALVAR);

    expect(tela.cargasDoDetalhe()).toBe(2);
    expect(screen.getByRole("heading", { name: "CS de sexta" })).not.toHaveFocus();
  });

  it("404 recarrega a página e mostra o aviso de não encontrada", async () => {
    const tela = await abrir({
      renomear: [responde(404, { code: "not_found" })],
      cargas: [responde(200, dona()), responde(404, { code: "not_found" })],
    });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });

    await clicar(SALVAR);

    expect(tela.cargasDoDetalhe()).toBe(2);
    expect(screen.getByRole("alert")).toHaveTextContent(NAO_ENCONTRADA);
    expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();
  });

  it("sem resposta: desiste em 10 s e avisa, mantendo o formulário", async () => {
    await abrir({ renomear: [preso] });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });

    await clicar(SALVAR);
    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(campo()).toHaveValue("Outra");
    expect(botao(SALVAR)).toBeEnabled();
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
    await abrir({ renomear: [carregando] });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });
    await clicar(SALVAR);

    expect(sinal?.aborted).toBe(false);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(sinal?.aborted).toBe(true);
  });

  it("pageshow restaurado depois do pagehide com pedido em voo recarrega e libera a tela", async () => {
    const carregando: Pedido = (init) => {
      return new Promise<Response>((_resolver, rejeitar) => {
        init?.signal?.addEventListener("abort", () =>
          rejeitar(new DOMException("Aborted", "AbortError")),
        );
      });
    };
    const tela = await abrir({
      renomear: [carregando],
      cargas: [responde(200, dona()), responde(200, dona())],
    });
    await clicar(RENOMEAR);
    fireEvent.change(campo(), { target: { value: "Outra" } });
    await clicar(SALVAR);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });
    const evento = new Event("pageshow");
    Object.defineProperty(evento, "persisted", { value: true });
    await act(async () => {
      window.dispatchEvent(evento);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(tela.cargasDoDetalhe()).toBe(2);
    expect(botao(RENOMEAR)).toBeEnabled();
    expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();
  });
});

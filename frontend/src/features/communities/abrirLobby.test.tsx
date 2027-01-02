import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
  semPartidas,
} from "../../test/comunidades";
import { UUID_COMUNIDADE, UUID_LOBBY_COM_LETRAS, lobby, respostaJson } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const URL_CSRF = "/api/csrf/";
const TOKEN = "t".repeat(64);
const FRASE = "Nenhum lobby aberto no momento.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const LIMITE = "Muitas tentativas. Espere um minuto e tente de novo.";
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

function adiado() {
  let resolver: (resposta: Response) => void = () => undefined;
  const promessa = new Promise<Response>((res) => {
    resolver = res;
  });
  const pedido: Pedido = () => promessa;
  return { pedido, resolver };
}

const criado = responde(201, lobby({ id: UUID_LOBBY_COM_LETRAS }));

interface Opcoes {
  /** Um por clique, em ordem. */
  abrir?: Pedido[];
  csrf?: Pedido;
  /** Uma resposta por carga da página; a última se repete. */
  detalhes?: Pedido[];
  listas?: Pedido[];
}

/** `fetch` falso por método e URL; pedido não previsto é erro. */
function preparar(opcoes: Opcoes = {}) {
  const aberturas = [...(opcoes.abrir ?? [])];
  const detalhes = [...(opcoes.detalhes ?? [responde(200, detalhe())])];
  const listas = [...(opcoes.listas ?? [responde(200, [])])];
  const daVez = (fila: Pedido[]) => (fila.length > 1 ? fila.shift() : fila[0]);

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const chave = `${init?.method ?? "GET"} ${String(entrada)}`;
    let pedido: Pedido | undefined;
    if (chave === `GET ${URL_DETALHE}`) pedido = daVez(detalhes);
    if (chave === `GET ${URL_LOBBIES}`) pedido = daVez(listas);
    if (chave === `GET ${URL_PARTIDAS}`) return Promise.resolve(semPartidas());
    if (chave === `GET ${URL_CSRF}`) pedido = opcoes.csrf ?? responde(200, { token: TOKEN });
    if (chave === `POST ${URL_LOBBIES}`) pedido = aberturas.shift();
    if (pedido === undefined) return Promise.reject(new Error(`pedido não previsto: ${chave}`));
    return pedido(init);
  });
  vi.stubGlobal("fetch", fetchFalso);

  const assign = vi.fn<(url: string) => void>();
  vi.stubGlobal("location", { assign });

  const posts = () => fetchFalso.mock.calls.filter(([, init]) => init?.method === "POST");
  return { fetchFalso, assign, posts };
}

async function montar(opcoes: Opcoes = {}) {
  const falsos = preparar(opcoes);
  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await screen.findByRole("heading", { name: "CS de sexta" });
  return { ...falsos, ...tela };
}

const botao = () => screen.getByRole("button", { name: "Abrir lobby" });
const clicar = () => fireEvent.click(botao());

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("abrir lobby", () => {
  it("sem lobby mostra o botão Abrir lobby depois da frase", async () => {
    await montar();

    const frase = screen.getByText(FRASE);
    expect(frase.compareDocumentPosition(botao()) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(botao()).toBeEnabled();
  });

  it("com lobby aberto não há botão de abrir", async () => {
    await montar({ listas: [responde(200, [lobby()])] });

    expect(screen.getByRole("link", { name: "Ver lobby aberto" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Abrir lobby" })).not.toBeInTheDocument();
  });

  it("abrir manda o POST com o token e vai para o lobby criado", async () => {
    const { fetchFalso, assign, posts } = await montar({ abrir: [criado] });
    expect(assign).not.toHaveBeenCalled();

    clicar();

    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(assign.mock.calls).toEqual([[`/lobbies/${UUID_LOBBY_COM_LETRAS}`]]);
    const semAsPartidas = fetchFalso.mock.calls.filter(([url]) => url !== URL_PARTIDAS);
    expect(semAsPartidas.slice(2).map(([url]) => url)).toEqual([URL_CSRF, URL_LOBBIES]);
    expect(posts()).toHaveLength(1);
    const init = posts()[0]?.[1];
    expect(init?.headers).toEqual({ Accept: "application/json", "X-CSRFToken": TOKEN });
    expect(init?.body).toBeUndefined();
    expect(init?.credentials).toBe("same-origin");
  });

  it("com o pedido em voo o botão fica desabilitado e não repete o POST", async () => {
    const { fetchFalso, posts } = await montar({ abrir: [preso] });
    // O token é pedido já no clique; o POST só depois dele.
    const tokens = () => fetchFalso.mock.calls.filter(([url]) => url === URL_CSRF);

    clicar();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(botao()).toBeDisabled();
    clicar();

    expect(tokens()).toHaveLength(1);
  });

  it.each<[string, Pedido]>([
    ["sem id", responde(201, {})],
    ["id que é caminho", responde(201, { id: "../x" })],
    ["UUID seguido de caminho", responde(201, { id: `${UUID_LOBBY_COM_LETRAS}/../x` })],
    ["id numérico", responde(201, { id: 5 })],
    ["corpo nulo", responde(201, null)],
    ["corpo que não é JSON", () => Promise.resolve(new Response("<html>", { status: 201 }))],
  ])("201 sem id válido (%s) não navega e mostra a falha", async (_caso, resposta) => {
    const { assign } = await montar({ abrir: [resposta] });

    clicar();

    expect(await screen.findByRole("alert")).toHaveTextContent(FALHA);
    expect(assign).not.toHaveBeenCalled();
    expect(botao()).toBeEnabled();
  });

  it.each<[string, Opcoes]>([
    ["sem rede", { abrir: [semRede] }],
    ["500", { abrir: [responde(500, {})] }],
    ["400", { abrir: [responde(400, { code: "parse_error" })] }],
    ["403 de CSRF", { abrir: [responde(403, { code: "permission_denied" })] }],
    ["outro 409", { abrir: [responde(409, { code: "outra_recusa" })] }],
    ["sem token", { csrf: responde(200, {}) }],
    ["token com 500", { csrf: responde(500, {}) }],
  ])("falha (%s) mostra o aviso e deixa tentar de novo", async (_caso, opcoes) => {
    const { assign } = await montar(opcoes);

    clicar();

    expect(await screen.findByRole("alert")).toHaveTextContent(FALHA);
    expect(botao()).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("sem resposta em 10 s mostra a falha", async () => {
    const { assign } = await montar({ abrir: [preso] });
    vi.useFakeTimers();

    clicar();
    await avancar(9_999);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao()).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("429 throttled mostra o aviso de limite", async () => {
    const { assign } = await montar({ abrir: [responde(429, { code: "throttled" })] });

    clicar();

    expect(await screen.findByRole("alert")).toHaveTextContent(LIMITE);
    expect(botao()).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("429 sem código conhecido é falha comum", async () => {
    await montar({ abrir: [responde(429, {})] });

    clicar();

    expect(await screen.findByRole("alert")).toHaveTextContent(FALHA);
    expect(botao()).toBeEnabled();
  });

  // MEDIÇÃO, NÃO MESCLAR: 1500 voltas de cada caso, sem e com a espera.
  describe.each([false, true])("espera=%s", (esperar) => {
    it.each<[string, Opcoes]>(
      Array.from({ length: 1500 }).flatMap((_, volta): [string, Opcoes][] => [
        [`no token ${volta}`, { csrf: responde(403, { code: "not_authenticated" }) }],
        [`no POST ${volta}`, { abrir: [responde(403, { code: "not_authenticated" })] }],
      ]),
    )("sem sessão (%s) mostra a frase e tira o botão", async (_caso, opcoes) => {
      await montar(opcoes);

      clicar();

      expect(await screen.findByRole("alert")).toHaveTextContent(SESSAO);
      if (esperar) await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
      else expect(screen.getByRole("alert")).toHaveFocus();
      expect(screen.queryByRole("button", { name: "Abrir lobby" })).not.toBeInTheDocument();
    });
  });

  it("409 lobby_already_open recarrega e mostra o link", async () => {
    const { assign } = await montar({
      abrir: [responde(409, { code: "lobby_already_open" })],
      listas: [responde(200, []), responde(200, [lobby()])],
    });

    clicar();

    expect(await screen.findByRole("link", { name: "Ver lobby aberto" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("404 recarrega e diz que a comunidade não foi encontrada", async () => {
    await montar({
      abrir: [responde(404, { code: "not_found" })],
      detalhes: [responde(200, detalhe()), responde(404, { code: "not_found" })],
    });

    clicar();

    expect(await screen.findByText(NAO_ENCONTRADA)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Abrir lobby" })).not.toBeInTheDocument();
  });

  it("tentar de novo limpa o aviso no clique e navega", async () => {
    const segunda = adiado();
    const { assign } = await montar({ abrir: [responde(500, {}), segunda.pedido] });
    clicar();
    expect(await screen.findByRole("alert")).toHaveTextContent(FALHA);

    clicar();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    segunda.resolver(respostaJson(201, lobby({ id: UUID_LOBBY_COM_LETRAS })));

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(`/lobbies/${UUID_LOBBY_COM_LETRAS}`),
    );
  });

  it("sair da tela com o pedido em voo aborta e não navega", async () => {
    const { assign, posts, unmount } = await montar({ abrir: [preso] });
    clicar();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const sinal = posts()[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    unmount();

    expect(sinal?.aborted).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });

  it("resposta que chega depois de sair da tela não navega", async () => {
    // Ignora o aborto, como um pedido cuja resposta já estava a caminho.
    const tardia = adiado();
    const { assign, posts, unmount } = await montar({ abrir: [tardia.pedido] });
    clicar();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const resposta = respostaJson(201, lobby({ id: UUID_LOBBY_COM_LETRAS }));
    const corpo = vi.spyOn(resposta, "json");

    unmount();
    tardia.resolver(resposta);
    await waitFor(() => expect(corpo).toHaveBeenCalled());
    await act(async () => {
      await corpo.mock.results[0]?.value;
      await new Promise((resolver) => setTimeout(resolver, 0));
    });

    expect(assign).not.toHaveBeenCalled();
  });

  it("depois de abrir o botão volta a valer", async () => {
    const { assign } = await montar({ abrir: [criado] });

    clicar();

    await waitFor(() => expect(assign).toHaveBeenCalled());
    await waitFor(() => expect(botao()).toBeEnabled());
  });
});

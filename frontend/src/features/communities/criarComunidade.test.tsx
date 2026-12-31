import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { URL_LISTA, UUID_ESCOLA, pagina, resumo } from "../../test/comunidades";
import { MEMBRO_1, UUID_COMUNIDADE, respostaJson } from "../../test/lobby";
import { CommunityListPage } from "./CommunityListPage";
import {
  MAX_COMUNIDADES_COMO_RESPONSAVEL,
  MAX_COMUNIDADES_POR_CONTA,
  MAX_NOME_DE_COMUNIDADE,
} from "./limites";

const URL_CSRF = "/api/csrf/";
const TOKEN = "t".repeat(64);
const CAMPO = "Nome da comunidade";
const CRIAR = "Criar comunidade";
const VAZIO = "Você ainda não participa de nenhuma comunidade.";
const FALHA = "Não foi possível confirmar. Confira a lista antes de tentar de novo.";
const NOME_RECUSADO = "Esse nome não foi aceito. Use até 60 caracteres visíveis.";
const NO_LIMITE = "Você chegou ao limite: 5 comunidades como responsável ou 20 no total.";
const MUITAS = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const FALHA_DA_LISTA = "Não foi possível carregar as comunidades.";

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

const criada = responde(201, { ...resumo(UUID_ESCOLA, "Escola nova"), member_id: MEMBRO_1 });
const uma = responde(200, pagina([resumo(UUID_COMUNIDADE, "CS de sexta")]));
const nenhuma = responde(200, pagina([]));

interface Opcoes {
  /** Um por envio, em ordem. */
  criar?: Pedido[];
  csrf?: Pedido;
  /** Uma resposta por carga da lista; a última se repete. */
  listas?: Pedido[];
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** `fetch` falso por método e URL; pedido não previsto é erro. */
async function abrir(opcoes: Opcoes = {}) {
  vi.useFakeTimers();
  const criacoes = [...(opcoes.criar ?? [])];
  const listas = [...(opcoes.listas ?? [uma])];

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const chave = `${init?.method ?? "GET"} ${String(entrada)}`;
    let pedido: Pedido | undefined;
    if (chave === `GET ${URL_LISTA}`) pedido = listas.length > 1 ? listas.shift() : listas[0];
    if (chave === `GET ${URL_CSRF}`) pedido = opcoes.csrf ?? responde(200, { token: TOKEN });
    if (chave === `POST ${URL_LISTA}`) pedido = criacoes.shift();
    if (pedido === undefined) return Promise.reject(new Error(`pedido não previsto: ${chave}`));
    return pedido(init);
  });
  vi.stubGlobal("fetch", fetchFalso);
  const assign = vi.fn<(url: string) => void>();
  vi.stubGlobal("location", { assign });

  const tela = render(<CommunityListPage />);
  await avancar();

  const posts = () => fetchFalso.mock.calls.filter(([, init]) => init?.method === "POST");
  const cargas = () =>
    fetchFalso.mock.calls.filter(
      ([url, init]) => String(url) === URL_LISTA && init?.method !== "POST",
    ).length;
  return { ...tela, fetchFalso, assign, posts, cargas };
}

const campo = () => screen.getByRole<HTMLInputElement>("textbox", { name: CAMPO });
const botao = () => screen.getByRole("button", { name: CRIAR });
const digitar = (value: string) => fireEvent.change(campo(), { target: { value } });
const enviarPeloEnter = async () => {
  const formulario = campo().closest("form");
  if (formulario === null) throw new Error("campo fora de um formulário");
  fireEvent.submit(formulario);
  await avancar();
};
const clicar = async () => {
  fireEvent.click(botao());
  await avancar();
};
/** Digita um nome e clica em criar. */
const criar = async (nome = "Escola nova") => {
  digitar(nome);
  await clicar();
};
const semFormulario = () => {
  expect(screen.queryByRole("textbox", { name: "Nome da comunidade" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: CRIAR })).not.toBeInTheDocument();
};
const vemDepois = (antes: Node, depois: Node) =>
  expect(antes.compareDocumentPosition(depois) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

describe("limites do contrato", () => {
  it.each<[string, number]>([
    ["MAX_NAME_LENGTH", MAX_NOME_DE_COMUNIDADE],
    ["MAX_COMMUNITIES_AS_OWNER", MAX_COMUNIDADES_COMO_RESPONSAVEL],
    ["MAX_COMMUNITIES_PER_ACCOUNT", MAX_COMUNIDADES_POR_CONTA],
  ])("%s é o do backend", (nome, valor) => {
    const regras = readFileSync(resolve(cwd(), "../backend/apps/communities/rules.py"), "utf8");
    const achado = new RegExp(`^${nome}\\s*=\\s*(\\d+)\\s*$`, "m").exec(regras);

    expect(achado?.[1]).toBe(String(valor));
  });
});

describe("criar comunidade: o formulário", () => {
  it("aparece abaixo da lista", async () => {
    await abrir();

    vemDepois(screen.getByRole("list"), campo());
    vemDepois(campo(), botao());
    expect(campo()).toHaveAttribute("maxLength", "60");
  });

  it("aparece abaixo da frase de vazio", async () => {
    await abrir({ listas: [nenhuma] });

    vemDepois(screen.getByText(VAZIO), campo());
  });

  it.each<[string, Pedido, string]>([
    ["carregando", preso, "Carregando…"],
    ["sem sessão", responde(403, { code: "not_authenticated" }), SESSAO],
    ["falha", responde(500, {}), FALHA_DA_LISTA],
  ])("não aparece com a lista em '%s'", async (_estado, lista, texto) => {
    await abrir({ listas: [lista] });

    expect(screen.getByText(texto)).toBeInTheDocument();
    semFormulario();
  });

  it.each<[boolean, number]>([
    [true, 2],
    [false, 1],
  ])("página restaurada pelo 'voltar' (persisted %s): %i carga(s)", async (persisted, cargas) => {
    const tela = await abrir({ listas: [nenhuma, uma] });
    const evento = new Event("pageshow");
    Object.defineProperty(evento, "persisted", { value: persisted });

    await act(async () => {
      window.dispatchEvent(evento);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(tela.cargas()).toBe(cargas);
    expect(screen.queryByRole("link", { name: "CS de sexta" }) !== null).toBe(persisted);
  });

  it.each(["", "   "])("nome '%s': botão apagado e nenhum pedido, nem pelo Enter", async (nome) => {
    const tela = await abrir();

    digitar(nome);
    expect(botao()).toBeDisabled();
    await enviarPeloEnter();

    expect(tela.fetchFalso).toHaveBeenCalledTimes(1);
  });
});

describe("criar comunidade: o envio", () => {
  it.each<[string, () => Promise<void>]>([
    ["clique", clicar],
    ["Enter", enviarPeloEnter],
  ])("pelo %s: token, POST com o nome e vai para a comunidade nova", async (_como, enviar) => {
    const tela = await abrir({ criar: [criada] });
    digitar("Escola nova");

    await enviar();

    expect(tela.fetchFalso.mock.calls.map(([url]) => String(url))).toEqual([
      URL_LISTA,
      URL_CSRF,
      URL_LISTA,
    ]);
    const init = tela.posts()[0]?.[1];
    expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store" });
    expect(init?.headers).toEqual({
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-CSRFToken": TOKEN,
    });
    expect(init?.body).toBe(JSON.stringify({ name: "Escola nova" }));
    expect(tela.assign.mock.calls).toEqual([[`/communities/${UUID_ESCOLA}`]]);
  });

  it("no sucesso o nome é limpo: um segundo envio não cria outra", async () => {
    const tela = await abrir({ criar: [criada] });

    await criar();

    expect(tela.assign).toHaveBeenCalledTimes(1);
    expect(campo()).toHaveValue("");
    expect(botao()).toBeDisabled();
    await enviarPeloEnter();
    expect(tela.posts()).toHaveLength(1);
  });

  it("com o pedido em voo: botão apagado e um só POST, também pelo Enter", async () => {
    const tela = await abrir({ criar: [preso] });

    await criar();
    expect(botao()).toBeDisabled();
    await enviarPeloEnter();

    expect(tela.posts()).toHaveLength(1);
  });

  it.each<[string, number, string, string]>([
    ["nome recusado", 400, "invalid_request", NOME_RECUSADO],
    ["limite de comunidades", 409, "community_limit_reached", NO_LIMITE],
    ["muitas tentativas", 429, "throttled", MUITAS],
  ])("%s: texto próprio, nome mantido e sem recarregar", async (_caso, status, code, texto) => {
    const tela = await abrir({ criar: [responde(status, { code })] });

    await criar();

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    vemDepois(botao(), screen.getByRole("alert"));
    expect(campo()).toHaveValue("Escola nova");
    expect(botao()).toBeEnabled();
    expect(tela.cargas()).toBe(1);
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it.each<[string, Opcoes]>([
    ["500", { criar: [responde(500, { code: "internal_error" })] }],
    ["rede", { criar: [semRede] }],
    ["400 de outro tipo", { criar: [responde(400, { code: "parse_error" })] }],
    ["409 de outro tipo", { criar: [responde(409, { code: "conflict" })] }],
    ["429 sem código", { criar: [responde(429, {})] }],
    ["403 de CSRF", { criar: [responde(403, { code: "permission_denied" })] }],
    ["201 sem id", { criar: [responde(201, { name: "Escola nova" })] }],
    ["201 com id que não é UUID", { criar: [responde(201, { id: "../x" })] }],
    ["sem token", { csrf: responde(200, {}) }],
  ])("sem confirmação (%s): recarrega a lista, avisa e mantém o nome", async (_caso, opcoes) => {
    const tela = await abrir(opcoes);

    await criar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    vemDepois(botao(), screen.getByRole("alert"));
    expect(campo()).toHaveValue("Escola nova");
    expect(botao()).toBeEnabled();
    expect(tela.cargas()).toBe(2);
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it("sem resposta: desiste em 10 s, aborta o pedido e recarrega", async () => {
    const tela = await abrir({ criar: [preso] });
    await criar();

    await avancar(9_999);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(tela.cargas()).toBe(1);

    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(true);
    expect(tela.cargas()).toBe(2);
  });

  it("a comunidade criada sem resposta aparece na lista recarregada", async () => {
    const duas = responde(
      200,
      pagina([resumo(UUID_COMUNIDADE, "CS de sexta"), resumo(UUID_ESCOLA, "Escola nova")]),
    );
    await abrir({ criar: [semRede], listas: [uma, duas] });
    expect(screen.queryByRole("link", { name: "Escola nova" })).not.toBeInTheDocument();

    await criar();

    expect(screen.getByRole("link", { name: "Escola nova" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("lista que segue vazia: a frase de vazio e o aviso aparecem juntos", async () => {
    await abrir({ criar: [semRede], listas: [nenhuma] });

    await criar();

    expect(screen.getByText(VAZIO)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("a recarga falha: tentar de novo devolve o nome e o aviso", async () => {
    await abrir({ criar: [semRede], listas: [uma, responde(500, {}), uma] });

    await criar();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA_DA_LISTA);
    semFormulario();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await avancar();

    expect(campo()).toHaveValue("Escola nova");
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("o aviso some no envio seguinte", async () => {
    await abrir({ criar: [responde(409, { code: "community_limit_reached" }), preso] });
    await criar();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await clicar();

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each<[string, Opcoes]>([
    ["no POST", { criar: [responde(403, { code: "not_authenticated" })] }],
    ["no token", { csrf: responde(403, { code: "not_authenticated" }) }],
  ])("sessão expirada %s: o texto toma o lugar do formulário", async (_onde, opcoes) => {
    const tela = await abrir(opcoes);

    await criar();

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.getByRole("alert")).toHaveFocus();
    semFormulario();
    expect(tela.cargas()).toBe(1);
  });

  it.each<[string, boolean]>([
    ["o pedido rejeita no aborto", false],
    ["o 201 chega depois do aborto", true],
  ])("página restaurada com o envio em voo (%s): avisa em vez de calar", async (_caso, ignora) => {
    let responder: (resposta: Response) => void = () => undefined;
    const atrasada: Pedido = () =>
      new Promise<Response>((resolver) => {
        responder = resolver;
      });
    const tela = await abrir({ criar: [ignora ? atrasada : preso] });
    await criar();
    const evento = new Event("pageshow");
    Object.defineProperty(evento, "persisted", { value: true });

    await act(async () => {
      window.dispatchEvent(evento);
      await vi.advanceTimersByTimeAsync(0);
    });
    responder(respostaJson(201, resumo(UUID_ESCOLA, "Escola nova")));
    await avancar();

    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(campo()).toHaveValue("Escola nova");
    expect(botao()).toBeEnabled();
    expect(tela.cargas()).toBe(2);
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it("sair da tela com o pedido em voo aborta, e a resposta atrasada não navega", async () => {
    let responder: (resposta: Response) => void = () => undefined;
    // Ignora o aborto, como um 201 que já vinha a caminho.
    const atrasada: Pedido = () =>
      new Promise<Response>((resolver) => {
        responder = resolver;
      });
    const tela = await abrir({ criar: [atrasada] });
    await criar();
    const sinal = tela.posts()[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();
    expect(sinal?.aborted).toBe(true);
    responder(respostaJson(201, resumo(UUID_ESCOLA, "Escola nova")));
    await avancar();

    expect(tela.assign).not.toHaveBeenCalled();
  });
});

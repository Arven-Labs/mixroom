import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
  semPartidas,
} from "../../test/comunidades";
import {
  MEMBRO_3,
  UUID_COMUNIDADE,
  UUID_LOBBY_COM_LETRAS,
  lobby,
  respostaJson,
} from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const URL_CSRF = "/api/csrf/";
const URL_SAIDA = `/api/communities/${UUID_COMUNIDADE}/leave/`;
const TOKEN = "t".repeat(64);

const SAIR = "Sair da comunidade";
const CONFIRMAR = "Confirmar saída";
const CANCELAR = "Cancelar";
const ABRIR = "Abrir lobby";
const FRASE = "Para voltar, você vai precisar de um convite.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const MUITAS = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const FALHA_DA_PAGINA = "Não foi possível carregar a comunidade.";
const NAO_ENCONTRADA = "Comunidade não encontrada ou você não é membro.";

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

const semConteudo = () => new Response(null, { status: 204 });
const saiu: Pedido = () => Promise.resolve(semConteudo());
const semRede: Pedido = () => Promise.reject(new TypeError("Failed to fetch"));

/** Nunca responde; rejeita quando o sinal é abortado, como o `fetch` do navegador. */
const preso: Pedido = (init) =>
  new Promise<Response>((_resolver, rejeitar) => {
    init?.signal?.addEventListener("abort", () =>
      rejeitar(new DOMException("Aborted", "AbortError")),
    );
  });

/** Só responde quando o teste manda, e ignora o aborto. */
function atrasado() {
  let responder: (resposta: Response) => void = () => undefined;
  const promessa = new Promise<Response>((resolver) => {
    responder = resolver;
  });
  const pedido: Pedido = () => promessa;
  return { pedido, entregar: (resposta: Response) => responder(resposta) };
}

interface Opcoes {
  /** Um por envio, em ordem. */
  saidas?: Pedido[];
  csrf?: Pedido;
  abrir?: Pedido;
  /** Uma resposta por carga da página; a última se repete. */
  detalhes?: Pedido[];
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** `fetch` falso por método e URL; pedido não previsto é erro. */
async function abrir(opcoes: Opcoes = {}) {
  vi.useFakeTimers();
  const saidas = [...(opcoes.saidas ?? [])];
  const detalhes = [...(opcoes.detalhes ?? [responde(200, detalhe())])];

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const chave = `${init?.method ?? "GET"} ${String(entrada)}`;
    let pedido: Pedido | undefined;
    if (chave === `GET ${URL_DETALHE}`) {
      pedido = detalhes.length > 1 ? detalhes.shift() : detalhes[0];
    }
    if (chave === `GET ${URL_LOBBIES}`) pedido = responde(200, []);
    if (chave === `GET ${URL_PARTIDAS}`) return Promise.resolve(semPartidas());
    // Só a responsável pede os convites.
    if (chave === `GET /api/communities/${UUID_COMUNIDADE}/invites/`) pedido = responde(200, []);
    if (chave === `GET ${URL_CSRF}`) pedido = opcoes.csrf ?? responde(200, { token: TOKEN });
    if (chave === `POST ${URL_LOBBIES}`) pedido = opcoes.abrir;
    if (chave === `POST ${URL_SAIDA}`) pedido = saidas.shift();
    if (pedido === undefined) return Promise.reject(new Error(`pedido não previsto: ${chave}`));
    return pedido(init);
  });
  vi.stubGlobal("fetch", fetchFalso);

  const assign = vi.fn();
  const replace = vi.fn();
  vi.stubGlobal("location", { assign, replace });

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  return {
    ...tela,
    assign,
    replace,
    posts: () => fetchFalso.mock.calls.filter(([url]) => String(url) === URL_SAIDA),
    pedidos: () => fetchFalso.mock.calls.length,
  };
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });
const semBotao = (nome: string) => expect(screen.queryByRole("button", { name: nome })).toBeNull();

async function clicar(nome: string, detail = 1) {
  fireEvent.click(botao(nome), { detail });
  await avancar();
}

async function sair() {
  await clicar(SAIR);
  await clicar(CONFIRMAR);
}

async function esconder() {
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function mostrar(persisted: boolean) {
  const evento = new Event("pageshow");
  Object.defineProperty(evento, "persisted", { value: persisted });
  await act(async () => {
    window.dispatchEvent(evento);
    await vi.advanceTimersByTimeAsync(0);
  });
}

function vemDepois(antes: HTMLElement, depois: HTMLElement) {
  expect(antes.compareDocumentPosition(depois) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe("sair da comunidade: o botão", () => {
  it("o membro vê o botão no fim, abaixo de 'Membros'", async () => {
    await abrir();

    vemDepois(screen.getByRole("heading", { name: "Membros" }), botao(SAIR));
    vemDepois(screen.getByRole("list"), botao(SAIR));
    semBotao(CONFIRMAR);
    expect(screen.queryByText(FRASE)).toBeNull();
  });

  it("a responsável não vê o botão", async () => {
    await abrir({ detalhes: [responde(200, detalhe({ member_id: MEMBRO_3, role: "owner" }))] });

    expect(screen.getByRole("heading", { name: "Membros" })).toBeInTheDocument();
    semBotao(SAIR);
  });

  it.each<[string, Pedido, string]>([
    ["carregando", preso, "Carregando…"],
    ["não encontrada", responde(404, { code: "not_found" }), NAO_ENCONTRADA],
    ["falha", responde(500, {}), FALHA_DA_PAGINA],
  ])("não aparece com a página em '%s'", async (_estado, carga, texto) => {
    await abrir({ detalhes: [carga] });

    expect(screen.getByText(texto)).toBeInTheDocument();
    semBotao(SAIR);
  });

  it("o primeiro clique só mostra a frase, 'Confirmar saída' e 'Cancelar'", async () => {
    const tela = await abrir();
    const antes = tela.pedidos();

    await clicar(SAIR);

    vemDepois(screen.getByText(FRASE), botao(CONFIRMAR));
    expect(botao(CANCELAR)).toBeInTheDocument();
    semBotao(SAIR);
    expect(tela.pedidos()).toBe(antes);
  });

  it("'Cancelar' volta ao botão, sem pedido", async () => {
    const tela = await abrir();
    const antes = tela.pedidos();
    await clicar(SAIR);

    await clicar(CANCELAR);

    expect(botao(SAIR)).toBeEnabled();
    semBotao(CONFIRMAR);
    expect(screen.queryByText(FRASE)).toBeNull();
    expect(tela.pedidos()).toBe(antes);
  });

  it("abre com o foco na frase, descreve os botões e Cancelar devolve o foco ao botão", async () => {
    await abrir();

    await clicar(SAIR);

    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(FRASE);
    expect(botao(CANCELAR)).toHaveAccessibleDescription(FRASE);

    await clicar(CANCELAR);

    expect(botao(SAIR)).toHaveFocus();
  });

  it("Confirmar saída devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrir({ saidas: [preso] });

    await clicar(SAIR);
    await clicar(CONFIRMAR);

    expect(botao(SAIR)).toBeDisabled();
    expect(botao(SAIR).parentElement).toHaveFocus();
  });

  it("a falha depois de Confirmar saída deixa o foco no bloco de ações", async () => {
    await abrir({ saidas: [responde(500, { code: "internal_error" })] });

    await clicar(SAIR);
    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(SAIR)).toBeEnabled();
    expect(botao(SAIR).parentElement).toHaveFocus();
  });
});

describe("sair da comunidade: o envio", () => {
  it("POST sem corpo, com o token, e troca a página por 'Minhas comunidades'", async () => {
    const tela = await abrir({ saidas: [saiu] });

    await sair();

    expect(tela.posts()).toHaveLength(1);
    const init = tela.posts()[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(new Headers(init?.headers).has("Content-Type")).toBe(false);
    expect(tela.replace).toHaveBeenCalledExactlyOnceWith("/");
    expect(tela.assign).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("quem já não é membro (404 not_found) vai para 'Minhas comunidades'", async () => {
    const tela = await abrir({ saidas: [responde(404, { code: "not_found" })] });

    await sair();

    expect(tela.replace).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("em voo: a confirmação fecha, 'Sair' e 'Abrir lobby' ficam apagados", async () => {
    const tela = await abrir({ saidas: [preso] });
    expect(botao(ABRIR)).toBeEnabled();

    await sair();

    semBotao(CONFIRMAR);
    semBotao(CANCELAR);
    expect(botao(SAIR)).toBeDisabled();
    expect(botao(ABRIR)).toBeDisabled();
    expect(tela.posts()).toHaveLength(1);
  });

  it("o 2º clique de um clique duplo em 'Confirmar saída' não envia", async () => {
    const tela = await abrir({ saidas: [saiu] });
    await clicar(SAIR);

    await clicar(CONFIRMAR, 2);

    expect(botao(CONFIRMAR)).toBeInTheDocument();
    expect(tela.posts()).toHaveLength(0);
    expect(tela.replace).not.toHaveBeenCalled();
  });

  it("pelo teclado (detail 0) envia", async () => {
    const tela = await abrir({ saidas: [saiu] });
    await clicar(SAIR);

    await clicar(CONFIRMAR, 0);

    expect(tela.posts()).toHaveLength(1);
  });

  it.each<[string, Opcoes, string]>([
    ["500", { saidas: [responde(500, {})] }, FALHA],
    ["rede", { saidas: [semRede] }, FALHA],
    ["sem token", { csrf: responde(500, {}) }, FALHA],
    ["403 de CSRF", { saidas: [responde(403, { code: "permission_denied" })] }, FALHA],
    ["404 sem código", { saidas: [responde(404, {})] }, FALHA],
    ["409", { saidas: [responde(409, { code: "owner_cannot_leave" })] }, FALHA],
    ["200 com corpo", { saidas: [responde(200, {})] }, FALHA],
    ["429 sem código", { saidas: [responde(429, {})] }, FALHA],
    ["muitas tentativas", { saidas: [responde(429, { code: "throttled" })] }, MUITAS],
    ["sem sessão", { saidas: [responde(403, { code: "not_authenticated" })] }, SESSAO],
    ["sem sessão no token", { csrf: responde(403, { code: "not_authenticated" }) }, SESSAO],
  ])("recusa (%s): o texto abaixo do botão, e fica na página", async (_caso, opcoes, texto) => {
    const tela = await abrir(opcoes);

    await sair();

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    vemDepois(botao(SAIR), screen.getByRole("alert"));
    expect(botao(SAIR)).toBeEnabled();
    expect(botao(ABRIR)).toBeEnabled();
    expect(tela.replace).not.toHaveBeenCalled();
  });

  it("sem resposta: desiste em 10 s e avisa", async () => {
    await abrir({ saidas: [preso] });

    await sair();
    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(SAIR)).toBeEnabled();
  });

  it("o aviso some no envio seguinte", async () => {
    const tela = await abrir({ saidas: [responde(500, {}), preso] });
    await sair();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await sair();

    expect(tela.posts()).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("sair da comunidade: a página recarrega", () => {
  const jaAberto = () => respostaJson(409, { code: "lobby_already_open" });

  it("'Abrir lobby' recusado limpa o aviso antigo da saída", async () => {
    await abrir({ abrir: () => Promise.resolve(jaAberto()), saidas: [responde(500, {})] });
    await sair();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await clicar(ABRIR);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(botao(SAIR)).toBeEnabled();
  });
});

describe("sair da comunidade: com o lobby abrindo", () => {
  const jaAberto = () => respostaJson(409, { code: "lobby_already_open" });

  it("'Sair' espera a resposta de 'Abrir lobby' e volta quando ela chega", async () => {
    const lobby = atrasado();
    await abrir({ abrir: lobby.pedido });
    expect(botao(SAIR)).toBeEnabled();

    await clicar(ABRIR);
    expect(botao(SAIR)).toBeDisabled();
    lobby.entregar(respostaJson(500, {}));
    await avancar();

    expect(botao(SAIR)).toBeEnabled();
  });

  it("com a confirmação já aberta, 'Confirmar saída' espera e 'Cancelar' não", async () => {
    const tela = await abrir({ abrir: preso, saidas: [saiu] });
    await clicar(SAIR);
    expect(botao(CONFIRMAR)).toBeEnabled();

    await clicar(ABRIR);
    expect(botao(CONFIRMAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeEnabled();
    await clicar(CONFIRMAR);

    expect(tela.posts()).toHaveLength(0);
  });

  it("Cancelar com o gatilho bloqueado fica no bloco de ações", async () => {
    await abrir({ abrir: preso, saidas: [saiu] });
    await clicar(SAIR);
    await clicar(ABRIR);
    expect(botao(CONFIRMAR)).toBeDisabled();

    await clicar(CANCELAR);

    expect(botao(SAIR)).toBeDisabled();
    expect(botao(SAIR).parentElement).toHaveFocus();
  });

  const criado = responde(201, lobby({ id: UUID_LOBBY_COM_LETRAS }));

  it("com o lobby criado, a saída segue apagada enquanto a página dele carrega", async () => {
    const tela = await abrir({ abrir: criado, saidas: [saiu] });
    await clicar(SAIR);

    await clicar(ABRIR);
    expect(tela.assign).toHaveBeenCalledExactlyOnceWith(`/lobbies/${UUID_LOBBY_COM_LETRAS}`);
    expect(botao(CONFIRMAR)).toBeDisabled();
    await clicar(CONFIRMAR);
    await clicar(CANCELAR);

    expect(botao(SAIR)).toBeDisabled();
    expect(tela.posts()).toHaveLength(0);
  });

  it("restaurada pelo 'voltar' depois de o lobby abrir, 'Sair' acende", async () => {
    await abrir({ abrir: criado });
    await clicar(ABRIR);
    expect(botao(SAIR)).toBeDisabled();

    await esconder();
    await mostrar(true);

    expect(botao(SAIR)).toBeEnabled();
  });

  it("a recarga depois da recusa não deixa 'Sair' preso", async () => {
    await abrir({ abrir: () => Promise.resolve(jaAberto()) });

    await clicar(ABRIR);

    expect(botao(SAIR)).toBeEnabled();
  });

  it("a recarga em falha no meio não deixa 'Sair' preso depois de 'Tentar de novo'", async () => {
    await abrir({
      abrir: () => Promise.resolve(jaAberto()),
      detalhes: [responde(200, detalhe()), responde(500, {}), responde(200, detalhe())],
    });
    await clicar(ABRIR);
    expect(screen.getByText(FALHA_DA_PAGINA)).toBeInTheDocument();

    await clicar("Tentar de novo");

    expect(botao(SAIR)).toBeEnabled();
  });

  it("abrir a confirmação limpa o aviso antigo", async () => {
    await abrir({ saidas: [responde(500, {})] });
    await sair();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await clicar(SAIR);

    expect(screen.getByText(FRASE)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("sair da comunidade: fora da página", () => {
  it("sair da tela com o envio em voo aborta, e a resposta atrasada não navega", async () => {
    const saida = atrasado();
    const tela = await abrir({ saidas: [saida.pedido] });
    await sair();
    const sinal = tela.posts()[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();
    saida.entregar(semConteudo());
    await avancar();

    expect(sinal?.aborted).toBe(true);
    expect(tela.replace).not.toHaveBeenCalled();
  });

  it("sair da página aborta o envio; restaurada, avisa e não navega", async () => {
    const saida = atrasado();
    const tela = await abrir({ saidas: [saida.pedido] });
    await sair();

    await esconder();
    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(true);
    saida.entregar(semConteudo());
    await avancar();
    await mostrar(true);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(SAIR)).toBeEnabled();
    expect(botao(ABRIR)).toBeEnabled();
    expect(tela.replace).not.toHaveBeenCalled();
  });

  it("restaurada depois de a saída valer, mostra 'não encontrada'", async () => {
    await abrir({
      saidas: [preso],
      detalhes: [responde(200, detalhe()), responde(404, { code: "not_found" })],
    });
    await sair();

    await esconder();
    await mostrar(true);

    expect(screen.getByRole("alert")).toHaveTextContent(NAO_ENCONTRADA);
    semBotao(SAIR);
  });

  it("sair da página apaga o aviso antigo, e a restaurada não o traz de volta", async () => {
    await abrir({ saidas: [responde(429, { code: "throttled" })] });
    await sair();
    expect(screen.getByRole("alert")).toHaveTextContent(MUITAS);

    await esconder();
    expect(screen.queryByRole("alert")).toBeNull();
    await mostrar(true);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(botao(SAIR)).toBeEnabled();
  });

  it("carga normal (persisted falso) não interrompe nem avisa", async () => {
    const tela = await abrir({ saidas: [preso] });
    await sair();

    await mostrar(false);

    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(botao(SAIR)).toBeDisabled();
  });
});

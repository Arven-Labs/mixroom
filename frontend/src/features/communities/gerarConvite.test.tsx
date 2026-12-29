import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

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
import { MEMBRO_1, MEMBRO_3, UUID_COMUNIDADE, lobby, respostaJson } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";
import { DIAS_DO_CONVITE, MAX_CONVITES_ATIVOS, USOS_DO_CONVITE } from "./limites";

const URL_CSRF = "/api/csrf/";
const URL_CONVITES = `/api/communities/${UUID_COMUNIDADE}/invites/`;
const TOKEN = "t".repeat(64);
const CODIGO = "Abc123_-".padEnd(22, "x");
const OUTRO_CODIGO = "Zyx987-_".padEnd(22, "y");
const ID_DO_CODIGO = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_DO_OUTRO = "bbbbbbbb-2222-4222-8222-222222222222";

const GERAR = "Gerar convite";
const COPIAR = "Copiar código";
const CAMPO = "Código do convite";
const PRAZO =
  "Copie agora: o código não aparece de novo. Vale por 7 dias, para até 10 pessoas. Quem tiver o código pode entrar.";
const NO_LIMITE =
  "Já há 10 convites ativos. Revogue um ou espere um deles vencer ou esgotar.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const MUITAS = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const COPIADO = "Código copiado.";
const NAO_COPIOU = "Não foi possível copiar. Selecione o código e copie à mão.";
const NAO_ENCONTRADA = "Comunidade não encontrada ou você não é membro.";
const FALHA_DA_PAGINA = "Não foi possível carregar a comunidade.";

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

/** Só responde quando o teste manda, e ignora o aborto. */
function atrasado() {
  let responder: (resposta: Response) => void = () => undefined;
  const pedido: Pedido = () =>
    new Promise<Response>((resolver) => {
      responder = resolver;
    });
  return { pedido, entregar: (resposta: Response) => responder(resposta) };
}

const gerado = (codigo: string) =>
  responde(201, {
    id: codigo === CODIGO ? ID_DO_CODIGO : ID_DO_OUTRO,
    uses: 0,
    max_uses: 10,
    invite_code: codigo,
  });

const DONA = responde(
  200,
  detalhe({
    role: "owner",
    members: [
      { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-01T00:00:00Z" },
      { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
    ],
  }),
);
const MEMBRO = responde(200, detalhe());

interface Opcoes {
  /** Um por pedido de convite, em ordem. */
  convites?: Pedido[];
  /** Uma resposta por carga da comunidade; a última se repete. */
  cargas?: Pedido[];
  csrf?: Pedido;
  abrirLobby?: Pedido;
  /** Os lobbies abertos a cada carga; a última lista se repete. */
  lobbies?: unknown[][];
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** `fetch` falso por método e URL; pedido não previsto é erro. */
async function abrir(opcoes: Opcoes = {}) {
  vi.useFakeTimers();
  const convites = [...(opcoes.convites ?? [])];
  const cargas = [...(opcoes.cargas ?? [DONA])];

  const lobbies = [...(opcoes.lobbies ?? [[]])];

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    const metodo = init?.method;
    const inesperado = () => Promise.reject(new Error(`pedido não previsto: ${metodo} ${url}`));
    if (url === URL_DETALHE) {
      const carga = cargas.length > 1 ? cargas.shift() : cargas[0];
      return carga ? carga(init) : inesperado();
    }
    if (url === URL_PARTIDAS) return Promise.resolve(semPartidas());
    if (url === URL_BANIDOS) return Promise.resolve(semBanidos());
    if (url === URL_LOBBIES && metodo === "GET") {
      const abertos = lobbies.length > 1 ? lobbies.shift() : lobbies[0];
      return Promise.resolve(respostaJson(200, abertos));
    }
    if (url === URL_LOBBIES) return opcoes.abrirLobby?.(init) ?? inesperado();
    if (url === URL_CSRF) return (opcoes.csrf ?? responde(200, { token: TOKEN }))(init);
    if (url === URL_CONVITES && metodo === "POST") return convites.shift()?.(init) ?? inesperado();
    // Os dois convites seguem ativos: a tela apaga o código que a lista não tiver.
    if (url === URL_CONVITES && metodo === "GET") {
      const ativos = [ID_DO_CODIGO, ID_DO_OUTRO].map((id) => ({
        id,
        expires_at: "2027-01-03T12:00:00Z",
        max_uses: 10,
        uses: 0,
      }));
      return Promise.resolve(respostaJson(200, ativos));
    }
    return inesperado();
  });
  vi.stubGlobal("fetch", fetchFalso);

  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  return {
    ...tela,
    fetchFalso,
    assign,
    posts: () =>
      fetchFalso.mock.calls.filter(
        ([url, init]) => String(url) === URL_CONVITES && init?.method === "POST",
      ),
    cargas: () => fetchFalso.mock.calls.filter(([url]) => String(url) === URL_DETALHE).length,
  };
}

const botaoGerar = () => screen.getByRole("button", { name: GERAR });
const campo = () => screen.getByRole("textbox", { name: CAMPO });
const semCampo = () => expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();

async function clicar(nome: string) {
  fireEvent.click(screen.getByRole("button", { name: nome }));
  await avancar();
}

const gerar = () => clicar(GERAR);
const copiar = () => clicar(COPIAR);

async function voltar(persisted: boolean) {
  const evento = new Event("pageshow");
  Object.defineProperty(evento, "persisted", { value: persisted });
  await act(async () => {
    window.dispatchEvent(evento);
    await vi.advanceTimersByTimeAsync(0);
  });
}

function areaDeTransferencia(writeText: ((texto: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: writeText === undefined ? undefined : { writeText },
  });
}

function vemDepois(antes: HTMLElement, depois: HTMLElement) {
  expect(antes.compareDocumentPosition(depois) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe("limites do contrato", () => {
  const regras = readFileSync(resolve(cwd(), "../backend/apps/communities/rules.py"), "utf8");
  const valor = (nome: string) => Number(new RegExp(`^${nome} = (\\d+)$`, "m").exec(regras)?.[1]);

  it.each<[string, number]>([
    ["MAX_ACTIVE_INVITES", MAX_CONVITES_ATIVOS],
    ["DEFAULT_INVITE_DAYS", DIAS_DO_CONVITE],
    ["DEFAULT_INVITE_USES", USOS_DO_CONVITE],
  ])("%s é o do backend", (nome, constante) => {
    expect(constante).toBe(valor(nome));
  });
});

describe("gerar convite: quem vê", () => {
  it("a responsável vê o botão entre o lobby e os membros, sem código", async () => {
    await abrir();

    vemDepois(screen.getByRole("button", { name: "Abrir lobby" }), botaoGerar());
    vemDepois(botaoGerar(), screen.getByRole("heading", { name: "Membros" }));
    semCampo();
    expect(screen.queryByRole("button", { name: COPIAR })).toBeNull();
  });

  it("a responsável também vê o botão com um lobby aberto", async () => {
    await abrir({ lobbies: [[lobby()]] });

    vemDepois(screen.getByRole("link", { name: "Ver lobby aberto" }), botaoGerar());
  });

  it("membro comum não vê o botão", async () => {
    await abrir({ cargas: [MEMBRO] });

    expect(screen.getByRole("heading", { name: "Membros" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: GERAR })).toBeNull();
  });
});

describe("gerar convite: o envio", () => {
  it("pede o token, faz um POST com usos e prazo e mostra o código", async () => {
    const tela = await abrir({ convites: [gerado(CODIGO)] });

    await gerar();

    expect(tela.posts()).toHaveLength(1);
    const init = tela.posts()[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ max_uses: 10, expires_in_days: 7 });
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(campo()).toHaveValue(CODIGO);
    expect(campo()).toHaveAttribute("readonly");
    expect(screen.getByText(PRAZO)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(botaoGerar()).toBeEnabled();
    expect(tela.assign).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("com o pedido em voo: botão apagado e um só POST", async () => {
    const tela = await abrir({ convites: [preso] });

    await gerar();
    expect(botaoGerar()).toBeDisabled();
    await gerar();

    expect(tela.posts()).toHaveLength(1);
  });

  it.each<[string, Opcoes, string]>([
    ["limite", { convites: [responde(409, { code: "invite_limit_reached" })] }, NO_LIMITE],
    ["muitas tentativas", { convites: [responde(429, { code: "throttled" })] }, MUITAS],
    ["sem sessão", { convites: [responde(403, { code: "not_authenticated" })] }, SESSAO],
    ["sem sessão no token", { csrf: responde(403, { code: "not_authenticated" }) }, SESSAO],
    ["500", { convites: [responde(500, {})] }, FALHA],
    ["rede", { convites: [semRede] }, FALHA],
    ["403 de CSRF", { convites: [responde(403, { code: "permission_denied" })] }, FALHA],
    ["409 de outro tipo", { convites: [responde(409, { code: "outro" })] }, FALHA],
    ["429 sem código", { convites: [responde(429, {})] }, FALHA],
    ["404 sem código", { convites: [responde(404, {})] }, FALHA],
    ["201 sem código", { convites: [responde(201, {})] }, FALHA],
    ["código curto", { convites: [gerado("a".repeat(21))] }, FALHA],
    ["código longo", { convites: [gerado("a".repeat(23))] }, FALHA],
    ["código com espaço", { convites: [gerado(`${"a".repeat(21)} `)] }, FALHA],
    ["código que não é texto", { convites: [responde(201, { invite_code: 1 })] }, FALHA],
    ["código com +", { convites: [gerado(`${"a".repeat(21)}+`)] }, FALHA],
    ["sem token", { csrf: responde(500, {}) }, FALHA],
  ])("falha (%s): o texto próprio abaixo do botão e nenhum código", async (_caso, opcoes, texto) => {
    const tela = await abrir(opcoes);

    await gerar();

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    vemDepois(botaoGerar(), screen.getByRole("alert"));
    expect(botaoGerar()).toBeEnabled();
    semCampo();
    expect(tela.cargas()).toBe(1);
  });

  it("sem resposta: desiste em 10 s e avisa", async () => {
    await abrir({ convites: [preso] });

    await gerar();
    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botaoGerar()).toBeEnabled();
  });

  it("404 not_found recarrega a página", async () => {
    const tela = await abrir({
      convites: [responde(404, { code: "not_found" })],
      cargas: [DONA, responde(404, { code: "not_found" })],
    });

    await gerar();

    expect(screen.getByText(NAO_ENCONTRADA)).toBeInTheDocument();
    expect(tela.cargas()).toBe(2);
  });

  it("404 com a comunidade ainda lá: recarrega e o botão volta", async () => {
    const tela = await abrir({ convites: [responde(404, { code: "not_found" })] });

    await gerar();

    expect(tela.cargas()).toBe(2);
    expect(botaoGerar()).toBeEnabled();
  });

  // `detail` é 1 num clique de mouse ou toque e 0 pelo teclado (o `fireEvent` sem opções).
  it("um clique de mouse gera o convite", async () => {
    await abrir({ convites: [gerado(CODIGO)] });

    fireEvent.click(botaoGerar(), { detail: 1 });
    await avancar();

    expect(campo()).toHaveValue(CODIGO);
  });

  it.each([2, 3])("o clique %iº de uma sequência rápida não gera outro", async (detail) => {
    const tela = await abrir({ convites: [gerado(CODIGO), gerado(OUTRO_CODIGO)] });
    await gerar();

    fireEvent.click(botaoGerar(), { detail });
    await avancar();

    expect(tela.posts()).toHaveLength(1);
    expect(campo()).toHaveValue(CODIGO);
  });

  it("gerar outro troca o código só quando o novo chega", async () => {
    const segundo = atrasado();
    await abrir({ convites: [gerado(CODIGO), segundo.pedido] });
    await gerar();

    await gerar();
    expect(campo()).toHaveValue(CODIGO);
    segundo.entregar(respostaJson(201, { invite_code: OUTRO_CODIGO }));
    await avancar();

    expect(campo()).toHaveValue(OUTRO_CODIGO);
  });

  it.each<[string, Pedido, string]>([
    ["sem sessão", responde(403, { code: "not_authenticated" }), SESSAO],
    ["limite", responde(409, { code: "invite_limit_reached" }), NO_LIMITE],
    ["muitas tentativas", responde(429, { code: "throttled" }), MUITAS],
    ["500", responde(500, {}), FALHA],
  ])("o segundo falha (%s): o código anterior continua", async (_caso, falha, texto) => {
    await abrir({ convites: [gerado(CODIGO), falha] });
    await gerar();

    await gerar();

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    expect(campo()).toHaveValue(CODIGO);
    vemDepois(screen.getByRole("button", { name: COPIAR }), screen.getByRole("alert"));
    expect(botaoGerar()).toBeEnabled();
  });

  it("o aviso some no envio seguinte", async () => {
    await abrir({ convites: [responde(500, {}), preso] });
    await gerar();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await gerar();

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sair da tela com o pedido em voo aborta", async () => {
    const tela = await abrir({ convites: [preso] });
    await gerar();
    const sinal = tela.posts()[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });
});

describe("gerar convite: copiar", () => {
  async function comCodigo(convites: Pedido[] = [gerado(CODIGO)]) {
    await abrir({ convites });
    await gerar();
  }

  it("o campo seleciona o código ao receber o foco, sem histórico do navegador", async () => {
    await comCodigo();
    const elemento = campo() as HTMLInputElement;
    expect(elemento).toHaveAttribute("autocomplete", "off");

    fireEvent.focus(elemento);

    expect([elemento.selectionStart, elemento.selectionEnd]).toEqual([0, CODIGO.length]);
  });

  it("copia o código e confirma", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    areaDeTransferencia(writeText);
    await comCodigo();

    await copiar();

    expect(writeText).toHaveBeenCalledExactlyOnceWith(CODIGO);
    expect(screen.getByRole("status")).toHaveTextContent(COPIADO);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each<[string, (() => Promise<void>) | undefined]>([
    ["o navegador recusa", () => Promise.reject(new Error("negado"))],
    ["não há área de transferência", undefined],
  ])("%s: diz para copiar à mão, e o código fica", async (_caso, writeText) => {
    areaDeTransferencia(writeText);
    await comCodigo();

    await copiar();

    expect(screen.getByRole("alert")).toHaveTextContent(NAO_COPIOU);
    expect(screen.queryByText(COPIADO)).toBeNull();
    expect(campo()).toHaveValue(CODIGO);
  });

  it("gerar outro código apaga o 'copiado'", async () => {
    areaDeTransferencia(() => Promise.resolve());
    await comCodigo([gerado(CODIGO), gerado(OUTRO_CODIGO)]);
    await copiar();
    expect(screen.getByText(COPIADO)).toBeInTheDocument();

    await gerar();

    expect(campo()).toHaveValue(OUTRO_CODIGO);
    expect(screen.queryByText(COPIADO)).toBeNull();
  });

  it("cópia que termina depois de outro código não diz 'copiado' sobre o novo", async () => {
    let concluir: () => void = () => undefined;
    areaDeTransferencia(
      () =>
        new Promise<void>((resolver) => {
          concluir = resolver;
        }),
    );
    await comCodigo([gerado(CODIGO), gerado(OUTRO_CODIGO)]);
    await copiar();
    await gerar();
    expect(campo()).toHaveValue(OUTRO_CODIGO);

    concluir();
    await avancar();

    expect(screen.queryByText(COPIADO)).toBeNull();
  });
});

describe("gerar convite: recarga e volta", () => {
  const jaAberto = responde(409, { code: "lobby_already_open" });

  it("o código continua quando 'Abrir lobby' recarrega a página", async () => {
    const tela = await abrir({
      convites: [gerado(CODIGO)],
      abrirLobby: jaAberto,
      lobbies: [[], [lobby()]],
    });
    await gerar();
    expect(campo()).toHaveValue(CODIGO);

    await clicar("Abrir lobby");

    expect(tela.cargas()).toBe(2);
    expect(screen.getByRole("link", { name: "Ver lobby aberto" })).toBeInTheDocument();
    expect(campo()).toHaveValue(CODIGO);
  });

  it("a recarga apaga o aviso do envio anterior", async () => {
    const tela = await abrir({ convites: [responde(500, {})], abrirLobby: jaAberto });
    await gerar();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await clicar("Abrir lobby");

    expect(tela.cargas()).toBe(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("o envio que falha com a página em erro avisa depois de 'Tentar de novo'", async () => {
    const convite = atrasado();
    await abrir({
      convites: [convite.pedido],
      abrirLobby: jaAberto,
      cargas: [DONA, responde(500, {}), DONA],
    });
    await gerar();
    await clicar("Abrir lobby");
    convite.entregar(respostaJson(500, {}));
    await avancar();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA_DA_PAGINA);

    await clicar("Tentar de novo");

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("a recarga que não responde desiste em 10 s, e 'Tentar de novo' devolve o código", async () => {
    await abrir({
      convites: [gerado(CODIGO)],
      abrirLobby: jaAberto,
      cargas: [DONA, preso, DONA],
    });
    await gerar();
    await clicar("Abrir lobby");
    await avancar(10_000);
    expect(screen.getByText(FALHA_DA_PAGINA)).toBeInTheDocument();

    await clicar("Tentar de novo");

    expect(campo()).toHaveValue(CODIGO);
  });

  it("ao sair da página o código some na hora, antes de o navegador guardá-la", async () => {
    const tela = await abrir({ convites: [gerado(CODIGO), preso] });
    await gerar();
    await gerar();
    expect(campo()).toHaveValue(CODIGO);

    window.dispatchEvent(new Event("pagehide"));

    semCampo();
    expect(tela.posts()[1]?.[1]?.signal?.aborted).toBe(true);
    await avancar();
  });

  it("o 'voltar' apaga também o aviso", async () => {
    await abrir({ convites: [responde(500, {})] });
    await gerar();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await voltar(true);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a recarga falha e 'Tentar de novo' devolve o código", async () => {
    await abrir({
      convites: [gerado(CODIGO)],
      abrirLobby: jaAberto,
      cargas: [DONA, responde(500, {}), DONA],
    });
    await gerar();
    await clicar("Abrir lobby");
    expect(screen.getByText(FALHA_DA_PAGINA)).toBeInTheDocument();
    semCampo();

    await clicar("Tentar de novo");

    expect(campo()).toHaveValue(CODIGO);
  });

  it("recarga com o pedido em voo: não aborta, e o código aparece quando chega", async () => {
    const convite = atrasado();
    const tela = await abrir({ convites: [convite.pedido], abrirLobby: jaAberto });
    await gerar();
    await clicar("Abrir lobby");
    expect(tela.cargas()).toBe(2);
    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(false);
    expect(botaoGerar()).toBeDisabled();

    convite.entregar(respostaJson(201, { invite_code: CODIGO }));
    await avancar();

    expect(campo()).toHaveValue(CODIGO);
  });

  it.each<[boolean, number]>([
    [true, 2],
    [false, 1],
  ])("'voltar' do navegador (persisted %s): %i carga(s)", async (persisted, cargas) => {
    const tela = await abrir({ convites: [gerado(CODIGO)] });
    await gerar();
    expect(campo()).toHaveValue(CODIGO);

    await voltar(persisted);

    expect(tela.cargas()).toBe(cargas);
    expect(screen.queryByRole("textbox", { name: CAMPO }) === null).toBe(persisted);
    expect(botaoGerar()).toBeEnabled();
  });

  it.each<[string, boolean]>([
    ["o pedido rejeita no aborto", false],
    ["o 201 chega depois do aborto", true],
  ])("'voltar' com o pedido em voo (%s): aborta e não mostra código", async (_caso, ignora) => {
    const convite = atrasado();
    const tela = await abrir({ convites: [ignora ? convite.pedido : preso] });
    await gerar();

    await voltar(true);
    convite.entregar(respostaJson(201, { invite_code: CODIGO }));
    await avancar();

    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(true);
    expect(botaoGerar()).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    semCampo();
  });
});

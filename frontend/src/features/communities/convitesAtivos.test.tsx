import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
import {
  MEMBRO_1,
  MEMBRO_3,
  UUID_COMUNIDADE,
  UUID_LOBBY_COM_LETRAS,
  lobby,
  respostaJson,
} from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const URL_CSRF = "/api/csrf/";
const URL_CONVITES = `/api/communities/${UUID_COMUNIDADE}/invites/`;
const TOKEN = "t".repeat(64);
const ID_A = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_B = "bbbbbbbb-2222-4222-8222-222222222222";
const ID_C = "cccccccc-3333-4333-8333-333333333333";
const CODIGO = "Abc123_-".padEnd(22, "x");
const OUTRO_CODIGO = "Zyx987-_".padEnd(22, "y");
const urlDe = (id: string) => `${URL_CONVITES}${id}/`;

const TITULO = "Convites ativos";
const VAZIA = "Nenhum convite ativo.";
const REVOGAR = "Revogar";
const CONFIRMAR = "Confirmar revogação";
const CANCELAR = "Cancelar";
const GERAR = "Gerar convite";
const ABRIR = "Abrir lobby";
const CAMPO = "Código do convite";
const MARCA = "Este é o código acima";
const FRASE = "O código deixa de valer. Quem já entrou continua.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const FALHA_DA_LISTA = "Não foi possível carregar os convites.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const NO_LIMITE =
  "Já há 10 convites ativos. Revogue um ou espere um deles vencer ou esgotar.";
const NAO_ENCONTRADA = "Comunidade não encontrada ou você não é membro.";

// 17:05 UTC é 14:05 em São Paulo; 02:30 UTC do dia 4 ainda é o dia 3 lá.
const A = { id: ID_A, expires_at: "2027-01-03T17:05:00Z", max_uses: 10, uses: 2 };
const B = { id: ID_B, expires_at: "2027-01-04T02:30:00.123456Z", max_uses: 1, uses: 0 };
const C = { id: ID_C, expires_at: "2027-01-05T12:00:00Z", max_uses: 10, uses: 0 };
const LINHA_A = "2 de 10 usos · vence em 03/01 às 14:05";
const LINHA_B = "0 de 1 uso · vence em 03/01 às 23:30";
const LINHA_C = "0 de 10 usos · vence em 05/01 às 09:00";

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

const semConteudo = () => new Response(null, { status: 204 });
const revogado: Pedido = () => Promise.resolve(semConteudo());
const semRede: Pedido = () => Promise.reject(new TypeError("Failed to fetch"));
const lista = (...convites: unknown[]) => responde(200, convites);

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

const gerado = (id: string | undefined, codigo: string) =>
  responde(201, { id, uses: 0, max_uses: 10, invite_code: codigo });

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

interface Opcoes {
  /** Uma resposta por busca da lista; a última se repete. */
  listas?: Pedido[];
  /** Um por revogação, em ordem. */
  revogacoes?: Pedido[];
  geracoes?: Pedido[];
  cargas?: Pedido[];
  csrf?: Pedido;
  abrirLobby?: Pedido;
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** `fetch` falso por método e URL; pedido não previsto é erro. */
async function abrir(opcoes: Opcoes = {}) {
  vi.useFakeTimers();
  vi.stubEnv("TZ", "America/Sao_Paulo");
  const listas = [...(opcoes.listas ?? [lista(A, B)])];
  const revogacoes = [...(opcoes.revogacoes ?? [])];
  const geracoes = [...(opcoes.geracoes ?? [])];
  const cargas = [...(opcoes.cargas ?? [DONA])];
  const daVez = (fila: Pedido[]) => (fila.length > 1 ? fila.shift() : fila[0]);

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    const metodo = init?.method ?? "GET";
    let pedido: Pedido | undefined;
    if (url === URL_PARTIDAS) return Promise.resolve(semPartidas());
    if (url === URL_BANIDOS) return Promise.resolve(semBanidos());
    if (url === URL_DETALHE) pedido = daVez(cargas);
    else if (url === URL_LOBBIES) pedido = metodo === "GET" ? lista() : opcoes.abrirLobby;
    else if (url === URL_CSRF) pedido = opcoes.csrf ?? responde(200, { token: TOKEN });
    else if (url === URL_CONVITES) pedido = metodo === "GET" ? daVez(listas) : geracoes.shift();
    else if (metodo === "DELETE" && url.startsWith(URL_CONVITES)) pedido = revogacoes.shift();
    if (pedido === undefined) {
      return Promise.reject(new Error(`pedido não previsto: ${metodo} ${url}`));
    }
    return pedido(init);
  });
  vi.stubGlobal("fetch", fetchFalso);

  const assign = vi.fn();
  vi.stubGlobal("location", { assign });

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  const chamadas = (metodo: string) =>
    fetchFalso.mock.calls.filter(
      ([url, init]) =>
        String(url).startsWith(URL_CONVITES) && (init?.method ?? "GET") === metodo,
    );
  return {
    ...tela,
    assign,
    deletes: () => chamadas("DELETE"),
    buscas: () => chamadas("GET").length,
    cargas: () => fetchFalso.mock.calls.filter(([url]) => String(url) === URL_DETALHE).length,
  };
}

const secao = () => screen.getByRole("region", { name: TITULO });
const linhas = () => within(secao()).queryAllByRole("listitem");
const linha = (texto: string) => {
  const achada = linhas().find((item) => item.textContent.includes(texto));
  if (achada === undefined) throw new Error(`linha não encontrada: ${texto}`);
  return achada;
};
const botao = (nome: string) => screen.getByRole("button", { name: nome });
const botoes = (nome: string) => screen.queryAllByRole("button", { name: nome });
const campo = () => screen.getByRole("textbox", { name: CAMPO });
const semCampo = () => expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();

async function clicar(nome: string, detail = 0) {
  fireEvent.click(botao(nome), { detail });
  await avancar();
}

async function abrirConfirmacao(texto: string) {
  fireEvent.click(within(linha(texto)).getByRole("button", { name: REVOGAR }));
  await avancar();
}

async function revogar(texto: string) {
  await abrirConfirmacao(texto);
  await clicar(CONFIRMAR, 1);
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

describe("convites ativos: quem vê", () => {
  it("a responsável vê a seção entre 'Gerar convite' e 'Membros'", async () => {
    await abrir();

    vemDepois(botao(GERAR), secao());
    vemDepois(secao(), screen.getByRole("heading", { name: "Membros" }));
    expect(within(secao()).getByRole("heading", { name: TITULO })).toBeInTheDocument();
  });

  it("membro comum não vê a seção nem pede a lista", async () => {
    const tela = await abrir({ cargas: [responde(200, detalhe())] });

    expect(screen.getByRole("heading", { name: "Membros" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: TITULO })).toBeNull();
    expect(tela.buscas()).toBe(0);
  });
});

describe("convites ativos: a lista", () => {
  it("mostra usos e prazo na hora local, na ordem do servidor", async () => {
    const tela = await abrir();

    expect(linhas()).toHaveLength(2);
    expect(linhas()[0]).toHaveTextContent(LINHA_A);
    expect(linhas()[1]).toHaveTextContent(LINHA_B);
    expect(tela.buscas()).toBe(1);
    expect(screen.queryByText(MARCA)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cada 'Revogar' é descrito pelo texto da sua linha", async () => {
    await abrir();

    expect(botoes(REVOGAR)).toHaveLength(2);
    expect(botoes(REVOGAR)[0]).toHaveAccessibleDescription(LINHA_A);
    expect(botoes(REVOGAR)[1]).toHaveAccessibleDescription(LINHA_B);
  });

  it("sem convites, diz que não há", async () => {
    await abrir({ listas: [lista()] });

    expect(within(secao()).getByText(VAZIA)).toBeInTheDocument();
    expect(linhas()).toHaveLength(0);
  });

  it("carregando", async () => {
    await abrir({ listas: [preso] });

    expect(within(secao()).getByText("Carregando…")).toBeInTheDocument();
    expect(screen.queryByText(VAZIA)).toBeNull();
  });

  it.each<[string, Pedido]>([
    ["500", responde(500, [])],
    ["rede", semRede],
    ["403", responde(403, { code: "permission_denied" })],
    ["404", responde(404, { code: "not_found" })],
    ["corpo que não é lista", responde(200, {})],
    ["item nulo", lista(null)],
    ["id que não é UUID", lista({ ...A, id: "../x" })],
    ["data ilegível", lista({ ...A, expires_at: "amanhã" })],
    ["usos que não é inteiro", lista({ ...A, uses: "2" })],
    ["máximo que não é inteiro", lista({ ...A, max_uses: 1.5 })],
  ])("falha na busca (%s): o texto e 'Tentar de novo'", async (_caso, resposta) => {
    await abrir({ listas: [resposta] });

    expect(within(secao()).getByRole("alert")).toHaveTextContent(FALHA_DA_LISTA);
    expect(linhas()).toHaveLength(0);
    expect(screen.queryByText(VAZIA)).toBeNull();
  });

  it("sem sessão, o texto de sempre", async () => {
    await abrir({ listas: [responde(403, { code: "not_authenticated" })] });

    expect(within(secao()).getByRole("alert")).toHaveTextContent(SESSAO);
  });

  it("sem resposta, desiste em 10 s", async () => {
    await abrir({ listas: [preso] });

    await avancar(10_000);

    expect(within(secao()).getByRole("alert")).toHaveTextContent(FALHA_DA_LISTA);
  });

  it("'Tentar de novo' refaz só a lista", async () => {
    const tela = await abrir({ listas: [responde(500, {}), lista(A)] });

    await clicar("Tentar de novo");

    expect(linhas()).toHaveLength(1);
    expect(tela.buscas()).toBe(2);
    expect(tela.cargas()).toBe(1);
  });
});

describe("convites ativos: depois de gerar", () => {
  it("busca de novo e marca a linha do código que está na tela", async () => {
    const tela = await abrir({
      listas: [lista(A), lista(A, C)],
      geracoes: [gerado(ID_C, CODIGO)],
    });

    await clicar(GERAR);

    expect(tela.buscas()).toBe(2);
    expect(tela.cargas()).toBe(1);
    expect(within(linha(LINHA_C)).getByText(MARCA)).toBeInTheDocument();
    expect(within(linha(LINHA_A)).queryByText(MARCA)).toBeNull();
  });

  it("201 sem id: o código aparece, sem marca", async () => {
    await abrir({ listas: [lista(A), lista(A, C)], geracoes: [gerado(undefined, CODIGO)] });

    await clicar(GERAR);

    expect(campo()).toHaveValue(CODIGO);
    expect(linhas()).toHaveLength(2);
    expect(screen.queryByText(MARCA)).toBeNull();
  });

  it.each<[string, Pedido, number]>([
    ["500", responde(500, {}), 2],
    ["limite", responde(409, { code: "invite_limit_reached" }), 2],
    ["sem sessão", responde(403, { code: "not_authenticated" }), 1],
  ])("geração que falha (%s): %s busca(s)", async (_caso, resposta, buscas) => {
    const tela = await abrir({ geracoes: [resposta] });

    await clicar(GERAR);

    expect(tela.buscas()).toBe(buscas);
  });

  it("a busca antiga que chega depois não substitui a nova", async () => {
    const antiga = atrasado();
    await abrir({ listas: [antiga.pedido, lista(C)], geracoes: [gerado(ID_C, CODIGO)] });

    await clicar(GERAR);
    antiga.entregar(respostaJson(200, [A, B]));
    await avancar();

    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toHaveTextContent(LINHA_C);
    expect(campo()).toHaveValue(CODIGO);
  });
});

describe("convites ativos: confirmar", () => {
  it("'Revogar' só mostra a frase, 'Confirmar revogação' e 'Cancelar'", async () => {
    const tela = await abrir();

    await abrirConfirmacao(LINHA_B);

    expect(within(linha(LINHA_B)).getByText(FRASE)).toBeInTheDocument();
    expect(within(linha(LINHA_B)).getByRole("button", { name: CONFIRMAR })).toBeInTheDocument();
    expect(within(linha(LINHA_B)).getByRole("button", { name: CANCELAR })).toBeInTheDocument();
    expect(within(linha(LINHA_A)).queryByText(FRASE)).toBeNull();
    expect(tela.deletes()).toHaveLength(0);
  });

  it("'Cancelar' volta ao botão, sem pedido", async () => {
    const tela = await abrir();
    await abrirConfirmacao(LINHA_A);

    await clicar(CANCELAR);

    expect(screen.queryByText(FRASE)).toBeNull();
    expect(botoes(REVOGAR)).toHaveLength(2);
    expect(tela.deletes()).toHaveLength(0);
  });

  it("uma geração que termina com a confirmação aberta a fecha, sem revogar", async () => {
    const geracao = atrasado();
    const tela = await abrir({ geracoes: [geracao.pedido] });
    await clicar(GERAR);
    await abrirConfirmacao(LINHA_A);
    expect(botao(CONFIRMAR)).toBeInTheDocument();

    geracao.entregar(respostaJson(201, { id: ID_C, invite_code: CODIGO }));
    await avancar();

    expect(botoes(CONFIRMAR)).toHaveLength(0);
    expect(tela.deletes()).toHaveLength(0);
  });

  it("uma confirmação por vez", async () => {
    await abrir();
    await abrirConfirmacao(LINHA_A);

    await abrirConfirmacao(LINHA_B);

    expect(botoes(CONFIRMAR)).toHaveLength(1);
    expect(within(linha(LINHA_B)).getByText(FRASE)).toBeInTheDocument();
  });
});

describe("convites ativos: revogar", () => {
  it("um DELETE do convite da linha, com token e sem corpo, e a linha some", async () => {
    const tela = await abrir({ listas: [lista(A, B), lista(A)], revogacoes: [revogado] });

    await revogar(LINHA_B);

    expect(tela.deletes()).toHaveLength(1);
    const [url, init] = tela.deletes()[0] ?? [];
    expect(url).toBe(urlDe(ID_B));
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(new Headers(init?.headers).has("Content-Type")).toBe(false);
    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toHaveTextContent(LINHA_A);
    expect(tela.buscas()).toBe(2);
    expect(tela.cargas()).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("revogado o convite do código na tela, o código some", async () => {
    await abrir({
      listas: [lista(A), lista(A, C), lista(A)],
      geracoes: [gerado(ID_C, CODIGO)],
      revogacoes: [revogado],
    });
    await clicar(GERAR);
    expect(campo()).toHaveValue(CODIGO);

    await revogar(LINHA_C);

    semCampo();
  });

  it("revogado outro convite, o código na tela fica", async () => {
    await abrir({
      listas: [lista(A), lista(A, C), lista(C)],
      geracoes: [gerado(ID_C, CODIGO)],
      revogacoes: [revogado],
    });
    await clicar(GERAR);

    await revogar(LINHA_A);

    expect(campo()).toHaveValue(CODIGO);
  });

  it("um código novo que chega durante a revogação do anterior fica", async () => {
    const saida = atrasado();
    await abrir({
      listas: [lista(A), lista(A, C), lista(A, C, B), lista(A, B)],
      geracoes: [gerado(ID_C, CODIGO), gerado(ID_B, OUTRO_CODIGO)],
      revogacoes: [saida.pedido],
    });
    await clicar(GERAR);
    await revogar(LINHA_C);
    await clicar(GERAR);
    expect(campo()).toHaveValue(OUTRO_CODIGO);

    saida.entregar(semConteudo());
    await avancar();

    expect(campo()).toHaveValue(OUTRO_CODIGO);
  });

  it("a lista do próprio 'Gerar' já sem o convite: o código some", async () => {
    const nova = atrasado();
    await abrir({ listas: [lista(A), nova.pedido], geracoes: [gerado(ID_C, CODIGO)] });
    await clicar(GERAR);
    expect(campo()).toHaveValue(CODIGO);

    nova.entregar(respostaJson(200, [A]));
    await avancar();

    expect(linhas()).toHaveLength(1);
    semCampo();
  });

  it("o convite do código sumiu por fora (outra aba, esgotado): o código some", async () => {
    await abrir({
      listas: [lista(A), lista(A, C), lista()],
      geracoes: [gerado(ID_C, CODIGO)],
      revogacoes: [revogado],
    });
    await clicar(GERAR);
    expect(campo()).toHaveValue(CODIGO);

    await revogar(LINHA_A);

    semCampo();
  });

  it("resposta perdida e outra revogação em seguida: o código morto some", async () => {
    await abrir({
      listas: [lista(A), lista(A, C), lista(A, C), lista()],
      geracoes: [gerado(ID_C, CODIGO)],
      revogacoes: [semRede, revogado],
    });
    await clicar(GERAR);
    await revogar(LINHA_C);
    expect(campo()).toHaveValue(CODIGO);

    await revogar(LINHA_A);

    semCampo();
  });

  it("confirmada pela lista, a revogação sem resposta limpa o aviso do limite", async () => {
    await abrir({
      listas: [lista(A, B), lista(A, B), lista(B)],
      geracoes: [responde(409, { code: "invite_limit_reached" })],
      revogacoes: [semRede],
    });
    await clicar(GERAR);
    expect(screen.getByRole("alert")).toHaveTextContent(NO_LIMITE);

    await revogar(LINHA_A);

    expect(linhas()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("abrir outra confirmação apaga o aviso da falha anterior", async () => {
    await abrir({ revogacoes: [responde(500, {})] });
    await revogar(LINHA_A);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await abrirConfirmacao(LINHA_B);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("'Confirmar revogação' é descrito pela frase e pelo texto da sua linha", async () => {
    await abrir();

    await abrirConfirmacao(LINHA_B);

    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(`${FRASE} ${LINHA_B}`);
  });

  it("abre com o foco na frase, descreve os botões e Cancelar devolve o foco à linha", async () => {
    await abrir();

    await abrirConfirmacao(LINHA_B);

    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(`${FRASE} ${LINHA_B}`);
    expect(botao(CANCELAR)).toHaveAccessibleDescription(`${FRASE} ${LINHA_B}`);

    await clicar(CANCELAR);

    expect(within(linha(LINHA_B)).getByRole("button", { name: REVOGAR })).toHaveFocus();
  });

  it("abrir a confirmação de outra linha leva o foco para a frase nova e Cancelar volta à linha certa", async () => {
    await abrir();
    await abrirConfirmacao(LINHA_A);
    expect(screen.getByText(FRASE)).toHaveFocus();

    await abrirConfirmacao(LINHA_B);

    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(`${FRASE} ${LINHA_B}`);

    await clicar(CANCELAR);

    expect(within(linha(LINHA_B)).getByRole("button", { name: REVOGAR })).toHaveFocus();
  });

  it("Confirmar revogação devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrir({ revogacoes: [preso] });
    await abrirConfirmacao(LINHA_A);

    await clicar(CONFIRMAR, 1);

    const gatilho = within(linha(LINHA_A)).getByRole("button", { name: REVOGAR });
    expect(gatilho).toBeDisabled();
    expect(gatilho.parentElement).toHaveFocus();
  });

  it("o 204 limpa o aviso do limite", async () => {
    await abrir({
      geracoes: [responde(409, { code: "invite_limit_reached" })],
      revogacoes: [revogado],
    });
    await clicar(GERAR);
    expect(screen.getByRole("alert")).toHaveTextContent(NO_LIMITE);

    await revogar(LINHA_A);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("o 204 devolve o foco ao cabeçalho de Convites ativos", async () => {
    await abrir({ revogacoes: [revogado] });

    await revogar(LINHA_A);

    expect(screen.getByRole("heading", { name: TITULO })).toHaveFocus();
  });

  it("o 204 não apaga outro aviso da geração", async () => {
    await abrir({ geracoes: [responde(500, {})], revogacoes: [revogado] });
    await clicar(GERAR);

    await revogar(LINHA_A);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("404 not_found recarrega a página", async () => {
    const tela = await abrir({
      revogacoes: [responde(404, { code: "not_found" })],
      cargas: [DONA, responde(404, { code: "not_found" })],
    });

    await revogar(LINHA_A);

    expect(tela.cargas()).toBe(2);
    expect(screen.getByText(NAO_ENCONTRADA)).toBeInTheDocument();
  });

  it("em voo: os botões 'Revogar' apagados e um só DELETE", async () => {
    const tela = await abrir({ revogacoes: [preso] });

    await revogar(LINHA_A);

    expect(botoes(CONFIRMAR)).toHaveLength(0);
    expect(botoes(REVOGAR)).toHaveLength(2);
    for (const um of botoes(REVOGAR)) expect(um).toBeDisabled();
    expect(tela.deletes()).toHaveLength(1);
  });

  it("o 2º clique de um clique duplo em 'Confirmar revogação' não envia", async () => {
    const tela = await abrir({ revogacoes: [revogado] });
    await abrirConfirmacao(LINHA_A);

    await clicar(CONFIRMAR, 2);

    expect(botao(CONFIRMAR)).toBeInTheDocument();
    expect(tela.deletes()).toHaveLength(0);
  });

  it("pelo teclado (detail 0) envia", async () => {
    const tela = await abrir({ revogacoes: [revogado] });
    await abrirConfirmacao(LINHA_A);

    await clicar(CONFIRMAR, 0);

    expect(tela.deletes()).toHaveLength(1);
  });

  it.each<[string, Opcoes]>([
    ["500", { revogacoes: [responde(500, {})] }],
    ["rede", { revogacoes: [semRede] }],
    ["404 sem código", { revogacoes: [responde(404, {})] }],
    ["403 de CSRF", { revogacoes: [responde(403, { code: "permission_denied" })] }],
    ["200", { revogacoes: [responde(200, {})] }],
    ["sem token", { csrf: responde(500, {}) }],
  ])("sem confirmação (%s), com o convite ainda na lista: aviso e código ficam", async (_c, o) => {
    const tela = await abrir({
      ...o,
      listas: [lista(A), lista(A, C)],
      geracoes: [gerado(ID_C, CODIGO)],
    });
    // O token falho também derrubaria a geração: ela vem antes.
    if (o.csrf === undefined) await clicar(GERAR);
    const texto = o.csrf === undefined ? LINHA_C : LINHA_A;
    const antes = tela.buscas();

    await revogar(texto);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(tela.buscas()).toBe(antes + 1);
    expect(tela.cargas()).toBe(1);
    expect(linha(texto)).toBeInTheDocument();
    if (o.csrf === undefined) expect(campo()).toHaveValue(CODIGO);
    for (const um of botoes(REVOGAR)) expect(um).toBeEnabled();
  });

  it("sem confirmação e a lista nova vem sem o convite: aviso e código somem", async () => {
    await abrir({
      listas: [lista(A), lista(A, C), lista(A)],
      geracoes: [gerado(ID_C, CODIGO)],
      revogacoes: [semRede],
    });
    await clicar(GERAR);

    await revogar(LINHA_C);

    expect(linhas()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    semCampo();
  });

  it("sem sessão: o texto de sempre, sem nova busca", async () => {
    const tela = await abrir({ revogacoes: [responde(403, { code: "not_authenticated" })] });

    await revogar(LINHA_A);

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(tela.buscas()).toBe(1);
  });

  it("sem resposta: desiste em 10 s e avisa", async () => {
    await abrir({ revogacoes: [preso] });
    await revogar(LINHA_A);

    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("204 e a lista nova falha: o código some mesmo assim", async () => {
    await abrir({
      listas: [lista(A), lista(A, C), responde(500, {})],
      geracoes: [gerado(ID_C, CODIGO)],
      revogacoes: [revogado],
    });
    await clicar(GERAR);

    await revogar(LINHA_C);

    expect(within(secao()).getByRole("alert")).toHaveTextContent(FALHA_DA_LISTA);
    semCampo();
  });

  it("o aviso some no envio seguinte", async () => {
    const tela = await abrir({ revogacoes: [responde(500, {}), preso] });
    await revogar(LINHA_A);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await revogar(LINHA_A);

    expect(tela.deletes()).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("convites ativos: com o lobby abrindo", () => {
  const criado = responde(201, lobby({ id: UUID_LOBBY_COM_LETRAS }));

  it("'Revogar' e 'Confirmar revogação' esperam a resposta de 'Abrir lobby'", async () => {
    const abertura = atrasado();
    await abrir({ abrirLobby: abertura.pedido });
    await abrirConfirmacao(LINHA_A);

    await clicar(ABRIR);
    expect(botao(CONFIRMAR)).toBeDisabled();
    expect(botao(REVOGAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeEnabled();
    abertura.entregar(respostaJson(500, {}));
    await avancar();

    expect(botao(CONFIRMAR)).toBeEnabled();
    expect(botao(REVOGAR)).toBeEnabled();
  });

  it("com o lobby criado, 'Revogar' segue apagado", async () => {
    const tela = await abrir({ abrirLobby: criado });

    await clicar(ABRIR);

    expect(tela.assign).toHaveBeenCalledOnce();
    for (const um of botoes(REVOGAR)) expect(um).toBeDisabled();
    expect(botoes(REVOGAR)).toHaveLength(2);
  });

  it("'Abrir lobby' espera a revogação", async () => {
    const saida = atrasado();
    await abrir({ revogacoes: [saida.pedido] });
    expect(botao(ABRIR)).toBeEnabled();

    await revogar(LINHA_A);
    expect(botao(ABRIR)).toBeDisabled();
    saida.entregar(semConteudo());
    await avancar();

    expect(botao(ABRIR)).toBeEnabled();
  });

  it("'Abrir lobby' recusado limpa o aviso antigo da revogação", async () => {
    await abrir({
      abrirLobby: responde(409, { code: "lobby_already_open" }),
      revogacoes: [responde(500, {})],
    });
    await revogar(LINHA_A);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await clicar(ABRIR);

    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("convites ativos: fora da página", () => {
  it("sair da tela com o envio em voo aborta", async () => {
    const tela = await abrir({ revogacoes: [preso] });
    await revogar(LINHA_A);
    const sinal = tela.deletes()[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });

  it("sair da página aborta o envio; restaurada, avisa e busca a lista", async () => {
    const saida = atrasado();
    const tela = await abrir({ revogacoes: [saida.pedido] });
    await revogar(LINHA_A);

    await esconder();
    expect(tela.deletes()[0]?.[1]?.signal?.aborted).toBe(true);
    saida.entregar(semConteudo());
    await avancar();
    await mostrar(true);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.buscas()).toBe(2);
    for (const um of botoes(REVOGAR)) expect(um).toBeEnabled();
    expect(botao(ABRIR)).toBeEnabled();
  });

  it("restaurada e a lista já sem o convite: nenhum aviso", async () => {
    const tela = await abrir({ listas: [lista(A, B), lista(B)], revogacoes: [preso] });
    await revogar(LINHA_A);

    await esconder();
    await mostrar(true);

    expect(tela.buscas()).toBe(2);
    expect(linhas()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sair da página apaga o aviso antigo, e a restaurada não o traz de volta", async () => {
    await abrir({ revogacoes: [responde(500, {})] });
    await revogar(LINHA_A);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await esconder();
    expect(screen.queryByRole("alert")).toBeNull();
    await mostrar(true);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("carga normal (persisted falso) não interrompe nem avisa", async () => {
    const tela = await abrir({ revogacoes: [preso] });
    await revogar(LINHA_A);

    await mostrar(false);

    expect(tela.deletes()[0]?.[1]?.signal?.aborted).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    for (const um of botoes(REVOGAR)) expect(um).toBeDisabled();
  });
});

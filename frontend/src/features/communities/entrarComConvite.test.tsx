import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { URL_LISTA, UUID_ESCOLA, pagina, resumo } from "../../test/comunidades";
import { UUID_COMUNIDADE, respostaJson } from "../../test/lobby";
import { CommunityListPage } from "./CommunityListPage";

const URL_CSRF = "/api/csrf/";
const URL_RESGATE = "/api/invites/redeem/";
const TOKEN = "t".repeat(64);
const CODIGO = "Abc123_-".padEnd(22, "x");

const CAMPO = "Código do convite";
const ENTRAR = "Entrar com convite";
const NOME = "Nome da comunidade";
const CRIAR = "Criar comunidade";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const FALHA_DE_CRIAR = "Não foi possível confirmar. Confira a lista antes de tentar de novo.";
const FALHA_DA_LISTA = "Não foi possível carregar as comunidades.";
const MUITAS = "Muitas tentativas. Espere um minuto e tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const VENCIDO = "Este convite venceu. Peça outro.";
const REVOGADO = "Este convite foi revogado. Peça outro.";
const ESGOTADO = "Este convite já foi usado por todos. Peça outro.";
const CHEIA = "A comunidade está cheia.";
const NAO_ENCONTRADO = "Convite não encontrado. Confira o código.";
const BANIDO = "Você foi banido desta comunidade e não pode entrar com convite.";
const NO_LIMITE = "Você já está em 20 comunidades. Saia de uma para entrar em outra.";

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

const comunidade = resumo(UUID_ESCOLA, "Escola");
const entrou = responde(200, comunidade);
const uma = responde(200, pagina([resumo(UUID_COMUNIDADE, "CS de sexta")]));

interface Opcoes {
  /** Um por resgate, em ordem. */
  resgates?: Pedido[];
  csrf?: Pedido;
  criar?: Pedido;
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
  const resgates = [...(opcoes.resgates ?? [])];
  const listas = [...(opcoes.listas ?? [uma])];

  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    const metodo = init?.method;
    const inesperado = () => Promise.reject(new Error(`pedido não previsto: ${metodo} ${url}`));
    if (url === URL_LISTA && metodo === "GET") {
      const lista = listas.length > 1 ? listas.shift() : listas[0];
      return lista ? lista(init) : inesperado();
    }
    if (url === URL_LISTA) return opcoes.criar?.(init) ?? inesperado();
    if (url === URL_CSRF) return (opcoes.csrf ?? responde(200, { token: TOKEN }))(init);
    if (url === URL_RESGATE && metodo === "POST") return resgates.shift()?.(init) ?? inesperado();
    return inesperado();
  });
  vi.stubGlobal("fetch", fetchFalso);

  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });

  const tela = render(<CommunityListPage />);
  await avancar();
  return {
    ...tela,
    fetchFalso,
    assign,
    posts: () => fetchFalso.mock.calls.filter(([url]) => String(url) === URL_RESGATE),
    cargas: () =>
      fetchFalso.mock.calls.filter(([url, init]) => url === URL_LISTA && init?.method === "GET")
        .length,
  };
}

const campo = () => screen.getByRole("textbox", { name: CAMPO });
const botao = () => screen.getByRole("button", { name: ENTRAR });
const semFormulario = () => {
  expect(screen.queryByRole("textbox", { name: CAMPO })).toBeNull();
  expect(screen.queryByRole("button", { name: ENTRAR })).toBeNull();
};

function digitar(codigo: string) {
  fireEvent.change(campo(), { target: { value: codigo } });
}

async function clicar() {
  fireEvent.click(botao());
  await avancar();
}

async function enviarPeloEnter() {
  const formulario = campo().closest("form");
  if (formulario === null) throw new Error("o campo não está num formulário");
  fireEvent.submit(formulario);
  await avancar();
}

async function entrar(codigo = CODIGO) {
  digitar(codigo);
  await clicar();
}

async function criarQueFalha() {
  fireEvent.change(screen.getByRole("textbox", { name: NOME }), { target: { value: "Nova" } });
  fireEvent.click(screen.getByRole("button", { name: CRIAR }));
  await avancar();
}

async function mostrar(persisted: boolean) {
  const evento = new Event("pageshow");
  Object.defineProperty(evento, "persisted", { value: persisted });
  await act(async () => {
    window.dispatchEvent(evento);
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Como no navegador: a página é escondida ao sair e mostrada de novo pelo "voltar". */
async function sairEVoltar() {
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
  });
  await mostrar(true);
}

function vemDepois(antes: HTMLElement, depois: HTMLElement) {
  expect(antes.compareDocumentPosition(depois) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe("entrar com convite: o formulário", () => {
  it("aparece abaixo de 'Criar comunidade', sem histórico nem correção do navegador", async () => {
    await abrir();

    vemDepois(screen.getByRole("button", { name: CRIAR }), campo());
    vemDepois(campo(), botao());
    expect(campo()).toHaveValue("");
    expect(campo()).toHaveAttribute("autocomplete", "off");
    expect(campo()).toHaveAttribute("autocapitalize", "off");
    expect(campo()).toHaveAttribute("spellcheck", "false");
    expect(campo()).toHaveAttribute("autocorrect", "off");
    expect(campo()).not.toHaveAttribute("maxlength");
    expect(campo()).not.toHaveAttribute("readonly");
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

  it.each(["", "   "])("código '%s': botão apagado e nenhum pedido", async (codigo) => {
    const tela = await abrir();

    digitar(codigo);
    expect(botao()).toBeDisabled();
    await enviarPeloEnter();

    expect(tela.fetchFalso).toHaveBeenCalledTimes(1);
  });
});

describe("entrar com convite: o envio", () => {
  it.each<[string, () => Promise<void>]>([
    ["clique", clicar],
    ["Enter", enviarPeloEnter],
  ])("pelo %s: POST com o código limpo e vai para a comunidade", async (_como, enviar) => {
    const tela = await abrir({ resgates: [entrou] });
    digitar(`  ${CODIGO} \t`);

    await enviar();

    expect(tela.posts()).toHaveLength(1);
    const init = tela.posts()[0]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual({ invite_code: CODIGO });
    expect(new Headers(init?.headers).get("X-CSRFToken")).toBe(TOKEN);
    expect(tela.assign).toHaveBeenCalledExactlyOnceWith(`/communities/${UUID_ESCOLA}`);
    expect(campo()).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("com o pedido em voo: botão apagado e um só POST, também pelo Enter", async () => {
    const tela = await abrir({ resgates: [preso] });

    await entrar();
    expect(botao()).toBeDisabled();
    await enviarPeloEnter();

    expect(tela.posts()).toHaveLength(1);
  });

  it.each<[string, Opcoes, string]>([
    ["vencido", { resgates: [responde(409, { code: "invite_expired" })] }, VENCIDO],
    ["revogado", { resgates: [responde(409, { code: "invite_revoked" })] }, REVOGADO],
    ["esgotado", { resgates: [responde(409, { code: "invite_exhausted" })] }, ESGOTADO],
    ["cheia", { resgates: [responde(409, { code: "community_full" })] }, CHEIA],
    ["banido", { resgates: [responde(409, { code: "banned" })] }, BANIDO],
    ["20 comunidades", { resgates: [responde(409, { code: "community_limit_reached" })] }, NO_LIMITE],
    ["não existe", { resgates: [responde(404, { code: "not_found" })] }, NAO_ENCONTRADO],
    ["muitas tentativas", { resgates: [responde(429, { code: "throttled" })] }, MUITAS],
    ["sem sessão", { resgates: [responde(403, { code: "not_authenticated" })] }, SESSAO],
    ["sem sessão no token", { csrf: responde(403, { code: "not_authenticated" }) }, SESSAO],
    ["500", { resgates: [responde(500, {})] }, FALHA],
    ["rede", { resgates: [semRede] }, FALHA],
    ["sem token", { csrf: responde(500, {}) }, FALHA],
    ["403 de CSRF", { resgates: [responde(403, { code: "permission_denied" })] }, FALHA],
    ["404 sem código", { resgates: [responde(404, {})] }, FALHA],
    ["409 de outro tipo", { resgates: [responde(409, { code: "outro" })] }, FALHA],
    ["código em outro status", { resgates: [responde(400, { code: "invite_expired" })] }, FALHA],
    ["429 sem código", { resgates: [responde(429, {})] }, FALHA],
    ["200 sem id", { resgates: [responde(200, {})] }, FALHA],
    ["id que não é UUID", { resgates: [responde(200, { id: "../lobbies/x" })] }, FALHA],
  ])("recusa (%s): o texto abaixo do botão, e o código fica", async (_caso, opcoes, texto) => {
    const tela = await abrir(opcoes);

    await entrar();

    expect(screen.getByRole("alert")).toHaveTextContent(texto);
    vemDepois(botao(), screen.getByRole("alert"));
    expect(campo()).toHaveValue(CODIGO);
    expect(botao()).toBeEnabled();
    expect(tela.assign).not.toHaveBeenCalled();
    expect(tela.cargas()).toBe(1);
  });

  it("sem resposta: desiste em 10 s e avisa", async () => {
    await abrir({ resgates: [preso] });

    await entrar();
    await avancar(10_000);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao()).toBeEnabled();
  });

  it("o aviso some no envio seguinte", async () => {
    await abrir({ resgates: [responde(500, {}), preso] });
    await entrar();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await clicar();

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("o aviso some quando o código muda", async () => {
    await abrir({ resgates: [responde(409, { code: "invite_expired" })] });
    await entrar();
    expect(screen.getByRole("alert")).toHaveTextContent(VENCIDO);

    digitar("outro");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(campo()).toHaveValue("outro");
  });

  it("o campo não aceita edição enquanto envia, e volta a aceitar na resposta", async () => {
    const resgate = atrasado();
    await abrir({ resgates: [resgate.pedido] });

    await entrar();
    expect(campo()).toHaveAttribute("readonly");
    resgate.entregar(respostaJson(409, { code: "invite_expired" }));
    await avancar();

    expect(campo()).not.toHaveAttribute("readonly");
  });

  it("sair da tela com o pedido em voo aborta, e a resposta atrasada não navega", async () => {
    const resgate = atrasado();
    const tela = await abrir({ resgates: [resgate.pedido] });
    await entrar();
    const sinal = tela.posts()[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();
    resgate.entregar(respostaJson(200, comunidade));
    await avancar();

    expect(sinal?.aborted).toBe(true);
    expect(tela.assign).not.toHaveBeenCalled();
  });
});

describe("entrar com convite: a lista recarrega", () => {
  const criarFalha = responde(500, {});

  it("criar falha com o resgate em voo: o resgate segue e navega", async () => {
    const resgate = atrasado();
    const tela = await abrir({ resgates: [resgate.pedido], criar: criarFalha });
    await entrar();
    await criarQueFalha();
    expect(tela.cargas()).toBe(2);
    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(false);
    expect(botao()).toBeDisabled();
    expect(campo()).toHaveValue(CODIGO);

    resgate.entregar(respostaJson(200, comunidade));
    await avancar();

    expect(tela.assign).toHaveBeenCalledExactlyOnceWith(`/communities/${UUID_ESCOLA}`);
  });

  it("a recusa que chega com a lista carregando aparece quando ela carrega", async () => {
    const resgate = atrasado();
    const lista = atrasado();
    await abrir({
      resgates: [resgate.pedido],
      criar: criarFalha,
      listas: [uma, lista.pedido],
    });
    await entrar();
    await criarQueFalha();
    expect(screen.getByText("Carregando…")).toBeInTheDocument();
    resgate.entregar(respostaJson(409, { code: "invite_expired" }));
    await avancar();
    semFormulario();

    lista.entregar(respostaJson(200, pagina([])));
    await avancar();

    expect(screen.getByText(VENCIDO)).toBeInTheDocument();
    expect(campo()).toHaveValue(CODIGO);
  });

  it("a recusa que chega com a lista em falha aparece depois de 'Tentar de novo'", async () => {
    const resgate = atrasado();
    await abrir({
      resgates: [resgate.pedido],
      criar: criarFalha,
      listas: [uma, responde(500, {}), uma],
    });
    await entrar();
    await criarQueFalha();
    expect(screen.getByText(FALHA_DA_LISTA)).toBeInTheDocument();
    resgate.entregar(respostaJson(409, { code: "invite_expired" }));
    await avancar();

    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await avancar();

    expect(screen.getByText(VENCIDO)).toBeInTheDocument();
    expect(screen.getByText(FALHA_DE_CRIAR)).toBeInTheDocument();
    expect(campo()).toHaveValue(CODIGO);
  });
});

describe("entrar com convite: 'voltar' do navegador", () => {
  it.each<[string, boolean]>([
    ["o pedido rejeita no aborto", false],
    ["o 200 chega depois do aborto", true],
  ])("com o pedido em voo (%s): aborta, avisa e não navega", async (_caso, ignora) => {
    const resgate = atrasado();
    const tela = await abrir({ resgates: [ignora ? resgate.pedido : preso] });
    await entrar();

    await sairEVoltar();
    expect(campo()).toHaveValue("");
    resgate.entregar(respostaJson(200, comunidade));
    await avancar();

    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(campo()).not.toHaveAttribute("readonly");
    digitar(CODIGO);
    expect(botao()).toBeEnabled();
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it.each<[string, () => Response]>([
    ["uma recusa", () => respostaJson(409, { code: "invite_expired" })],
    ["o sucesso", () => respostaJson(200, comunidade)],
  ])("sair da página já aborta o pedido: %s antes do 'voltar' é ignorado", async (_o, resposta) => {
    const resgate = atrasado();
    const tela = await abrir({ resgates: [resgate.pedido] });
    await entrar();

    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(true);
    resgate.entregar(resposta());
    await avancar();
    await mostrar(true);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(campo()).not.toHaveAttribute("readonly");
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it("sair da página apaga o código e o aviso na hora, antes de o navegador guardá-la", async () => {
    await abrir({ resgates: [responde(409, { code: "invite_expired" })] });
    await entrar();
    expect(campo()).toHaveValue(CODIGO);
    expect(screen.getByRole("alert")).toHaveTextContent(VENCIDO);

    // Sem `act` nem espera: o quadro guardado não pode ter o código.
    window.dispatchEvent(new Event("pagehide"));

    expect(campo()).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
    await avancar();
  });

  it("sem pedido em voo, volta com o campo vazio e sem inventar aviso", async () => {
    const tela = await abrir();
    digitar(CODIGO);

    await sairEVoltar();

    expect(tela.cargas()).toBe(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(campo()).toHaveValue("");
  });

  it("depois do sucesso, a página restaurada aceita outro código", async () => {
    const tela = await abrir({ resgates: [entrou] });
    await entrar();
    expect(tela.assign).toHaveBeenCalledOnce();
    expect(campo()).toHaveValue("");

    await sairEVoltar();
    digitar(CODIGO);

    expect(botao()).toBeEnabled();
    expect(campo()).not.toHaveAttribute("readonly");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("carga normal (persisted falso) não interrompe o pedido", async () => {
    const tela = await abrir({ resgates: [preso] });
    await entrar();

    await mostrar(false);

    expect(tela.posts()[0]?.[1]?.signal?.aborted).toBe(false);
    expect(botao()).toBeDisabled();
    expect(campo()).toHaveValue(CODIGO);
  });
});

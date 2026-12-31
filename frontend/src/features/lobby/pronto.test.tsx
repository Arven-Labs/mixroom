import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "../../App";
import { URL_DETALHE, detalhe } from "../../test/comunidades";
import {
  MEMBRO_1,
  MEMBRO_2,
  MEMBRO_3,
  UUID_LOBBY,
  assento,
  criarStreamSse,
  eventoSse,
  lobby,
  respostaJson,
} from "../../test/lobby";

const URL_EVENTOS = `/api/lobbies/${UUID_LOBBY}/events/`;
const URL_PRONTO = `/api/lobbies/${UUID_LOBBY}/ready/`;
const URL_ENTRAR = `/api/lobbies/${UUID_LOBBY}/join/`;
const URL_SAIR = `/api/lobbies/${UUID_LOBBY}/leave/`;
const URL_ENCERRAR = `/api/lobbies/${UUID_LOBBY}/close/`;
const URL_SORTEAR = `/api/lobbies/${UUID_LOBBY}/teams/shuffle/`;
const URL_CSRF = "/api/csrf/";
const TOKEN = "t".repeat(64);

const FALHA = "Não foi possível confirmar. Tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const SEM_ASSENTO = "Não foi possível verificar se você está neste lobby.";
const CHEIO = "Lobby cheio.";
const ENCERRA = "Se você sair, o lobby será encerrado.";
const ENCERRAR = "Encerrar lobby";
const APAGA = "Encerrar apaga o lobby para todos.";
const CONFIRMAR = "Confirmar encerramento";
const CANCELAR = "Cancelar";
const SORTEAR = "Sortear times";
const INICIAR = "Iniciar partida";
const FALTA_GENTE = "O sorteio precisa de 2 jogadores.";

/** `quantos` assentos de outras pessoas (nunca o `MEMBRO_1`). */
const outros = (quantos: number) =>
  Array.from({ length: quantos }, (_vazio, indice) =>
    assento(`aaaaaaaa-0000-4000-8000-0000000001${String(indice).padStart(2, "0")}`),
  );

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

/** Nunca responde; rejeita quando o sinal é abortado, como o `fetch` do navegador. */
const preso: Pedido = (init) =>
  new Promise<Response>((_resolver, rejeitar) => {
    init?.signal?.addEventListener("abort", () =>
      rejeitar(new DOMException("Aborted", "AbortError")),
    );
  });

function adiado() {
  let resolver: (resposta: Response) => void = () => undefined;
  let rejeitar: (erro: unknown) => void = () => undefined;
  const promessa = new Promise<Response>((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  const pedido: Pedido = () => promessa;
  return { pedido, resolver, rejeitar };
}

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Abre a tela do lobby com o primeiro snapshot já entregue. "Eu" sou o `MEMBRO_1`. */
async function abrir(
  opcoes: {
    meuPronto?: boolean;
    assentos?: ReturnType<typeof assento>[];
    detalhes?: Pedido[];
    csrf?: Pedido;
    pronto?: Pedido[];
    entrar?: Pedido[];
    sair?: Pedido[];
    encerrar?: Pedido[];
    sortear?: Pedido[];
    comunidade?: string;
    /** Quem abriu o lobby. Por padrão é outra pessoa, para eu não poder encerrar. */
    criadoPor?: string;
  } = {},
) {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  // O primeiro pedido de eventos recebe `stream`; o da reconexão, `segundo`.
  const stream = criarStreamSse();
  const segundo = criarStreamSse();
  const conexoes = [stream, segundo];
  const detalhes = [...(opcoes.detalhes ?? [])];
  const prontos = [...(opcoes.pronto ?? [])];
  const entradas = [...(opcoes.entrar ?? [])];
  const saidas = [...(opcoes.sair ?? [])];
  const encerramentos = [...(opcoes.encerrar ?? [])];
  const sorteios = [...(opcoes.sortear ?? [])];
  const semCorpo: Pedido = () => Promise.resolve(new Response(null, { status: 204 }));
  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    if (url === URL_EVENTOS) {
      const conexao = conexoes.shift();
      return conexao
        ? Promise.resolve(conexao.resposta)
        : Promise.reject(new Error("conexão de eventos não prevista"));
    }
    if (url === URL_DETALHE) {
      return (detalhes.shift() ?? responde(200, detalhe()))(init);
    }
    if (url === URL_CSRF) return (opcoes.csrf ?? responde(200, { token: TOKEN }))(init);
    // Como o backend: a resposta do PUT traz o lobby já mudado, e a tela não a usa.
    const aplicado = lobby({ seats: [assento(MEMBRO_1, { ready: !(opcoes.meuPronto ?? false) })] });
    if (url === URL_PRONTO) return (prontos.shift() ?? responde(200, aplicado))(init);
    if (url === URL_ENTRAR) return (entradas.shift() ?? responde(200, aplicado))(init);
    if (url === URL_SAIR) return (saidas.shift() ?? semCorpo)(init);
    if (url === URL_ENCERRAR) return (encerramentos.shift() ?? semCorpo)(init);
    if (url === URL_SORTEAR) return (sorteios.shift() ?? responde(200, aplicado))(init);
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const enviar = async (assentos: ReturnType<typeof assento>[]) => {
    const snapshot = lobby({
      seats: assentos,
      created_by: opcoes.criadoPor ?? MEMBRO_2,
      ...(opcoes.comunidade !== undefined ? { community_id: opcoes.comunidade } : {}),
    });
    await act(async () => {
      stream.enviar(eventoSse({ lobby: snapshot }));
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  window.history.replaceState({}, "", `/lobbies/${UUID_LOBBY}`);
  const tela = render(<App />);
  await avancar();
  await enviar(opcoes.assentos ?? [assento(MEMBRO_1, { ready: opcoes.meuPronto ?? false })]);
  await avancar();

  const chamadas = (url: string) => fetchFalso.mock.calls.filter(([alvo]) => String(alvo) === url);

  return { fetchFalso, stream, segundo, enviar, chamadas, unmount: tela.unmount };
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });

/** Os botões das minhas ações, sem os de mover de cada cartão (`mover.test.tsx`). */
const botoesDeAcao = () =>
  screen.getAllByRole("button").filter((um) => !um.closest(".assento"));

async function clicar(nome: string) {
  await act(async () => {
    fireEvent.click(botao(nome));
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("botão de pronto", () => {
  it("aguardando: pede o token e só então manda ready true com o cabeçalho", async () => {
    const tela = await abrir();

    await clicar("Estou pronto");

    expect(
      tela.fetchFalso.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url === URL_CSRF || url === URL_PRONTO),
    ).toEqual([URL_CSRF, URL_PRONTO]);
    expect(tela.chamadas(URL_CSRF)[0]?.[1]).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    expect(tela.chamadas(URL_PRONTO)[0]?.[1]).toMatchObject({
      method: "PUT",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "X-CSRFToken": TOKEN },
      body: JSON.stringify({ ready: true }),
    });
  });

  it("pronto: o botão é de cancelar e manda ready false", async () => {
    const tela = await abrir({ meuPronto: true });
    expect(screen.queryByRole("button", { name: "Estou pronto" })).not.toBeInTheDocument();

    await clicar("Cancelar pronto");

    expect(tela.chamadas(URL_PRONTO)[0]?.[1]).toMatchObject({
      body: JSON.stringify({ ready: false }),
    });
  });

  it("usa o meu assento, não o dos outros", async () => {
    await abrir({
      assentos: [assento(MEMBRO_2, { ready: true }), assento(MEMBRO_1, { ready: false })],
    });

    expect(botao("Estou pronto")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Cancelar pronto" })).not.toBeInTheDocument();
  });

  it("não sentado: só o botão de entrar; ao sentar, aparece o de pronto", async () => {
    const tela = await abrir({ assentos: [assento(MEMBRO_2)] });

    expect(tela.chamadas(URL_DETALHE)).toHaveLength(1);
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
    expect(botao("Entrar no lobby")).toBeEnabled();
    expect(screen.getAllByRole("button")).toHaveLength(1);

    await tela.enviar([assento(MEMBRO_2), assento(MEMBRO_1)]);

    expect(botao("Estou pronto")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Entrar no lobby" })).not.toBeInTheDocument();
  });

  it("a resposta 200 não muda a tela; o snapshot muda", async () => {
    const tela = await abrir();

    await clicar("Estou pronto");

    expect(botao("Estou pronto")).toBeEnabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await tela.enviar([assento(MEMBRO_1, { ready: true })]);

    expect(botao("Cancelar pronto")).toBeEnabled();
  });

  it("fica desabilitado com o pedido em voo", async () => {
    const put = adiado();
    await abrir({ pronto: [put.pedido] });

    await clicar("Estou pronto");

    expect(botao("Estou pronto")).toBeDisabled();

    await act(async () => {
      put.resolver(respostaJson(200, {}));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao("Estou pronto")).toBeEnabled();
  });

  it("fica desabilitado enquanto o stream reconecta", async () => {
    const tela = await abrir();
    expect(botao("Estou pronto")).toBeEnabled();

    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText("Conexão interrompida. Reconectando…")).toBeInTheDocument();
    expect(botao("Estou pronto")).toBeDisabled();

    await avancar(1_000);
    await act(async () => {
      tela.segundo.enviar(
        eventoSse({ lobby: lobby({ seats: [assento(MEMBRO_1, { ready: true })] }) }),
      );
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao("Cancelar pronto")).toBeEnabled();
    expect(tela.chamadas(URL_EVENTOS)).toHaveLength(2);
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(1);
  });

  it.each<[string, Pedido]>([
    ["403 de CSRF", responde(403, { code: "permission_denied" })],
    ["404", responde(404, { code: "not_found" })],
    ["409", responde(409, { code: "not_in_lobby" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["rede", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("PUT recusado (%s): texto genérico e o botão volta", async (_caso, pedido) => {
    const tela = await abrir({ pronto: [pedido] });

    await clicar("Estou pronto");

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao("Estou pronto")).toBeEnabled();
    expect(tela.chamadas(URL_PRONTO)).toHaveLength(1);
  });

  it.each<[string, Pedido]>([
    ["500", responde(500, { code: "internal_error" })],
    ["sem token", responde(200, {})],
    ["token vazio", responde(200, { token: "" })],
    ["token que não é texto", responde(200, { token: 7 })],
    ["corpo que não é JSON", () => Promise.resolve(new Response("<html>", { status: 200 }))],
  ])("token não obtido (%s): texto genérico e nenhum PUT", async (_caso, csrf) => {
    const tela = await abrir({ csrf });

    await clicar("Estou pronto");

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao("Estou pronto")).toBeEnabled();
    expect(tela.chamadas(URL_CSRF)).toHaveLength(1);
    expect(tela.chamadas(URL_PRONTO)).toHaveLength(0);
  });

  it("desiste em 10 s, aborta o pedido e libera o botão", async () => {
    const tela = await abrir({ pronto: [preso] });
    await clicar("Estou pronto");

    await avancar(9_999);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(botao("Estou pronto")).toBeDisabled();

    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao("Estou pronto")).toBeEnabled();
    expect(tela.chamadas(URL_PRONTO)[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("o prazo vale também para o pedido do token", async () => {
    const tela = await abrir({ csrf: preso });
    await clicar("Estou pronto");

    await avancar(9_999);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(botao("Estou pronto")).toBeDisabled();

    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao("Estou pronto")).toBeEnabled();
    expect(tela.chamadas(URL_CSRF)[0]?.[1]?.signal?.aborted).toBe(true);
    expect(tela.chamadas(URL_PRONTO)).toHaveLength(0);
  });

  it("desmontar com o token em voo aborta o pedido e não manda o PUT", async () => {
    const tela = await abrir({ csrf: preso });
    await clicar("Estou pronto");
    const sinal = tela.chamadas(URL_CSRF)[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();
    await avancar();

    expect(sinal?.aborted).toBe(true);
    expect(tela.chamadas(URL_PRONTO)).toHaveLength(0);
  });

  it("os 10 s cobrem o token e o PUT somados", async () => {
    const csrf: Pedido = () =>
      new Promise((resolver) => {
        setTimeout(() => resolver(respostaJson(200, { token: TOKEN })), 6_000);
      });
    const tela = await abrir({ csrf, pronto: [preso] });
    await clicar("Estou pronto");

    await avancar(9_999);
    expect(tela.chamadas(URL_PRONTO)).toHaveLength(1);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it.each<[string, { csrf?: Pedido; pronto?: Pedido[] }, number]>([
    ["no token", { csrf: responde(403, { code: "not_authenticated" }) }, 0],
    ["no PUT", { pronto: [responde(403, { code: "not_authenticated" })] }, 1],
  ])("sessão expirada %s: o texto toma o lugar do botão", async (_caso, opcoes, puts) => {
    const tela = await abrir(opcoes);

    await clicar("Estou pronto");

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(tela.chamadas(URL_PRONTO)).toHaveLength(puts);
  });

  it("o aviso some quando o snapshot mostra o valor pedido, e não volta", async () => {
    const tela = await abrir({ pronto: [responde(500, {})] });
    await clicar("Estou pronto");
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await tela.enviar([assento(MEMBRO_1, { ready: true })]);

    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await tela.enviar([assento(MEMBRO_1, { ready: false })]);

    expect(botao("Estou pronto")).toBeInTheDocument();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("o aviso fica num snapshot que não muda o meu pronto", async () => {
    const tela = await abrir({ pronto: [responde(500, {})] });
    await clicar("Estou pronto");

    await tela.enviar([assento(MEMBRO_1), assento(MEMBRO_2, { ready: true })]);

    expect(screen.getByText("2/10 jogadores")).toBeInTheDocument();
    expect(screen.getByText(FALHA)).toBeInTheDocument();
  });

  it("snapshot com o valor pedido antes do erro: o aviso não aparece", async () => {
    const put = adiado();
    const tela = await abrir({ pronto: [put.pedido] });
    await clicar("Estou pronto");
    await tela.enviar([assento(MEMBRO_1, { ready: true })]);
    expect(botao("Cancelar pronto")).toBeDisabled();

    await act(async () => {
      put.rejeitar(new TypeError("Failed to fetch"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao("Cancelar pronto")).toBeEnabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("um novo clique limpa o aviso", async () => {
    await abrir({ pronto: [responde(500, {}), preso] });
    await clicar("Estou pronto");
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await clicar("Estou pronto");

    expect(botao("Estou pronto")).toBeDisabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("desmontar com o PUT em voo aborta o pedido", async () => {
    const tela = await abrir({ pronto: [preso] });
    await clicar("Estou pronto");
    const sinal = tela.chamadas(URL_PRONTO)[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();
    await avancar();

    expect(sinal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("descobrir o meu assento", () => {
  it("lê a comunidade uma vez, não a cada snapshot", async () => {
    const tela = await abrir();

    await tela.enviar([assento(MEMBRO_1), assento(MEMBRO_2)]);
    await tela.enviar([assento(MEMBRO_1, { ready: true })]);

    expect(botao("Cancelar pronto")).toBeInTheDocument();
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(1);
  });

  it.each<[string, Pedido]>([
    ["500", responde(500, { code: "internal_error" })],
    ["rede", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["member_id inválido", responde(200, detalhe({ member_id: "eu" }))],
  ])("falha (%s): avisa, e tentar de novo recupera", async (_caso, falha) => {
    const tela = await abrir({ detalhes: [falha] });
    expect(screen.getByRole("alert")).toHaveTextContent(SEM_ASSENTO);
    expect(screen.queryByRole("button", { name: "Estou pronto" })).not.toBeInTheDocument();

    await clicar("Tentar de novo");
    await avancar();

    expect(botao("Estou pronto")).toBeEnabled();
    expect(screen.queryByText(SEM_ASSENTO)).not.toBeInTheDocument();
    expect(tela.chamadas(URL_DETALHE)).toHaveLength(2);
  });

  it("desiste da leitura em 10 s", async () => {
    await abrir({ detalhes: [preso] });

    await avancar(9_999);
    expect(screen.queryByText(SEM_ASSENTO)).not.toBeInTheDocument();

    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(SEM_ASSENTO);
  });

  it("sessão expirada: texto de sessão e sem botão", async () => {
    await abrir({ detalhes: [responde(403, { code: "not_authenticated" })] });

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("404 (deixou de ser membro): nada no lugar do botão", async () => {
    const tela = await abrir({ detalhes: [responde(404, { code: "not_found" })] });

    expect(tela.chamadas(URL_DETALHE)).toHaveLength(1);
    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("community_id que não é UUID não vira URL", async () => {
    const tela = await abrir({ comunidade: "../invites" });

    expect(screen.getByRole("alert")).toHaveTextContent(SEM_ASSENTO);
    expect(
      tela.fetchFalso.mock.calls.filter(([url]) => String(url).startsWith("/api/communities/")),
    ).toHaveLength(0);
  });

  it("desmontar com a leitura em voo aborta o pedido", async () => {
    const tela = await abrir({ detalhes: [preso] });
    const sinal = tela.chamadas(URL_DETALHE)[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();
    await avancar();

    expect(sinal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

type Acao = "entrar" | "sair";

const ACOES = {
  // Para entrar não estou sentado; para sair, estou.
  entrar: {
    rotulo: "Entrar no lobby",
    url: URL_ENTRAR,
    antes: [assento(MEMBRO_2)],
    feito: [assento(MEMBRO_2), assento(MEMBRO_1)],
  },
  sair: {
    rotulo: "Sair do lobby",
    url: URL_SAIR,
    antes: [assento(MEMBRO_2), assento(MEMBRO_1)],
    feito: [assento(MEMBRO_2)],
  },
} as const;

/** Abre a tela no estado anterior à ação, com o pedido dela trocado por `pedidos`. */
function abrirPara(acao: Acao, pedidos: Pedido[] = [], extras: { csrf?: Pedido } = {}) {
  return abrir({
    assentos: [...ACOES[acao].antes],
    ...(acao === "entrar" ? { entrar: pedidos } : { sair: pedidos }),
    ...extras,
  });
}

describe("entrar e sair do lobby", () => {
  it.each<Acao>(["entrar", "sair"])(
    "%s: pede o token e manda o POST sem corpo, com o cabeçalho",
    async (acao) => {
      const { rotulo, url } = ACOES[acao];
      const tela = await abrirPara(acao);

      await clicar(rotulo);

      expect(
        tela.fetchFalso.mock.calls
          .map(([alvo]) => String(alvo))
          .filter((alvo) => alvo === URL_CSRF || alvo === url),
      ).toEqual([URL_CSRF, url]);
      const init = tela.chamadas(url)[0]?.[1];
      expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
      expect(init?.headers).toEqual({ Accept: "application/json", "X-CSRFToken": TOKEN });
      expect(init?.body).toBeUndefined();
      expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    },
  );

  it("10/10 sem mim: 'Lobby cheio.' no lugar do botão; alguém sai e ele volta", async () => {
    const tela = await abrir({ assentos: outros(10) });

    expect(screen.getByText("10/10 jogadores")).toBeInTheDocument();
    expect(screen.getByText(CHEIO)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    await tela.enviar(outros(9));

    expect(botao("Entrar no lobby")).toBeEnabled();
    expect(screen.queryByText(CHEIO)).not.toBeInTheDocument();
  });

  it("10/10 comigo: posso sair, sem 'Lobby cheio.'", async () => {
    await abrir({ assentos: [assento(MEMBRO_1), ...outros(9)] });

    expect(botao("Sair do lobby")).toBeEnabled();
    expect(screen.queryByText(CHEIO)).not.toBeInTheDocument();
  });

  it("entro: a resposta não muda a tela; o snapshot traz o pronto e o sair", async () => {
    const tela = await abrirPara("entrar");

    await clicar("Entrar no lobby");

    expect(botao("Entrar no lobby")).toBeEnabled();

    await tela.enviar([...ACOES.entrar.feito]);

    expect(botao("Estou pronto")).toBeEnabled();
    expect(botao("Sair do lobby")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Entrar no lobby" })).not.toBeInTheDocument();
  });

  it("o aviso de encerramento só aparece quando sou a única pessoa sentada", async () => {
    const tela = await abrir();
    expect(botao("Sair do lobby")).toBeEnabled();
    expect(screen.getByText(ENCERRA)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await tela.enviar([assento(MEMBRO_1), assento(MEMBRO_2)]);

    expect(screen.queryByText(ENCERRA)).not.toBeInTheDocument();

    await tela.enviar([assento(MEMBRO_1)]);

    expect(screen.getByText(ENCERRA)).toBeInTheDocument();
  });

  it("não sentado, com uma pessoa só: sem aviso de encerramento", async () => {
    await abrir({ assentos: [assento(MEMBRO_2)] });

    expect(botao("Entrar no lobby")).toBeEnabled();
    expect(screen.queryByText(ENCERRA)).not.toBeInTheDocument();
  });

  it("saio por último e o lobby é apagado: 'Lobby encerrado.', sem botões", async () => {
    const tela = await abrir();
    await clicar("Sair do lobby");

    await act(async () => {
      tela.stream.enviar(eventoSse({ lobby: null }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(tela.chamadas(URL_SAIR)).toHaveLength(1);
    expect(screen.getByText("Lobby encerrado.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Minhas comunidades" })).toHaveAttribute("href", "/");
  });

  const RECUSAS: [string, Pedido][] = [
    ["403 de CSRF", responde(403, { code: "permission_denied" })],
    ["404", responde(404, { code: "not_found" })],
    ["409", responde(409, { code: "lobby_full" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["rede", () => Promise.reject(new TypeError("Failed to fetch"))],
  ];

  describe.each<Acao>(["entrar", "sair"])("falhas ao %s", (acao) => {
    const { rotulo, url, antes, feito } = ACOES[acao];

    it.each(RECUSAS)("POST recusado (%s): texto genérico e o botão volta", async (_c, pedido) => {
      const tela = await abrirPara(acao, [pedido]);

      await clicar(rotulo);

      expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
      expect(botao(rotulo)).toBeEnabled();
      expect(tela.chamadas(url)).toHaveLength(1);
    });

    it("token não obtido: texto genérico e nenhum POST", async () => {
      const tela = await abrirPara(acao, [], { csrf: responde(200, {}) });

      await clicar(rotulo);

      expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
      expect(tela.chamadas(url)).toHaveLength(0);
    });

    it("desiste em 10 s, aborta o pedido e libera o botão", async () => {
      const tela = await abrirPara(acao, [preso]);
      await clicar(rotulo);

      await avancar(9_999);
      expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
      expect(botao(rotulo)).toBeDisabled();

      await avancar(1);

      expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
      expect(botao(rotulo)).toBeEnabled();
      expect(tela.chamadas(url)[0]?.[1]?.signal?.aborted).toBe(true);
    });

    it("sessão expirada: o texto toma o lugar dos botões", async () => {
      await abrirPara(acao, [responde(403, { code: "not_authenticated" })]);

      await clicar(rotulo);

      expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("o aviso some quando o snapshot mostra o pedido, e não volta", async () => {
      const tela = await abrirPara(acao, [responde(500, {})]);
      await clicar(rotulo);
      expect(screen.getByText(FALHA)).toBeInTheDocument();

      await tela.enviar([...feito]);
      expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

      await tela.enviar([...antes]);
      expect(botao(rotulo)).toBeEnabled();
      expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    });

    it("o aviso fica num snapshot que não muda a minha situação", async () => {
      const tela = await abrirPara(acao, [responde(500, {})]);
      await clicar(rotulo);

      await tela.enviar([...antes, ...outros(1)]);

      expect(botao(rotulo)).toBeEnabled();
      expect(screen.getByText(FALHA)).toBeInTheDocument();
    });

    it("snapshot com o pedido feito antes do erro: o aviso não aparece", async () => {
      const post = adiado();
      const tela = await abrirPara(acao, [post.pedido]);
      await clicar(rotulo);
      await tela.enviar([...feito]);

      await act(async () => {
        post.rejeitar(new TypeError("Failed to fetch"));
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(screen.getByRole("button", { name: ACOES[acao === "entrar" ? "sair" : "entrar"].rotulo }))
        .toBeEnabled();
      expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    });

    it("desabilitado com o pedido em voo e enquanto o stream reconecta", async () => {
      const post = adiado();
      const tela = await abrirPara(acao, [post.pedido]);
      await clicar(rotulo);
      for (const um of screen.getAllByRole("button")) expect(um).toBeDisabled();

      await act(async () => {
        post.resolver(new Response(null, { status: 204 }));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(botao(rotulo)).toBeEnabled();

      await act(async () => {
        tela.stream.fechar();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(botao(rotulo)).toBeDisabled();
    });

    it("desmontar com o POST em voo aborta o pedido", async () => {
      const tela = await abrirPara(acao, [preso]);
      await clicar(rotulo);
      const sinal = tela.chamadas(url)[0]?.[1]?.signal;
      expect(sinal?.aborted).toBe(false);

      tela.unmount();
      await avancar();

      expect(sinal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("o snapshot confirma o pedido com o POST em voo: o pedido não é abortado", async () => {
      const tela = await abrirPara(acao, [preso]);
      await clicar(rotulo);
      const sinal = tela.chamadas(url)[0]?.[1]?.signal;

      await tela.enviar([...feito]);

      expect(sinal?.aborted).toBe(false);
      for (const um of screen.getAllByRole("button")) expect(um).toBeDisabled();
    });
  });

  it("entrar falha e o lobby enche: fica só 'Lobby cheio.'", async () => {
    const tela = await abrir({
      assentos: outros(9),
      entrar: [responde(409, { code: "lobby_full" })],
    });
    await clicar("Entrar no lobby");
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await tela.enviar(outros(10));

    expect(screen.getByText(CHEIO)).toBeInTheDocument();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("repito a última saída com a tela parada e vem 404: texto genérico", async () => {
    const tela = await abrir({
      sair: [
        () => Promise.resolve(new Response(null, { status: 204 })),
        responde(404, { code: "not_found" }),
      ],
    });
    await clicar("Sair do lobby");
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await clicar("Sair do lobby");

    expect(tela.chamadas(URL_SAIR)).toHaveLength(2);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("sair falha e depois marco pronto: o aviso some no clique", async () => {
    await abrir({ sair: [responde(500, {})], pronto: [preso] });
    await clicar("Sair do lobby");
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await clicar("Estou pronto");

    expect(botao("Sair do lobby")).toBeDisabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("sair falha depois de o meu pronto mudar: o aviso aparece", async () => {
    const post = adiado();
    const tela = await abrir({ sair: [post.pedido] });
    await clicar("Sair do lobby");
    await tela.enviar([assento(MEMBRO_1, { ready: true })]);

    await act(async () => {
      post.rejeitar(new TypeError("Failed to fetch"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao("Sair do lobby")).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("já pronto e só eu: posso sair, e o aviso de encerramento aparece", async () => {
    const tela = await abrir({ meuPronto: true });
    expect(botao("Cancelar pronto")).toBeEnabled();
    expect(screen.getByText(ENCERRA)).toBeInTheDocument();

    await clicar("Sair do lobby");

    expect(tela.chamadas(URL_SAIR)).toHaveLength(1);
  });

  it("cancelar o pronto falha: o aviso fica até o snapshot mostrar o cancelamento", async () => {
    const tela = await abrir({ meuPronto: true, pronto: [responde(500, {})] });
    await clicar("Cancelar pronto");

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await tela.enviar([assento(MEMBRO_1, { ready: false })]);

    expect(botao("Estou pronto")).toBeEnabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("o pronto falha e perco o assento: o aviso some", async () => {
    const tela = await abrir({ pronto: [responde(500, {})] });
    await clicar("Estou pronto");
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await tela.enviar([assento(MEMBRO_2)]);

    expect(botao("Entrar no lobby")).toBeEnabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("perco o assento com o pronto em voo: 'Entrar no lobby' espera a resposta", async () => {
    const tela = await abrir({ pronto: [preso] });
    await clicar("Estou pronto");
    const sinal = tela.chamadas(URL_PRONTO)[0]?.[1]?.signal;

    await tela.enviar([assento(MEMBRO_2)]);

    expect(botao("Entrar no lobby")).toBeDisabled();
    expect(sinal?.aborted).toBe(false);
  });
});

describe("encerrar o lobby", () => {
  const semBotao = (nome: string) =>
    expect(screen.queryByRole("button", { name: nome })).not.toBeInTheDocument();
  const nomes = () => botoesDeAcao().map((um) => um.textContent);
  const donaDaComunidade = responde(200, detalhe({ role: "owner" }));

  /** Eu abri o lobby e estou sozinho nele. */
  const abrirComoQuemAbriu = (opcoes: Parameters<typeof abrir>[0] = {}) =>
    abrir({ criadoPor: MEMBRO_1, ...opcoes });

  async function encerrar() {
    await clicar(ENCERRAR);
    await clicar(CONFIRMAR);
  }

  async function apagarLobby(tela: Awaited<ReturnType<typeof abrir>>) {
    await act(async () => {
      tela.stream.enviar(eventoSse({ lobby: null }));
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  it("quem abriu vê o botão depois de 'Sair do lobby'", async () => {
    await abrirComoQuemAbriu();

    expect(nomes()).toEqual(["Estou pronto", "Sair do lobby", SORTEAR, INICIAR, ENCERRAR]);
    expect(screen.queryByText(APAGA)).not.toBeInTheDocument();
  });

  it("a dona da comunidade vê o botão em lobby de outra pessoa", async () => {
    await abrir({ detalhes: [donaDaComunidade] });

    expect(botao(ENCERRAR)).toBeEnabled();
  });

  it("membro comum que não abriu não vê o botão", async () => {
    await abrir();

    expect(botao("Sair do lobby")).toBeEnabled();
    semBotao(ENCERRAR);
  });

  it("abri e estou fora: o botão vem junto de 'Entrar no lobby'", async () => {
    await abrirComoQuemAbriu({ assentos: [assento(MEMBRO_2)] });

    expect(nomes()).toEqual(["Entrar no lobby", SORTEAR, INICIAR, ENCERRAR]);
  });

  it("abri e o lobby está cheio sem mim: o botão fica com 'Lobby cheio.'", async () => {
    await abrirComoQuemAbriu({ assentos: outros(10) });

    expect(screen.getByText(CHEIO)).toBeInTheDocument();
    expect(nomes()).toEqual([SORTEAR, INICIAR, ENCERRAR]);
  });

  it("o primeiro clique só mostra a confirmação", async () => {
    const tela = await abrirComoQuemAbriu();

    await clicar(ENCERRAR);

    expect(botao(CONFIRMAR)).toBeEnabled();
    expect(nomes()).toEqual(["Estou pronto", "Sair do lobby", SORTEAR, INICIAR, CONFIRMAR, CANCELAR]);
    // A frase vem antes dos botões.
    expect(screen.getByText(APAGA).compareDocumentPosition(botao(CONFIRMAR))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    semBotao(ENCERRAR);
    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);
    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(0);
  });

  // `detail` é a contagem de cliques seguidos: 1 num clique, 0 pelo teclado.
  it.each([2, 3])("o clique %iº de uma sequência rápida não confirma", async (detail) => {
    const tela = await abrirComoQuemAbriu();
    await clicar(ENCERRAR);

    await act(async () => {
      fireEvent.click(botao(CONFIRMAR), { detail });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);
    expect(botao(CONFIRMAR)).toBeEnabled();

    await act(async () => {
      fireEvent.click(botao(CONFIRMAR), { detail: 1 });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(1);
  });

  it("repito o encerramento com a tela parada e vem 404: texto genérico", async () => {
    const tela = await abrirComoQuemAbriu({
      encerrar: [
        () => Promise.resolve(new Response(null, { status: 204 })),
        responde(404, { code: "not_found" }),
      ],
    });
    await encerrar();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await encerrar();

    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(2);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("o stream volta com a confirmação aberta: 'Confirmar' religa", async () => {
    const tela = await abrirComoQuemAbriu();
    await clicar(ENCERRAR);
    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(botao(CONFIRMAR)).toBeDisabled();

    await avancar(1_000);
    await act(async () => {
      tela.segundo.enviar(eventoSse({ lobby: lobby({ created_by: MEMBRO_1 }) }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao(CONFIRMAR)).toBeEnabled();
  });

  it("'Cancelar' volta atrás sem pedir nada", async () => {
    const tela = await abrirComoQuemAbriu();
    await clicar(ENCERRAR);

    await clicar(CANCELAR);

    expect(botao(ENCERRAR)).toBeEnabled();
    semBotao(CONFIRMAR);
    expect(screen.queryByText(APAGA)).not.toBeInTheDocument();
    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);
    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(0);
  });

  it("Confirmar encerramento devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrirComoQuemAbriu({ encerrar: [preso] });
    await clicar(ENCERRAR);

    await clicar(CONFIRMAR);

    expect(botao(ENCERRAR)).toBeDisabled();
    expect(botao(ENCERRAR).parentElement).toHaveFocus();
  });

  it("a falha depois de Confirmar encerramento deixa o foco no bloco de ações", async () => {
    await abrirComoQuemAbriu({ encerrar: [responde(500, { code: "internal_error" })] });
    await clicar(ENCERRAR);

    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(ENCERRAR)).toBeEnabled();
    expect(botao(ENCERRAR).parentElement).toHaveFocus();
  });

  it("confirmar pede o token e manda o POST sem corpo; só o snapshot muda a tela", async () => {
    const tela = await abrirComoQuemAbriu();

    await encerrar();

    expect(
      tela.fetchFalso.mock.calls
        .map(([alvo]) => String(alvo))
        .filter((alvo) => alvo === URL_CSRF || alvo === URL_ENCERRAR),
    ).toEqual([URL_CSRF, URL_ENCERRAR]);
    const init = tela.chamadas(URL_ENCERRAR)[0]?.[1];
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
    expect(init?.headers).toEqual({ Accept: "application/json", "X-CSRFToken": TOKEN });
    expect(init?.body).toBeUndefined();
    expect(botao(ENCERRAR)).toBeEnabled();
    semBotao(CONFIRMAR);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(screen.queryByText("Lobby encerrado.")).not.toBeInTheDocument();

    await apagarLobby(tela);

    expect(screen.getByText("Lobby encerrado.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("com o pedido em voo, tudo desabilitado e um só POST", async () => {
    const tela = await abrirComoQuemAbriu({ encerrar: [preso] });

    await encerrar();

    expect(nomes()).toEqual(["Estou pronto", "Sair do lobby", SORTEAR, INICIAR, ENCERRAR]);
    for (const um of screen.getAllByRole("button")) expect(um).toBeDisabled();
    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(1);
  });

  it.each<[string, Pedido]>([
    ["403", responde(403, { code: "permission_denied" })],
    ["404", responde(404, { code: "not_found" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["rede", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("POST recusado (%s): texto genérico e o botão volta", async (_caso, pedido) => {
    const tela = await abrirComoQuemAbriu({ encerrar: [pedido] });

    await encerrar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(ENCERRAR)).toBeEnabled();
    semBotao(CONFIRMAR);
    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(1);
  });

  it("token não obtido: texto genérico e nenhum POST", async () => {
    const tela = await abrirComoQuemAbriu({ csrf: responde(200, {}) });

    await encerrar();

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(0);
  });

  it("desiste em 10 s, aborta o pedido e libera o botão", async () => {
    const tela = await abrirComoQuemAbriu({ encerrar: [preso] });
    await encerrar();

    await avancar(9_999);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(botao(ENCERRAR)).toBeDisabled();

    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(ENCERRAR)).toBeEnabled();
    expect(tela.chamadas(URL_ENCERRAR)[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("falha comigo fora do lobby: o aviso aparece e fica após outro snapshot", async () => {
    const tela = await abrirComoQuemAbriu({
      assentos: [assento(MEMBRO_2)],
      encerrar: [responde(500, {})],
    });

    await encerrar();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await tela.enviar([assento(MEMBRO_2), assento(MEMBRO_3)]);

    expect(screen.getByText("2/10 jogadores")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("sessão expirada: o texto toma o lugar dos botões", async () => {
    await abrirComoQuemAbriu({ encerrar: [responde(403, { code: "not_authenticated" })] });

    await encerrar();

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("stream cai com a confirmação aberta: só 'Cancelar' fica ativo", async () => {
    const tela = await abrirComoQuemAbriu();
    await clicar(ENCERRAR);
    expect(botao(CONFIRMAR)).toBeEnabled();

    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao(CONFIRMAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeEnabled();

    await clicar(CANCELAR);

    expect(botao(ENCERRAR)).toBeDisabled();
    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(0);
  });

  it("o snapshot nulo chega com o POST em voo: 'Lobby encerrado.', sem aviso", async () => {
    const tela = await abrirComoQuemAbriu({ encerrar: [preso] });
    await encerrar();
    expect(tela.chamadas(URL_ENCERRAR)).toHaveLength(1);

    await apagarLobby(tela);

    expect(screen.getByText("Lobby encerrado.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("depois de uma falha, o clique seguinte tira o aviso", async () => {
    await abrirComoQuemAbriu({ encerrar: [responde(500, {})] });
    await encerrar();
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await clicar(ENCERRAR);

    expect(botao(CONFIRMAR)).toBeEnabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it.each<[string, ReturnType<typeof assento>[]]>([
    ["Estou pronto", [assento(MEMBRO_1)]],
    ["Sair do lobby", [assento(MEMBRO_1)]],
    ["Entrar no lobby", [assento(MEMBRO_2)]],
  ])("clicar em '%s' fecha a confirmação", async (rotulo, assentos) => {
    await abrirComoQuemAbriu({ assentos, pronto: [preso], sair: [preso], entrar: [preso] });
    await clicar(ENCERRAR);
    expect(botao(CONFIRMAR)).toBeEnabled();

    await clicar(rotulo);

    semBotao(CONFIRMAR);
    semBotao(CANCELAR);
    expect(botao(ENCERRAR)).toBeDisabled();
  });

  it.each<[string, unknown]>([
    ["sem role", undefined],
    ["role desconhecido", "admin"],
  ])("resposta %s: sem botão, e o pronto continua", async (_caso, role) => {
    const tela = await abrir({ detalhes: [responde(200, detalhe({ role }))] });

    semBotao(ENCERRAR);
    await clicar("Estou pronto");

    expect(tela.chamadas(URL_PRONTO)).toHaveLength(1);
  });
});

describe("sortear os times", () => {
  const DOIS = [assento(MEMBRO_1), assento(MEMBRO_2)];
  const COM_TIMES = [assento(MEMBRO_1, { team: 2 }), assento(MEMBRO_2, { team: 1 })];
  const semBotao = (nome: string) =>
    expect(screen.queryByRole("button", { name: nome })).not.toBeInTheDocument();
  const nomes = () => botoesDeAcao().map((um) => um.textContent);
  const time = (nome: string) => screen.getByRole("region", { name: nome });

  /** Eu abri o lobby e há duas pessoas sentadas. */
  const abrirParaSortear = (opcoes: Parameters<typeof abrir>[0] = {}) =>
    abrir({ criadoPor: MEMBRO_1, assentos: DOIS, ...opcoes });

  it("quem abriu vê o botão ativo, antes de 'Encerrar lobby'", async () => {
    await abrirParaSortear();

    expect(nomes()).toEqual(["Estou pronto", "Sair do lobby", SORTEAR, INICIAR, ENCERRAR]);
    expect(botao(SORTEAR)).toBeEnabled();
    expect(screen.queryByText(FALTA_GENTE)).not.toBeInTheDocument();
  });

  it("a dona sorteia em lobby de outra pessoa", async () => {
    const tela = await abrir({
      assentos: DOIS,
      detalhes: [responde(200, detalhe({ role: "owner" }))],
    });

    await clicar(SORTEAR);

    expect(tela.chamadas(URL_SORTEAR)).toHaveLength(1);
  });

  it("abri e estou fora com uma pessoa só: apagado com a frase", async () => {
    await abrirParaSortear({ assentos: [assento(MEMBRO_2)] });

    expect(botao(SORTEAR)).toBeDisabled();
    expect(screen.getByText(FALTA_GENTE)).toBeInTheDocument();
  });

  it("a outra pessoa sai antes do clique valer: aviso, frase e botão apagado juntos", async () => {
    const post = adiado();
    const tela = await abrirParaSortear({ sortear: [post.pedido] });
    await clicar(SORTEAR);
    await tela.enviar([assento(MEMBRO_1)]);

    await act(async () => {
      post.resolver(respostaJson(409, { code: "not_enough_players" }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(screen.getByText(FALTA_GENTE)).toBeInTheDocument();
    expect(botao(SORTEAR)).toBeDisabled();
  });

  // Acima dos botões, o aviso os empurraria e o clique repetido cairia em outro.
  it.each<[string, Parameters<typeof abrir>[0]]>([
    ["quem manda", { sortear: [responde(500, {})] }],
    ["membro comum", { criadoPor: MEMBRO_2, pronto: [responde(500, {})] }],
  ])("o aviso de falha vem depois dos botões de ação (%s)", async (quem, opcoes) => {
    await abrirParaSortear(opcoes);

    await clicar(quem === "quem manda" ? SORTEAR : "Estou pronto");

    const aviso = screen.getByRole("alert");
    for (const um of botoesDeAcao()) {
      expect(um.compareDocumentPosition(aviso)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("membro comum não vê o botão nem a frase", async () => {
    await abrir();

    expect(botao("Sair do lobby")).toBeEnabled();
    semBotao(SORTEAR);
    expect(screen.queryByText(FALTA_GENTE)).not.toBeInTheDocument();
  });

  it("com uma pessoa só: apagado com a frase, e acompanha quem senta e sai", async () => {
    const tela = await abrirParaSortear({ assentos: [assento(MEMBRO_1)] });

    expect(botao(SORTEAR)).toBeDisabled();
    expect(screen.getByText(FALTA_GENTE)).toBeInTheDocument();
    await clicar(SORTEAR);
    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);

    await tela.enviar(DOIS);
    expect(botao(SORTEAR)).toBeEnabled();
    expect(screen.queryByText(FALTA_GENTE)).not.toBeInTheDocument();

    await tela.enviar([assento(MEMBRO_1)]);
    expect(botao(SORTEAR)).toBeDisabled();
    expect(screen.getByText(FALTA_GENTE)).toBeInTheDocument();
  });

  it.each<[string, ReturnType<typeof assento>[]]>([
    ["com vaga", [assento(MEMBRO_2), assento(MEMBRO_3)]],
    ["cheio", outros(10)],
  ])("abri e estou fora (%s): posso sortear", async (_caso, assentos) => {
    await abrirParaSortear({ assentos });

    expect(botao(SORTEAR)).toBeEnabled();
  });

  it("pede o token e manda o POST sem corpo; só o snapshot põe os times", async () => {
    const tela = await abrirParaSortear({ sortear: [responde(200, lobby({ seats: COM_TIMES }))] });

    await clicar(SORTEAR);

    expect(
      tela.fetchFalso.mock.calls
        .map(([alvo]) => String(alvo))
        .filter((alvo) => alvo === URL_CSRF || alvo === URL_SORTEAR),
    ).toEqual([URL_CSRF, URL_SORTEAR]);
    const init = tela.chamadas(URL_SORTEAR)[0]?.[1];
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
    expect(init?.headers).toEqual({ Accept: "application/json", "X-CSRFToken": TOKEN });
    expect(init?.body).toBeUndefined();
    expect(time("Time 1")).not.toHaveTextContent("Jogador");
    expect(botao(SORTEAR)).toBeEnabled();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await tela.enviar(COM_TIMES);

    expect(time("Time 1")).toHaveTextContent("Jogador 2");
    expect(time("Time 2")).toHaveTextContent("Jogador 1");
  });

  it("com o pedido em voo, tudo desabilitado e um só POST", async () => {
    const tela = await abrirParaSortear({ sortear: [preso] });

    await clicar(SORTEAR);

    for (const um of screen.getAllByRole("button")) expect(um).toBeDisabled();
    expect(tela.chamadas(URL_SORTEAR)).toHaveLength(1);
  });

  it.each<[string, Pedido]>([
    ["403", responde(403, { code: "permission_denied" })],
    ["404", responde(404, { code: "not_found" })],
    ["409", responde(409, { code: "not_enough_players" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["rede", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("POST recusado (%s): texto genérico e o botão volta", async (_caso, pedido) => {
    const tela = await abrirParaSortear({ sortear: [pedido] });

    await clicar(SORTEAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(SORTEAR)).toBeEnabled();
    expect(tela.chamadas(URL_SORTEAR)).toHaveLength(1);
  });

  it("token não obtido: texto genérico e nenhum POST", async () => {
    const tela = await abrirParaSortear({ csrf: responde(200, {}) });

    await clicar(SORTEAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.chamadas(URL_SORTEAR)).toHaveLength(0);
  });

  it("desiste em 10 s, aborta o pedido e libera o botão", async () => {
    const tela = await abrirParaSortear({ sortear: [preso] });
    await clicar(SORTEAR);

    await avancar(9_999);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(botao(SORTEAR)).toBeDisabled();

    await avancar(1);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(SORTEAR)).toBeEnabled();
    expect(tela.chamadas(URL_SORTEAR)[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("o aviso fica quando chegam times novos e some no clique seguinte", async () => {
    const tela = await abrirParaSortear({ sortear: [responde(500, {}), preso] });
    await clicar(SORTEAR);

    await tela.enviar(COM_TIMES);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await clicar(SORTEAR);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("falha comigo fora do lobby: o aviso aparece e fica", async () => {
    const tela = await abrirParaSortear({
      assentos: [assento(MEMBRO_2), assento(MEMBRO_3)],
      sortear: [responde(500, {})],
    });

    await clicar(SORTEAR);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);

    await tela.enviar([assento(MEMBRO_2), assento(MEMBRO_3, { team: 1 })]);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("sessão expirada: o texto toma o lugar dos botões", async () => {
    await abrirParaSortear({ sortear: [responde(403, { code: "not_authenticated" })] });

    await clicar(SORTEAR);

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("apagado enquanto o stream reconecta", async () => {
    const tela = await abrirParaSortear();
    expect(botao(SORTEAR)).toBeEnabled();

    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao(SORTEAR)).toBeDisabled();
  });

  it("sortear fecha a confirmação de encerrar", async () => {
    await abrirParaSortear({ sortear: [preso] });
    await clicar(ENCERRAR);
    expect(botao(CONFIRMAR)).toBeEnabled();

    await clicar(SORTEAR);

    semBotao(CONFIRMAR);
    expect(botao(ENCERRAR)).toBeDisabled();
  });
});

describe("volta para as comunidades", () => {
  const link = () => screen.getByRole("link", { name: "Minhas comunidades" });

  it("aparece conectando e com o lobby aberto", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((_entrada, init) => preso(init)));
    window.history.replaceState({}, "", `/lobbies/${UUID_LOBBY}`);
    const tela = render(<App />);
    await avancar();

    expect(screen.getByText("Conectando ao lobby…")).toBeInTheDocument();
    expect(link()).toHaveAttribute("href", "/");
    tela.unmount();

    await abrir();

    expect(screen.getByText("1/10 jogadores")).toBeInTheDocument();
    expect(link()).toHaveAttribute("href", "/");
  });

  it("aparece no erro terminal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => Promise.resolve(respostaJson(404, { code: "not_found" }))),
    );
    window.history.replaceState({}, "", `/lobbies/${UUID_LOBBY}`);
    render(<App />);
    await avancar();

    expect(screen.getByRole("alert")).toHaveTextContent("Lobby não encontrado");
    expect(link()).toHaveAttribute("href", "/");
  });
});

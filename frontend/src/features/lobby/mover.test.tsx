import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
const URL_CSRF = "/api/csrf/";
const TOKEN = "t".repeat(64);
const urlDoTime = (memberId: string) => `/api/lobbies/${UUID_LOBBY}/seats/${memberId}/team/`;

const FALHA = "Não foi possível confirmar. Tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const BOTAO_DE_MOVER = /^Mover Jogador/;

type Assento = ReturnType<typeof assento>;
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
  const promessa = new Promise<Response>((res) => {
    resolver = res;
  });
  const pedido: Pedido = () => promessa;
  return { pedido, resolver };
}

/** `quantos` assentos de outras pessoas no `time`. */
const noTime = (time: 1 | 2, quantos: number) =>
  Array.from({ length: quantos }, (_vazio, indice) =>
    assento(`aaaaaaaa-0000-4000-8000-000000000${time}${String(indice).padStart(2, "0")}`, {
      team: time,
    }),
  );

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Lobby com três pessoas: eu (Jogador 1), sem time; o 2 no Time 1; o 3 no Time 2. */
const TRES: Assento[] = [
  assento(MEMBRO_1),
  assento(MEMBRO_2, { team: 1 }),
  assento(MEMBRO_3, { team: 2 }),
];

/** "Eu" sou o `MEMBRO_1`; por padrão fui eu que abri o lobby. */
async function abrir(
  opcoes: {
    assentos?: Assento[];
    criadoPor?: string;
    criadoPorAtivo?: boolean;
    papel?: "owner" | "member";
    detalhes?: Pedido[];
    mover?: Pedido[];
    sortear?: Pedido[];
  } = {},
) {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  const stream = criarStreamSse();
  const segundo = criarStreamSse();
  const conexoes = [stream, segundo];
  const detalhes = [...(opcoes.detalhes ?? [])];
  const movimentos = [...(opcoes.mover ?? [])];
  const sorteios = [...(opcoes.sortear ?? [])];
  const aplicado: Pedido = () => Promise.resolve(respostaJson(200, lobby()));
  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    if (url === URL_EVENTOS) {
      const conexao = conexoes.shift();
      return conexao
        ? Promise.resolve(conexao.resposta)
        : Promise.reject(new Error("conexão de eventos não prevista"));
    }
    if (url === URL_DETALHE) {
      const padrao = responde(200, detalhe({ role: opcoes.papel ?? "member" }));
      return (detalhes.shift() ?? padrao)(init);
    }
    if (url === URL_CSRF) return Promise.resolve(respostaJson(200, { token: TOKEN }));
    if (url.endsWith("/team/")) return (movimentos.shift() ?? aplicado)(init);
    if (url.endsWith("/teams/shuffle/")) return (sorteios.shift() ?? aplicado)(init);
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const enviar = async (assentos: Assento[], por = stream) => {
    const snapshot = lobby({
      seats: assentos,
      created_by: opcoes.criadoPor ?? MEMBRO_1,
      created_by_active: opcoes.criadoPorAtivo ?? true,
    });
    await act(async () => {
      por.enviar(eventoSse({ lobby: snapshot }));
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  window.history.replaceState({}, "", `/lobbies/${UUID_LOBBY}`);
  const tela = render(<App />);
  await avancar();
  await enviar(opcoes.assentos ?? TRES);
  await avancar();

  const chamadas = (url: string) => fetchFalso.mock.calls.filter(([alvo]) => String(alvo) === url);
  const escritas = () =>
    fetchFalso.mock.calls.filter(([, init]) => init?.method === "PUT" || init?.method === "POST");

  return { stream, segundo, enviar, chamadas, escritas, unmount: tela.unmount };
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });
const coluna = (nome: string) => within(screen.getByRole("region", { name: nome }));
const mover = (jogador: number, destino: string) => `Mover Jogador ${jogador} para ${destino}`;

async function clicar(nome: string, detail = 1) {
  await act(async () => {
    fireEvent.click(botao(nome), { detail });
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("quem vê os botões de mover", () => {
  it.each<[string, { criadoPor?: string; papel?: "owner" | "member" }]>([
    ["quem abriu o lobby", {}],
    ["a dona da comunidade", { criadoPor: MEMBRO_2, papel: "owner" }],
  ])("%s", async (_quem, opcoes) => {
    await abrir(opcoes);

    expect(screen.getAllByRole("button", { name: BOTAO_DE_MOVER })).toHaveLength(6);
  });

  it("quem abriu e saiu do lobby continua movendo", async () => {
    await abrir({ assentos: [assento(MEMBRO_2), assento(MEMBRO_3, { team: 1 })] });

    expect(botao("Entrar no lobby")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: BOTAO_DE_MOVER })).toHaveLength(4);
  });

  it("quem abriu, saiu da comunidade e voltou não vê os controles de mando", async () => {
    await abrir({
      criadoPorAtivo: false,
      assentos: [assento(MEMBRO_2), assento(MEMBRO_3, { team: 1 })],
    });

    expect(screen.queryByRole("button", { name: BOTAO_DE_MOVER })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sortear times" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Iniciar partida" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Encerrar lobby" })).not.toBeInTheDocument();
    expect(botao("Entrar no lobby")).toBeInTheDocument();
  });

  it("outro membro vê o quadro sem eles", async () => {
    await abrir({ criadoPor: MEMBRO_2 });

    expect(screen.getByText("3/10 jogadores")).toBeInTheDocument();
    expect(botao("Estou pronto")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: BOTAO_DE_MOVER })).not.toBeInTheDocument();
  });

  it("o quadro aparece enquanto o meu assento carrega, sem botões", async () => {
    await abrir({ detalhes: [preso] });

    expect(screen.getByText("3/10 jogadores")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("o quadro aparece quando não dá para verificar o meu assento", async () => {
    await abrir({ detalhes: [responde(500, { code: "internal_error" })] });

    expect(botao("Tentar de novo")).toBeInTheDocument();
    expect(screen.getByText("3/10 jogadores")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: BOTAO_DE_MOVER })).not.toBeInTheDocument();
  });

  it("cada cartão oferece os outros dois destinos, na sua coluna", async () => {
    await abrir();

    const nomes = (nome: string) =>
      coluna(nome)
        .getAllByRole("button")
        .map((elemento) => [elemento.getAttribute("aria-label"), elemento.textContent]);

    expect(nomes("Sem time")).toEqual([
      [mover(1, "Time 1"), "Time 1"],
      [mover(1, "Time 2"), "Time 2"],
    ]);
    expect(nomes("Time 1")).toEqual([
      [mover(2, "Time 2"), "Time 2"],
      [mover(2, "Sem time"), "Sem time"],
    ]);
    expect(nomes("Time 2")).toEqual([
      [mover(3, "Time 1"), "Time 1"],
      [mover(3, "Sem time"), "Sem time"],
    ]);
  });
});

describe("o envio", () => {
  it("manda um PUT daquele jogador e o cartão só muda com o snapshot", async () => {
    const tela = await abrir();

    await clicar(mover(2, "Time 2"));

    expect(tela.escritas()).toHaveLength(1);
    expect(tela.chamadas(urlDoTime(MEMBRO_2))[0]?.[1]).toMatchObject({
      method: "PUT",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "X-CSRFToken": TOKEN },
      body: JSON.stringify({ team: 2 }),
    });
    expect(coluna("Time 1").getByText("Jogador 2")).toBeInTheDocument();
    expect(coluna("Time 2").queryByText("Jogador 2")).not.toBeInTheDocument();

    await tela.enviar([
      assento(MEMBRO_1),
      assento(MEMBRO_2, { team: 2 }),
      assento(MEMBRO_3, { team: 2 }),
    ]);

    expect(coluna("Time 2").getByText("Jogador 2")).toBeInTheDocument();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  // O id vem do snapshot: sem ser UUID, mudaria o caminho de uma escrita com o meu token.
  it("assento com id que não é UUID não vira URL: avisa e nada é enviado", async () => {
    const tela = await abrir({ assentos: [assento("../ready/?")] });

    await clicar(mover(1, "Time 1"));

    expect(tela.escritas()).toHaveLength(0);
    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);
    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
  });

  it("tirar do time manda team null", async () => {
    const tela = await abrir();

    await clicar(mover(3, "Sem time"));

    expect(tela.chamadas(urlDoTime(MEMBRO_3))[0]?.[1]).toMatchObject({
      body: JSON.stringify({ team: null }),
    });
  });

  it("enquanto vai, todos os botões ficam apagados e só sai um pedido", async () => {
    const tela = await abrir({ mover: [preso] });

    await clicar(mover(1, "Time 1"));

    const botoes = screen.getAllByRole("button");
    expect(botoes.length).toBeGreaterThan(6);
    botoes.forEach((elemento) => expect(elemento).toBeDisabled());
    await clicar(mover(2, "Time 2"));
    expect(tela.escritas()).toHaveLength(1);
  });

  it("outra ação em voo apaga os botões de mover", async () => {
    await abrir({ sortear: [preso] });
    expect(botao(mover(1, "Time 1"))).toBeEnabled();

    await clicar("Sortear times");

    expect(botao(mover(1, "Time 1"))).toBeDisabled();
  });

  it("reconectando, os botões ficam apagados", async () => {
    const tela = await abrir();
    expect(botao(mover(1, "Time 1"))).toBeEnabled();

    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao(mover(1, "Time 1"))).toBeDisabled();
  });

  it("o 2º clique de um clique duplo não envia", async () => {
    const tela = await abrir();

    await clicar(mover(1, "Time 1"), 2);

    expect(tela.escritas()).toHaveLength(0);
  });

  it("pelo teclado (detail 0) envia", async () => {
    const tela = await abrir();

    await clicar(mover(1, "Time 1"), 0);

    expect(tela.escritas()).toHaveLength(1);
  });

  it("sair da tela aborta o pedido em voo", async () => {
    const tela = await abrir({ mover: [preso] });
    await clicar(mover(1, "Time 1"));
    const sinal = tela.chamadas(urlDoTime(MEMBRO_1))[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });
});

describe("time cheio", () => {
  const CHEIO: Assento[] = [assento(MEMBRO_1), assento(MEMBRO_2, { team: 2 }), ...noTime(1, 5)];

  it("só quem está sem time fica barrado no time cheio; o título mostra 5/5", async () => {
    await abrir({ assentos: CHEIO });

    expect(botao(mover(1, "Time 1"))).toBeDisabled();
    expect(botao(mover(1, "Time 2"))).toBeEnabled();
    // Quem está no outro time pode clicar no time cheio (a tela abre a escolha da troca).
    expect(botao(mover(2, "Time 1"))).toBeEnabled();
    expect(botao(mover(2, "Sem time"))).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Time 1 (5/5)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Time 2" })).toBeInTheDocument();
    // Quem está no time cheio sai para os dois lados.
    expect(botao(mover(3, "Time 2"))).toBeEnabled();
    expect(botao(mover(3, "Sem time"))).toBeEnabled();
  });

  it("o Time 2 cheio também barra quem está sem time e mostra 5/5", async () => {
    await abrir({ assentos: [assento(MEMBRO_1), ...noTime(2, 5)] });

    expect(botao(mover(1, "Time 2"))).toBeDisabled();
    expect(botao(mover(1, "Time 1"))).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Time 2 (5/5)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Time 1" })).toBeInTheDocument();
  });

  it("com quatro, o botão vale e o título não conta", async () => {
    await abrir({ assentos: [assento(MEMBRO_1), ...noTime(1, 4)] });

    expect(botao(mover(1, "Time 1"))).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Time 1" })).toBeInTheDocument();
  });

  it("outro membro também vê o 5/5", async () => {
    await abrir({ assentos: CHEIO, criadoPor: MEMBRO_2 });

    expect(screen.getByRole("heading", { name: "Time 1 (5/5)" })).toBeInTheDocument();
  });

  it("sem time nunca fica cheio", async () => {
    const semTime = Array.from({ length: 6 }, (_vazio, indice) =>
      assento(`aaaaaaaa-0000-4000-8000-00000000030${indice}`),
    );

    await abrir({ assentos: [...semTime, assento(MEMBRO_2, { team: 1 })] });

    expect(botao(mover(7, "Sem time"))).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Sem time" })).toBeInTheDocument();
  });
});

describe("falha", () => {
  it.each<[string, Pedido]>([
    ["409 de time cheio", responde(409, { code: "team_full" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["rede", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("%s: avisa abaixo do quadro e libera os botões", async (_caso, resposta) => {
    await abrir({ mover: [resposta] });

    await clicar(mover(1, "Time 1"));

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(FALHA);
    const quadro = screen.getByRole("region", { name: "Time 2" });
    expect(quadro.compareDocumentPosition(aviso) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(botao(mover(1, "Time 1"))).toBeEnabled();
  });

  // No celular o fim do quadro fica fora da tela: o aviso do movimento prende no rodapé.
  it("o aviso do movimento fica preso no rodapé da janela", async () => {
    await abrir({ mover: [responde(500, {})] });

    await clicar(mover(1, "Time 1"));

    expect(screen.getByRole("alert").closest(".aviso-fixo")).not.toBeNull();
    const css = readFileSync(resolve(cwd(), "src/index.css"), "utf8");
    expect(css).toMatch(/\.aviso-fixo \{[^}]*position: sticky;[^}]*bottom: /);
    // Sem isto a faixa transparente ao lado engole cliques (só o navegador mostra).
    expect(css).toMatch(/\.aviso-fixo \{[^}]*width: fit-content;/);
  });

  it("o aviso das outras ações não é preso", async () => {
    await abrir({ sortear: [responde(500, { code: "internal_error" })] });

    await clicar("Sortear times");

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(FALHA);
    expect(aviso.closest(".aviso-fixo")).toBeNull();
  });

  it("o aviso das outras ações continua acima do quadro", async () => {
    await abrir({ sortear: [responde(500, { code: "internal_error" })] });

    await clicar("Sortear times");

    const aviso = screen.getByRole("alert");
    const quadro = screen.getByRole("region", { name: "Sem time" });
    expect(quadro.compareDocumentPosition(aviso) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("um novo movimento apaga o aviso", async () => {
    await abrir({ mover: [responde(500, {}), preso] });
    await clicar(mover(1, "Time 1"));
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await clicar(mover(1, "Time 2"));

    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("sem sessão: o texto de sempre, sem botões, e o quadro fica", async () => {
    await abrir({ mover: [responde(403, { code: "not_authenticated" })] });

    await clicar(mover(1, "Time 1"));

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("3/10 jogadores")).toBeInTheDocument();
  });

  it.each<[string, Assento[]]>([
    [
      "o jogador chegou ao destino",
      [assento(MEMBRO_1, { team: 1 }), assento(MEMBRO_2, { team: 1 })],
    ],
    ["o jogador saiu do lobby", [assento(MEMBRO_2, { team: 1 })]],
    ["o destino encheu", [assento(MEMBRO_1), ...noTime(1, 5)]],
  ])("o aviso some quando %s, e não volta", async (_caso, assentos) => {
    const tela = await abrir({ mover: [responde(500, {})] });
    await clicar(mover(1, "Time 1"));
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await tela.enviar(assentos);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await tela.enviar(TRES);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("o aviso fica quando o snapshot não atende o pedido", async () => {
    const tela = await abrir({ mover: [responde(500, {})] });
    await clicar(mover(1, "Time 1"));

    await tela.enviar([assento(MEMBRO_1, { team: 2 }), ...noTime(1, 4)]);

    expect(screen.getByText(FALHA)).toBeInTheDocument();
  });

  it("snapshot que já atendia antes do erro: nem mostra o aviso", async () => {
    const pendente = adiado();
    const tela = await abrir({ mover: [pendente.pedido] });
    await clicar(mover(1, "Time 1"));
    await tela.enviar([assento(MEMBRO_1, { team: 1 })]);

    await act(async () => {
      pendente.resolver(respostaJson(500, {}));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(botao(mover(1, "Time 2"))).toBeEnabled();
  });
});

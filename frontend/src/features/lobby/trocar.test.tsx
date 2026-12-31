import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "../../App";
import { URL_DETALHE, detalhe } from "../../test/comunidades";
import {
  MEMBRO_1,
  MEMBRO_2,
  UUID_LOBBY,
  assento,
  criarStreamSse,
  eventoSse,
  lobby,
  respostaJson,
} from "../../test/lobby";

const URL_EVENTOS = `/api/lobbies/${UUID_LOBBY}/events/`;
const URL_CSRF = "/api/csrf/";
const URL_TROCA = `/api/lobbies/${UUID_LOBBY}/seats/swap/`;
const TOKEN = "t".repeat(64);

const FALHA = "Não foi possível confirmar. Tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";
const BOTAO_DE_MOVER = /^Mover Jogador /;
const BOTAO_DE_TROCAR = /^Trocar Jogador /;
const FRASE = "Escolha quem troca de time com Jogador 1.";
const PRIMEIRO_DO_TIME1 = "aaaaaaaa-0000-4000-8000-000000000100";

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

/**
 * Times cheios: Jogador 1 (eu, MEMBRO_1) no Time 1; Jogador 2 (MEMBRO_2) no Time 2;
 * Jogadores 3 a 6 no Time 1; Jogadores 7 a 10 no Time 2.
 */
const CHEIO: Assento[] = [
  assento(MEMBRO_1, { team: 1 }),
  assento(MEMBRO_2, { team: 2 }),
  ...noTime(1, 4),
  ...noTime(2, 4),
];

/** A troca de Jogador 1 com Jogador 2 já aplicada. */
const TROCADO: Assento[] = [
  assento(MEMBRO_1, { team: 2 }),
  assento(MEMBRO_2, { team: 1 }),
  ...noTime(1, 4),
  ...noTime(2, 4),
];

/** Só o candidato mudou de time; o Time 2 continua cheio (5 no total). */
const CANDIDATO_MUDOU: Assento[] = CHEIO.map((um) => {
  if (um.member_id === MEMBRO_2) return assento(MEMBRO_2, { team: 1 });
  if (um.member_id === PRIMEIRO_DO_TIME1) return assento(PRIMEIRO_DO_TIME1, { team: 2 });
  return um;
});

async function abrir(
  opcoes: {
    assentos?: Assento[];
    criadoPor?: string;
    papel?: "owner" | "member";
    detalhes?: Pedido[];
    trocas?: Pedido[];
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
  const trocas = [...(opcoes.trocas ?? [])];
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
    if (url === URL_TROCA) return (trocas.shift() ?? aplicado)(init);
    if (url.endsWith("/team/")) return (movimentos.shift() ?? aplicado)(init);
    if (url.endsWith("/teams/shuffle/")) return (sorteios.shift() ?? aplicado)(init);
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const enviar = async (assentos: Assento[], por = stream) => {
    const snapshot = lobby({ seats: assentos, created_by: opcoes.criadoPor ?? MEMBRO_1 });
    await act(async () => {
      por.enviar(eventoSse({ lobby: snapshot }));
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  window.history.replaceState({}, "", `/lobbies/${UUID_LOBBY}`);
  const tela = render(<App />);
  await avancar();
  await enviar(opcoes.assentos ?? CHEIO);
  await avancar();

  const chamadas = (url: string) => fetchFalso.mock.calls.filter(([alvo]) => String(alvo) === url);
  const escritas = () =>
    fetchFalso.mock.calls.filter(([, init]) => init?.method === "PUT" || init?.method === "POST");

  return { stream, segundo, enviar, chamadas, escritas, unmount: tela.unmount };
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });
const coluna = (nome: string) => within(screen.getByRole("region", { name: nome }));
const mover = (jogador: number, destino: string) => `Mover Jogador ${jogador} para ${destino}`;
const trocar = (um: number, outro: number) => `Trocar Jogador ${um} com Jogador ${outro}`;

async function clicar(nome: string, detail = 1) {
  await act(async () => {
    fireEvent.click(botao(nome), { detail });
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("o botão do time cheio", () => {
  it("habilita a troca para quem está no outro time e mostra 5/5", async () => {
    await abrir();

    expect(botao(mover(1, "Time 2"))).toBeEnabled();
    expect(botao(mover(2, "Time 1"))).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Time 1 (5/5)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Time 2 (5/5)" })).toBeInTheDocument();
  });

  it("mantém apagado o time cheio para quem está sem time", async () => {
    await abrir({
      assentos: [assento(MEMBRO_1), assento(MEMBRO_2, { team: 2 }), ...noTime(1, 5)],
    });

    expect(botao(mover(1, "Time 1"))).toBeDisabled();
    // Quem está no outro time abre a escolha da troca; o destino com vaga segue direto.
    expect(botao(mover(2, "Time 1"))).toBeEnabled();
    expect(botao(mover(1, "Time 2"))).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Time 1 (5/5)" })).toBeInTheDocument();
  });

  it("outro membro não vê os botões nem a escolha da troca", async () => {
    await abrir({ criadoPor: MEMBRO_2, papel: "member" });

    expect(screen.getByRole("heading", { name: "Time 1 (5/5)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Time 2 (5/5)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: BOTAO_DE_MOVER })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: BOTAO_DE_TROCAR })).not.toBeInTheDocument();
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
  });
});

describe("a escolha da troca", () => {
  it("clicar no time cheio abre a frase e os jogadores do time, sem enviar nada", async () => {
    const tela = await abrir();

    await clicar(mover(1, "Time 2"));

    expect(screen.getByText(FRASE)).toBeInTheDocument();
    const candidatos = screen.getAllByRole("button", { name: BOTAO_DE_TROCAR });
    expect(candidatos.map((elemento) => elemento.getAttribute("aria-label"))).toEqual([
      "Trocar Jogador 1 com Jogador 2",
      "Trocar Jogador 1 com Jogador 7",
      "Trocar Jogador 1 com Jogador 8",
      "Trocar Jogador 1 com Jogador 9",
      "Trocar Jogador 1 com Jogador 10",
    ]);
    expect(candidatos.map((elemento) => elemento.textContent)).toEqual([
      "Jogador 2",
      "Jogador 7",
      "Jogador 8",
      "Jogador 9",
      "Jogador 10",
    ]);
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
    expect(tela.escritas()).toHaveLength(0);
    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);
  });

  it("a frase e os nomes usam o número de quem está no outro time", async () => {
    await abrir();

    await clicar(mover(2, "Time 1"));

    expect(screen.getByText("Escolha quem troca de time com Jogador 2.")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("button", { name: BOTAO_DE_TROCAR })
        .map((elemento) => elemento.getAttribute("aria-label")),
    ).toEqual([
      "Trocar Jogador 2 com Jogador 1",
      "Trocar Jogador 2 com Jogador 3",
      "Trocar Jogador 2 com Jogador 4",
      "Trocar Jogador 2 com Jogador 5",
      "Trocar Jogador 2 com Jogador 6",
    ]);
  });

  it("Cancelar fecha a escolha sem enviar", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toBeInTheDocument();

    await clicar("Cancelar");

    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
    expect(tela.escritas()).toHaveLength(0);
  });

  it("abrir leva o foco para a frase e Cancelar devolve ao botão do time cheio", async () => {
    await abrir();

    await clicar(mover(1, "Time 2"));

    expect(screen.getByText(FRASE)).toHaveFocus();

    await clicar("Cancelar");

    expect(botao(mover(1, "Time 2"))).toHaveFocus();
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
  });

  it("Cancelar devolve ao gatilho do jogador que abriu a escolha, não ao primeiro do time", async () => {
    await abrir();

    await clicar(mover(3, "Time 2"));

    expect(screen.getByText("Escolha quem troca de time com Jogador 3.")).toHaveFocus();

    await clicar("Cancelar");

    expect(botao(mover(3, "Time 2"))).toHaveFocus();
  });

  it("a escolha aparece depois do quadro no DOM", async () => {
    await abrir();
    const quadro = document.querySelector(".quadro");
    expect(quadro).not.toBeNull();

    await clicar(mover(1, "Time 2"));

    const painel = screen.getByText(FRASE).closest(".acoes");
    expect(painel).not.toBeNull();
    // O layout real (sem o painel deslocar os cards) não é medido no jsdom.
    expect(quadro!.compareDocumentPosition(painel!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(quadro!.contains(painel)).toBe(false);
  });

  it("Cancelar com o gatilho desabilitado foca o bloco de ações do cartão", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toHaveFocus();

    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(botao(mover(1, "Time 2"))).toBeDisabled();

    await clicar("Cancelar");

    expect(botao(mover(1, "Time 2")).parentElement).toHaveFocus();
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
  });

  it("abrir outra escolha troca a frase e Cancelar volta ao último gatilho", async () => {
    await abrir();
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toHaveFocus();

    await clicar(mover(2, "Time 1"));

    expect(screen.getByText("Escolha quem troca de time com Jogador 2.")).toHaveFocus();

    await clicar("Cancelar");

    expect(botao(mover(2, "Time 1"))).toHaveFocus();
  });
});

describe("o envio da troca", () => {
  it("manda POST com a e b, e o cartão só muda com o snapshot", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2));

    expect(tela.chamadas(URL_TROCA)).toHaveLength(1);
    expect(tela.chamadas(URL_TROCA)[0]?.[1]).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "X-CSRFToken": TOKEN },
      body: JSON.stringify({ a: MEMBRO_1, b: MEMBRO_2 }),
    });
    expect(tela.escritas()).toHaveLength(1);
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
    expect(coluna("Time 1").getByText("Jogador 1")).toBeInTheDocument();
    expect(coluna("Time 2").getByText("Jogador 2")).toBeInTheDocument();

    await tela.enviar(TROCADO);

    expect(coluna("Time 2").getByText("Jogador 1")).toBeInTheDocument();
    expect(coluna("Time 1").getByText("Jogador 2")).toBeInTheDocument();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("o 2º clique de um clique duplo no candidato não envia", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2), 2);

    expect(tela.escritas()).toHaveLength(0);
    expect(screen.getByText(FRASE)).toBeInTheDocument();
  });

  it("pelo teclado (detail 0) envia", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2), 0);

    expect(tela.escritas()).toHaveLength(1);
  });

  it("enquanto vai, todos os botões ficam apagados, a escolha fecha e só sai um pedido", async () => {
    const tela = await abrir({ trocas: [preso] });
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toBeInTheDocument();

    await clicar(trocar(1, 2));

    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
    const botoes = screen.getAllByRole("button");
    expect(botoes.length).toBeGreaterThan(6);
    botoes.forEach((elemento) => expect(elemento).toBeDisabled());
    expect(tela.escritas()).toHaveLength(1);
  });

  it("Confirmar a troca devolve o foco ao bloco de ações do cartão enquanto envia", async () => {
    await abrir({ trocas: [preso] });
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2));

    const gatilho = botao(mover(1, "Time 2"));
    expect(gatilho).toBeDisabled();
    expect(gatilho.parentElement).toHaveFocus();
  });

  it("sair da tela aborta o pedido em voo", async () => {
    const tela = await abrir({ trocas: [preso] });
    await clicar(mover(1, "Time 2"));
    await clicar(trocar(1, 2));
    const sinal = tela.chamadas(URL_TROCA)[0]?.[1]?.signal;
    expect(sinal?.aborted).toBe(false);

    tela.unmount();

    expect(sinal?.aborted).toBe(true);
  });

  it("outra ação em voo apaga a escolha", async () => {
    const tela = await abrir({ sortear: [preso] });
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toBeInTheDocument();

    await clicar("Sortear times");

    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
    expect(tela.escritas()).toHaveLength(1);
  });
});

describe("a escolha e o snapshot", () => {
  it("fecha quando o jogador mudou de time, e não volta sozinha", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toBeInTheDocument();

    await tela.enviar(TROCADO);
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();

    await tela.enviar(CHEIO);
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
  });

  it("fecha quando o destino deixou de estar cheio, e não volta sozinha", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toBeInTheDocument();

    await tela.enviar(CHEIO.slice(0, -1));
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();

    await tela.enviar(CHEIO);
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
  });

  it("fechar por snapshot devolve o foco ao gatilho quando ele ainda existe", async () => {
    const tela = await abrir();
    await clicar(mover(1, "Time 2"));
    expect(screen.getByText(FRASE)).toHaveFocus();

    await tela.enviar(CHEIO.slice(0, -1));

    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
    expect(botao(mover(1, "Time 2"))).toHaveFocus();
  });
});

describe("falha da troca", () => {
  it.each<[string, Pedido]>([
    ["400", responde(400, { code: "invalid_request" })],
    ["403", responde(403, { code: "permission_denied" })],
    ["429", responde(429, { code: "throttled" })],
    ["500", responde(500, { code: "internal_error" })],
    ["rede", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("%s: avisa no rodapé, fecha a escolha e religa os botões", async (_caso, resposta) => {
    await abrir({ trocas: [resposta] });
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2));

    const aviso = screen.getByRole("alert");
    expect(aviso).toHaveTextContent(FALHA);
    expect(aviso.closest(".aviso-fixo")).not.toBeNull();
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
    expect(botao(mover(1, "Time 2"))).toBeEnabled();
  });

  it("sem sessão: o texto de sempre, sem botões, e o quadro fica", async () => {
    await abrir({ trocas: [responde(403, { code: "not_authenticated" })] });
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2));

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("10/10 jogadores")).toBeInTheDocument();
  });

  it.each<[string, Assento[]]>([
    ["a troca foi feita", TROCADO],
    ["o jogador saiu do lobby", CHEIO.filter((a) => a.member_id !== MEMBRO_1)],
    ["o candidato saiu do lobby", CHEIO.filter((a) => a.member_id !== MEMBRO_2)],
    [
      "o jogador mudou de time",
      CHEIO.map((a) => (a.member_id === MEMBRO_1 ? assento(MEMBRO_1) : a)),
    ],
    ["o candidato mudou de time", CANDIDATO_MUDOU],
    ["o destino deixou de estar cheio", CHEIO.slice(0, -1)],
  ])("o aviso some quando %s, e não volta", async (_caso, assentos) => {
    const tela = await abrir({ trocas: [responde(500, {})] });
    await clicar(mover(1, "Time 2"));
    await clicar(trocar(1, 2));
    expect(screen.getByText(FALHA)).toBeInTheDocument();

    await tela.enviar(assentos);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();

    await tela.enviar(CHEIO);
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
  });

  it("o aviso fica quando o snapshot não atende o pedido", async () => {
    const tela = await abrir({ trocas: [responde(500, {})] });
    await clicar(mover(1, "Time 2"));
    await clicar(trocar(1, 2));

    await tela.enviar(CHEIO);

    expect(screen.getByText(FALHA)).toBeInTheDocument();
  });
});

describe("ids que não viram URL", () => {
  it("id do jogador que não é UUID: avisa sem pedir token nem trocar", async () => {
    const tela = await abrir({
      assentos: [
        assento("../swap/?", { team: 1 }),
        assento(MEMBRO_2, { team: 2 }),
        ...noTime(1, 4),
        ...noTime(2, 4),
      ],
    });
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2));

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);
    expect(tela.chamadas(URL_TROCA)).toHaveLength(0);
  });

  it("id do candidato que não é UUID: avisa sem pedir token nem trocar", async () => {
    const tela = await abrir({
      assentos: [
        assento(MEMBRO_1, { team: 1 }),
        assento("../swap/?", { team: 2 }),
        ...noTime(1, 4),
        ...noTime(2, 4),
      ],
    });
    await clicar(mover(1, "Time 2"));

    await clicar(trocar(1, 2));

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(tela.chamadas(URL_CSRF)).toHaveLength(0);
    expect(tela.chamadas(URL_TROCA)).toHaveLength(0);
  });
});

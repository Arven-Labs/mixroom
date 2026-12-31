import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { URL_DETALHE, detalhe } from "../../test/comunidades";
import {
  MEMBRO_1,
  MEMBRO_2,
  MEMBRO_3,
  UUID_COMUNIDADE,
  UUID_LOBBY,
  assento,
  criarStreamSse,
  eventoSse,
  lobby,
  respostaJson,
} from "../../test/lobby";
import { LobbyPage } from "./LobbyPage";

const URL_EVENTOS = `/api/lobbies/${UUID_LOBBY}/events/`;
const URL_CSRF = "/api/csrf/";
const URL_PARTIDA = `/api/lobbies/${UUID_LOBBY}/matches/`;
const URL_ENCERRAR = `/api/lobbies/${UUID_LOBBY}/close/`;
const TOKEN = "t".repeat(64);

const INICIAR = "Iniciar partida";
const CONFIRMAR = "Confirmar início";
const ENCERRAR = "Encerrar lobby";
const CONFIRMAR_ENCERRAR = "Confirmar encerramento";
const CANCELAR = "Cancelar";
const FRASE = "Os times são gravados como estão agora.";
const FRASE_ENCERRAR = "Encerrar apaga o lobby para todos.";
const FALTA_TIME = "Cada time precisa de pelo menos um jogador.";
const EM_ANDAMENTO =
  "Já há uma partida em andamento nesta comunidade. Veja na página da comunidade.";
const FALHA = "Não foi possível confirmar. Tente de novo.";
const SESSAO = "Sessão não ativa. Entre novamente.";

type Assento = ReturnType<typeof assento>;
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

/** Eu no Time 1 e outra pessoa no Time 2. */
const PRONTOS: Assento[] = [assento(MEMBRO_1, { team: 1 }), assento(MEMBRO_2, { team: 2 })];
/** Ninguém no Time 2. */
const SEM_O_TIME_2: Assento[] = [assento(MEMBRO_1, { team: 1 }), assento(MEMBRO_2)];
/** Ninguém no Time 1. */
const SEM_O_TIME_1: Assento[] = [assento(MEMBRO_1), assento(MEMBRO_2, { team: 2 })];

async function avancar(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** "Eu" sou o `MEMBRO_1`; por padrão fui eu que abri o lobby. */
async function abrir(
  opcoes: {
    assentos?: Assento[];
    criadoPor?: string;
    papel?: "owner" | "member";
    /** Uma resposta por busca de "meu membro"; a última se repete. */
    detalhes?: Pedido[];
    iniciar?: Pedido[];
  } = {},
) {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  const stream = criarStreamSse();
  const inicios = [...(opcoes.iniciar ?? [])];
  const detalhes = [
    ...(opcoes.detalhes ?? [responde(200, detalhe({ role: opcoes.papel ?? "member" }))]),
  ];
  const criada: Pedido = () => Promise.resolve(respostaJson(201, {}));
  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    if (url === URL_EVENTOS) return Promise.resolve(stream.resposta);
    if (url === URL_DETALHE) {
      const pedido = detalhes.length > 1 ? detalhes.shift() : detalhes[0];
      if (pedido !== undefined) return pedido(init);
    }
    if (url === URL_CSRF) return Promise.resolve(respostaJson(200, { token: TOKEN }));
    if (url === URL_PARTIDA) return (inicios.shift() ?? criada)(init);
    if (url === URL_ENCERRAR) return preso(init);
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);
  const assign = vi.fn<(url: string) => void>();
  vi.stubGlobal("location", { assign });

  const enviar = async (assentos: Assento[]) => {
    const snapshot = lobby({ seats: assentos, created_by: opcoes.criadoPor ?? MEMBRO_1 });
    await act(async () => {
      stream.enviar(eventoSse({ lobby: snapshot }));
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  render(<LobbyPage lobbyId={UUID_LOBBY} />);
  await avancar();
  await enviar(opcoes.assentos ?? PRONTOS);
  await avancar();

  const inicios_ = () => fetchFalso.mock.calls.filter(([alvo]) => String(alvo) === URL_PARTIDA);
  return { stream, enviar, assign, pedidos: inicios_ };
}

const botao = (nome: string) => screen.getByRole("button", { name: nome });
const semBotao = (nome: string) => screen.queryByRole("button", { name: nome });

async function clicar(nome: string, detail = 1) {
  await act(async () => {
    fireEvent.click(botao(nome), { detail });
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function iniciar() {
  await clicar(INICIAR);
  await clicar(CONFIRMAR);
}

const aviso = () => screen.getByRole("alert").textContent;

describe("quem vê Iniciar partida", () => {
  it.each<[string, { criadoPor?: string; papel?: "owner" | "member" }]>([
    ["quem abriu o lobby", {}],
    ["a dona da comunidade", { criadoPor: MEMBRO_2, papel: "owner" }],
  ])("%s", async (_quem, opcoes) => {
    await abrir(opcoes);

    expect(botao(INICIAR)).toBeEnabled();
    expect(screen.queryByText(FALTA_TIME)).not.toBeInTheDocument();
  });

  it("outro membro não vê o botão nem a frase", async () => {
    await abrir({ criadoPor: MEMBRO_2, assentos: SEM_O_TIME_2 });

    expect(botao("Estou pronto")).toBeInTheDocument();
    expect(semBotao(INICIAR)).not.toBeInTheDocument();
    expect(screen.queryByText(FALTA_TIME)).not.toBeInTheDocument();
  });

  it.each<[string, Assento[]]>([
    ["o Time 1", SEM_O_TIME_1],
    ["o Time 2", SEM_O_TIME_2],
  ])("sem ninguém n%s: botão apagado e a frase", async (_time, assentos) => {
    await abrir({ assentos });

    expect(botao(INICIAR)).toBeDisabled();
    expect(screen.getByText(FALTA_TIME)).toBeInTheDocument();
  });
});

describe("confirmar o início", () => {
  it("o primeiro toque só abre a confirmação, e Cancelar volta", async () => {
    const tela = await abrir();

    await clicar(INICIAR);

    expect(screen.getByText(FRASE)).toBeInTheDocument();
    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(botao(CONFIRMAR)).toBeEnabled();
    expect(botao(CONFIRMAR)).toHaveAccessibleDescription(FRASE);
    expect(botao(CANCELAR)).toHaveAccessibleDescription(FRASE);
    expect(semBotao(INICIAR)).not.toBeInTheDocument();
    expect(tela.pedidos()).toHaveLength(0);

    await clicar(CANCELAR);

    expect(botao(INICIAR)).toBeEnabled();
    expect(botao(INICIAR)).toHaveFocus();
    expect(screen.queryByText(FRASE)).not.toBeInTheDocument();
    expect(tela.pedidos()).toHaveLength(0);
  });

  it("Confirmar encerramento: abre com o foco na frase e Cancelar devolve ao botão", async () => {
    await abrir();

    await clicar(ENCERRAR);

    expect(screen.getByText(FRASE_ENCERRAR)).toHaveFocus();
    expect(botao(CONFIRMAR_ENCERRAR)).toHaveAccessibleDescription(FRASE_ENCERRAR);
    expect(botao(CANCELAR)).toHaveAccessibleDescription(FRASE_ENCERRAR);

    await clicar(CANCELAR);

    expect(botao(ENCERRAR)).toHaveFocus();
  });

  it("Confirmar início devolve o foco ao bloco de ações enquanto envia", async () => {
    await abrir({ iniciar: [preso] });

    await clicar(INICIAR);
    await clicar(CONFIRMAR);

    expect(botao(INICIAR)).toBeDisabled();
    expect(botao(INICIAR).parentElement).toHaveFocus();
  });

  it("a falha depois de Confirmar início deixa o foco no bloco de ações", async () => {
    await abrir({ iniciar: [responde(500, { code: "internal_error" })] });

    await clicar(INICIAR);
    await clicar(CONFIRMAR);

    expect(screen.getByRole("alert")).toHaveTextContent(FALHA);
    expect(botao(INICIAR)).toBeEnabled();
    expect(botao(INICIAR).parentElement).toHaveFocus();
  });

  it("confirmar manda um POST com o token e, criada a partida, vai para a comunidade", async () => {
    const tela = await abrir();

    await iniciar();

    expect(tela.pedidos()).toHaveLength(1);
    const init = tela.pedidos()[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ "X-CSRFToken": TOKEN });
    expect(tela.assign.mock.calls).toEqual([[`/communities/${UUID_COMUNIDADE}`]]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("o segundo clique de um clique duplo não confirma", async () => {
    const tela = await abrir();
    await clicar(INICIAR);

    await clicar(CONFIRMAR, 2);

    expect(tela.pedidos()).toHaveLength(0);
    expect(botao(CONFIRMAR)).toBeInTheDocument();
  });

  it("com o pedido em voo, tudo apagado e um só POST", async () => {
    const tela = await abrir({ iniciar: [preso] });

    await iniciar();

    expect(botao(INICIAR)).toBeDisabled();
    for (const um of screen.getAllByRole("button")) expect(um).toBeDisabled();
    expect(tela.pedidos()).toHaveLength(1);
  });

  it("um time esvazia com a confirmação aberta: ela fecha e não volta sozinha", async () => {
    const tela = await abrir();
    await clicar(INICIAR);
    expect(botao(CONFIRMAR)).toBeInTheDocument();

    await tela.enviar(SEM_O_TIME_2);

    expect(semBotao(CONFIRMAR)).not.toBeInTheDocument();
    expect(botao(INICIAR)).toBeDisabled();

    await tela.enviar(PRONTOS);

    expect(botao(INICIAR)).toBeEnabled();
    expect(semBotao(CONFIRMAR)).not.toBeInTheDocument();
  });

  it("fechar por snapshot a confirmação de início devolve o foco ao bloco de ações", async () => {
    const tela = await abrir();
    await clicar(INICIAR);

    await tela.enviar(SEM_O_TIME_2);

    expect(botao(INICIAR)).toBeDisabled();
    expect(botao(INICIAR).parentElement).toHaveFocus();
  });

  it("sem conexão, o botão de iniciar fica apagado", async () => {
    const tela = await abrir();

    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao(INICIAR)).toBeDisabled();
  });

  it("a conexão cai com a confirmação aberta: só Cancelar fica ativo", async () => {
    const tela = await abrir();
    await clicar(INICIAR);
    expect(botao(CONFIRMAR)).toBeEnabled();

    await act(async () => {
      tela.stream.fechar();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(botao(CONFIRMAR)).toBeDisabled();
    expect(botao(CANCELAR)).toBeEnabled();

    await clicar(CANCELAR);

    expect(botao(INICIAR)).toBeDisabled();
    expect(botao(INICIAR).parentElement).toHaveFocus();
  });

  // "Confirmar encerramento" nasceria no lugar do botão tocado: um 2º toque apagaria o lobby.
  it("com a confirmação de início aberta, Encerrar lobby fica apagado até Cancelar", async () => {
    await abrir();
    expect(botao(ENCERRAR)).toBeEnabled();

    await clicar(INICIAR);

    expect(botao(ENCERRAR)).toBeDisabled();
    await clicar(ENCERRAR);
    expect(screen.queryByText(FRASE_ENCERRAR)).not.toBeInTheDocument();
    expect(screen.getByText(FRASE)).toBeInTheDocument();

    await clicar(CANCELAR);

    expect(botao(ENCERRAR)).toBeEnabled();
  });

  it("abrir a de início fecha a de encerramento", async () => {
    await abrir();
    await clicar(ENCERRAR);
    expect(screen.getByText(FRASE_ENCERRAR)).toBeInTheDocument();
    expect(screen.getByText(FRASE_ENCERRAR)).toHaveFocus();

    await clicar(INICIAR);

    expect(screen.getByText(FRASE)).toBeInTheDocument();
    expect(screen.getByText(FRASE)).toHaveFocus();
    expect(screen.queryByText(FRASE_ENCERRAR)).not.toBeInTheDocument();
    expect(semBotao(CONFIRMAR_ENCERRAR)).not.toBeInTheDocument();
  });
});

describe("quando não dá certo", () => {
  it("409 de partida em andamento: o aviso com o link para a comunidade", async () => {
    const tela = await abrir({ iniciar: [responde(409, { code: "match_in_progress" })] });

    await iniciar();

    expect(aviso()).toBe(EM_ANDAMENTO);
    expect(screen.getByRole("link", { name: "página da comunidade" })).toHaveAttribute(
      "href",
      `/communities/${UUID_COMUNIDADE}`,
    );
    expect(botao(INICIAR)).toBeEnabled();
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it("o aviso de partida em andamento some quando peço de novo", async () => {
    await abrir({ iniciar: [responde(409, { code: "match_in_progress" })] });
    await iniciar();
    expect(aviso()).toBe(EM_ANDAMENTO);

    await clicar(INICIAR);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each<[string, Pedido, string]>([
    ["409 de times", responde(409, { code: "teams_not_ready" }), FALTA_TIME],
    ["409 sem código conhecido", responde(409, { code: "outro" }), FALHA],
    ["429", responde(429, { code: "throttled" }), FALHA],
    ["500", responde(500, { code: "internal_error" }), FALHA],
    ["rede", semRede, FALHA],
    ["200 no lugar do 201 (proxy ou manutenção)", responde(200, {}), FALHA],
  ])("%s: avisa e libera os botões", async (_caso, pedido, texto) => {
    const tela = await abrir({ iniciar: [pedido] });

    await iniciar();

    expect(aviso()).toBe(texto);
    expect(botao(INICIAR)).toBeEnabled();
    expect(tela.assign).not.toHaveBeenCalled();
  });

  it("sem sessão: o aviso de sessão e nenhum botão", async () => {
    await abrir({ iniciar: [responde(403, { code: "not_authenticated" })] });

    await iniciar();

    expect(aviso()).toBe(SESSAO);
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("Tentar de novo depois de falha que devolve sessão leva o foco ao aviso", async () => {
    await abrir({
      detalhes: [
        responde(500, { code: "internal_error" }),
        responde(403, { code: "not_authenticated" }),
      ],
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não foi possível verificar se você está neste lobby.",
    );

    await clicar("Tentar de novo");

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("carga inicial com sessão inválida não rouba o foco para o aviso", async () => {
    await abrir({ detalhes: [responde(403, { code: "not_authenticated" })] });

    expect(screen.getByRole("alert")).toHaveTextContent(SESSAO);
    expect(screen.getByRole("alert")).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it.each<[string, Pedido]>([
    ["de times", responde(409, { code: "teams_not_ready" })],
    ["genérico", responde(500, { code: "internal_error" })],
  ])("o aviso %s some quando um time esvazia, e não volta", async (_caso, pedido) => {
    const tela = await abrir({ iniciar: [pedido] });
    await iniciar();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await tela.enviar(SEM_O_TIME_2);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(FALTA_TIME)).toBeInTheDocument();

    await tela.enviar(PRONTOS);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("um time esvazia com o pedido em voo e o 409 chega depois: sem aviso repetido", async () => {
    let responder: (resposta: Response) => void = () => undefined;
    const adiado: Pedido = () =>
      new Promise<Response>((resolver) => {
        responder = resolver;
      });
    const tela = await abrir({ iniciar: [adiado] });
    await iniciar();
    await tela.enviar(SEM_O_TIME_2);

    await act(async () => {
      responder(respostaJson(409, { code: "teams_not_ready" }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(FALTA_TIME)).toBeInTheDocument();
  });

  it("o snapshot não atende o aviso de partida em andamento", async () => {
    const tela = await abrir({ iniciar: [responde(409, { code: "match_in_progress" })] });
    await iniciar();

    await tela.enviar(SEM_O_TIME_2);

    expect(aviso()).toBe(EM_ANDAMENTO);
  });

  it("eu saio de um time e outra pessoa entra: o aviso genérico continua", async () => {
    const tela = await abrir({ iniciar: [responde(500, { code: "internal_error" })] });
    await iniciar();

    await tela.enviar([assento(MEMBRO_3, { team: 1 }), assento(MEMBRO_2, { team: 2 })]);

    expect(aviso()).toBe(FALHA);
  });
});

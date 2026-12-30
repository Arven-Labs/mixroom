/**
 * A página guarda a própria altura antes de se recarregar, para o navegador não voltar ao topo.
 * O jsdom não tem layout: aqui se prova só a fiação; a rolagem se prova no navegador.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  URL_BANIDOS,
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
  semBanidos,
} from "../../test/comunidades";
import { MEMBRO_1, MEMBRO_3, UUID_COMUNIDADE, respostaJson } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

const ID_ABERTA = "aaaaaaaa-1111-4111-8111-111111111111";
const ID_ENCERRADA = "cccccccc-3333-4333-8333-333333333333";
const URL_CONVITES = `/api/communities/${UUID_COMUNIDADE}/invites/`;

const COM_CONTEUDO = 1800;
const SEM_CONTEUDO = 120;

type Pedido = (init: RequestInit | undefined) => Promise<Response>;

const responde =
  (status: number, corpo: unknown): Pedido =>
  () =>
    Promise.resolve(respostaJson(status, corpo));

const preso: Pedido = (init) =>
  new Promise<Response>((_resolver, rejeitar) => {
    init?.signal?.addEventListener("abort", () =>
      rejeitar(new DOMException("Aborted", "AbortError")),
    );
  });

const donaOlha = {
  members: [
    { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-01T00:00:00Z" },
    { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-02T00:00:00Z" },
  ],
};

function partida(id: string, extras: Record<string, unknown> = {}) {
  return {
    id,
    community_id: UUID_COMUNIDADE,
    started_by: MEMBRO_1,
    started_by_active: true,
    started_at: "2027-01-03T17:05:00Z",
    ended_at: "2027-01-03T18:00:00Z",
    map: "de_inferno",
    score1: 13,
    score2: 9,
    source: "manual",
    players: [
      { member_id: MEMBRO_1, team: 1 },
      { member_id: MEMBRO_3, team: 2 },
    ],
    ...extras,
  };
}

const ABERTA = partida(ID_ABERTA, { ended_at: null, map: "", score1: null, score2: null });

interface Opcoes {
  /** Respostas do detalhe em ordem; depois delas a carga fica presa. */
  detalhes?: Pedido[];
  partidas?: Pedido;
  convites?: Pedido;
  escrita?: Pedido;
}

async function avancar() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function abrir(opcoes: Opcoes = {}) {
  vi.useFakeTimers();
  const detalhes = [...(opcoes.detalhes ?? [responde(200, detalhe(donaOlha))])];
  const fetchFalso = vi.fn<typeof fetch>((entrada, init) => {
    const url = String(entrada);
    if (url === URL_DETALHE) return (detalhes.shift() ?? preso)(init ?? undefined);
    if (url === URL_LOBBIES) return Promise.resolve(respostaJson(200, []));
    if (url === URL_BANIDOS) return Promise.resolve(semBanidos());
    if (url === "/api/csrf/") return Promise.resolve(respostaJson(200, { token: "t".repeat(64) }));
    if (url === URL_PARTIDAS) {
      const matches = [ABERTA, partida(ID_ENCERRADA)];
      return (opcoes.partidas ?? responde(200, { matches, next_cursor: null }))(init ?? undefined);
    }
    if (url === URL_CONVITES) {
      if (init?.method === "POST") return (opcoes.escrita ?? preso)(init);
      return (opcoes.convites ?? responde(200, []))(init ?? undefined);
    }
    if (url.startsWith("/api/matches/")) return (opcoes.escrita ?? preso)(init ?? undefined);
    return Promise.reject(new Error(`URL não prevista no teste: ${url}`));
  });
  vi.stubGlobal("fetch", fetchFalso);

  const tela = render(<CommunityPage communityId={UUID_COMUNIDADE} />);
  await avancar();
  return { principal: tela.container.querySelector("main") as HTMLElement };
}

async function clicar(nome: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: nome }), { detail: 1 });
    await vi.advanceTimersByTimeAsync(0);
  });
}

function digitar(time1: string, time2: string, mapa: string) {
  fireEvent.change(screen.getByLabelText("Time 1"), { target: { value: time1 } });
  fireEvent.change(screen.getByLabelText("Time 2"), { target: { value: time2 } });
  fireEvent.change(screen.getByLabelText("Mapa"), { target: { value: mapa } });
}

const guardada = (principal: HTMLElement) =>
  principal.style.getPropertyValue("--altura-guardada");

/** Pela classe, que é o que o CSS procura, e não pelo texto. */
const carregando = () => document.querySelectorAll("main.tela .status");

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      const comConteudo = this.tagName === "MAIN" && this.querySelector("h1") !== null;
      return comConteudo ? COM_CONTEUDO : SEM_CONTEUDO;
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
});

describe("a recarga guarda a altura que a página tinha", () => {
  it.each<[string, Pedido, () => Promise<void>]>([
    [
      "corrigir",
      responde(200, {}),
      async () => {
        await clicar("Corrigir resultado");
        digitar("13", "7", "de_inferno");
        await clicar("Continuar");
        await clicar("Confirmar correção");
      },
    ],
    [
      "registrar",
      responde(200, {}),
      async () => {
        await clicar("Registrar resultado");
        digitar("13", "7", "de_dust2");
        await clicar("Continuar");
        await clicar("Confirmar resultado");
      },
    ],
    [
      "cancelar",
      () => Promise.resolve(new Response(null, { status: 204 })),
      async () => {
        await clicar("Cancelar partida");
        await clicar("Confirmar cancelamento");
      },
    ],
    [
      "Atualizar depois de uma falha",
      responde(500, { code: "internal_error" }),
      async () => {
        await clicar("Cancelar partida");
        await clicar("Confirmar cancelamento");
        await clicar("Atualizar");
      },
    ],
    [
      "convite que responde 404",
      responde(404, { code: "not_found" }),
      async () => {
        await clicar("Gerar convite");
      },
    ],
  ])("%s", async (_caso, escrita, fazer) => {
    const { principal } = await abrir({ escrita });
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(guardada(principal)).toBe("");

    await fazer();

    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(carregando()).toHaveLength(1);
    expect(guardada(principal)).toBe(`${COM_CONTEUDO}px`);
  });

  it("a primeira carga não guarda altura", async () => {
    const { principal } = await abrir({ detalhes: [] });

    expect(carregando()).toHaveLength(1);
    expect(guardada(principal)).toBe("");
  });
});

describe("enquanto falta alguma carga, há um Carregando na página", () => {
  it("partidas pendentes", async () => {
    await abrir({ partidas: preso });

    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(carregando()).toHaveLength(1);
  });

  it("convites pendentes", async () => {
    await abrir({ convites: preso });

    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(carregando()).toHaveLength(1);
  });
});

it("o estilo só aplica a altura guardada enquanto há um Carregando", () => {
  const estilos = readFileSync(resolve(cwd(), "src/index.css"), "utf8");

  // Fora do `<main>`: ligar e desligar `min-height` nele desliga a ancoragem de rolagem.
  expect(estilos).toContain(`
.tela:has(.status)::after {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: var(--altura-guardada, 0);
  pointer-events: none;
}
`);
  expect(estilos.match(/--altura-guardada/g)).toHaveLength(1);
});

// Com o documento mais alto que o `<body>` durante a carga, o degradê recomeçaria no meio da tela.
it("o degradê do fundo não se repete", () => {
  const estilos = readFileSync(resolve(cwd(), "src/index.css"), "utf8");

  expect(estilos).toContain("transparent 18rem) no-repeat,");
});

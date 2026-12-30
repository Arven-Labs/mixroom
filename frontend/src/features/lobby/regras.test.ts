import { describe, expect, it } from "vitest";

import { MEMBRO_1, MEMBRO_2, MEMBRO_3, assento, lobby } from "../../test/lobby";
import {
  ESTADO_INICIAL,
  interpretarEventoDoLobby,
  transicao,
  type EstadoDoLobby,
  type Evento,
} from "./regras";


function estado(sobrescritas: Partial<EstadoDoLobby> = {}): EstadoDoLobby {
  return { ...ESTADO_INICIAL, ...sobrescritas };
}

describe("interpretarEventoDoLobby", () => {
  it("lê um snapshot com o formato do LobbySerializer", () => {
    const valor = lobby({
      seats: [
        assento(MEMBRO_1),
        assento(MEMBRO_2, { ready: true, team: 2 }),
        assento(MEMBRO_3, { team: 1 }),
      ],
    });

    expect(interpretarEventoDoLobby(JSON.stringify({ lobby: valor }))).toEqual({
      tipo: "snapshot",
      lobby: valor,
    });
  });

  it("aceita 10 assentos e recusa 11", () => {
    const base = lobby();
    const assentos = (quantidade: number) =>
      Array.from({ length: quantidade }, (_, i) => assento(`membro-${i}`));

    const dez = interpretarEventoDoLobby(
      JSON.stringify({ lobby: { ...base, seats: assentos(10) } }),
    );
    const onze = interpretarEventoDoLobby(
      JSON.stringify({ lobby: { ...base, seats: assentos(11) } }),
    );

    expect(dez?.tipo).toBe("snapshot");
    expect(onze).toBeNull();
  });

  it("lê lobby null como encerramento", () => {
    expect(interpretarEventoDoLobby('{"lobby":null}')).toEqual({ tipo: "encerrado" });
  });

  it("ignora JSON inválido, sem lobby e com forma errada", () => {
    const base = lobby();

    expect(interpretarEventoDoLobby("{")).toBeNull();
    expect(interpretarEventoDoLobby("null")).toBeNull();
    expect(interpretarEventoDoLobby('{"x":1}')).toBeNull();
    expect(interpretarEventoDoLobby(JSON.stringify({ lobby: { ...base, id: 1 } }))).toBeNull();
    expect(
      interpretarEventoDoLobby(JSON.stringify({ lobby: { ...base, seats: "não é lista" } })),
    ).toBeNull();
    expect(
      interpretarEventoDoLobby(
        JSON.stringify({ lobby: { ...base, seats: [{ ...assento(MEMBRO_1), team: 3 }] } }),
      ),
    ).toBeNull();
    expect(
      interpretarEventoDoLobby(
        JSON.stringify({ lobby: { ...base, seats: [{ ...assento(MEMBRO_1), ready: "sim" }] } }),
      ),
    ).toBeNull();
  });

  it("exige created_by_active booleano", () => {
    const base = lobby();
    const semAtivo = { ...base } as Record<string, unknown>;
    delete semAtivo.created_by_active;

    expect(interpretarEventoDoLobby(JSON.stringify({ lobby: semAtivo }))).toBeNull();
    expect(
      interpretarEventoDoLobby(
        JSON.stringify({ lobby: { ...base, created_by_active: "sim" } }),
      ),
    ).toBeNull();
    const inativo = lobby({ created_by_active: false });
    expect(interpretarEventoDoLobby(JSON.stringify({ lobby: inativo }))).toEqual({
      tipo: "snapshot",
      lobby: inativo,
    });
  });
});

describe("transicao", () => {
  it("abre a tela e zera a tentativa quando chega um snapshot", () => {
    const valor = lobby();
    const antes = estado({
      fase: "reconectando",
      motivo: "rede",
      retryAfterSegundos: 5,
      tentativa: 3,
    });
    const resultado = transicao(antes, { tipo: "snapshot", lobby: valor }, () => 0);

    expect(resultado.acao).toEqual({ tipo: "seguir" });
    expect(resultado.estado).toEqual({
      fase: "aberto",
      lobby: valor,
      motivo: null,
      retryAfterSegundos: null,
      erro: null,
      tentativa: 0,
    });
  });

  it("o snapshot seguinte substitui o lobby e limpa motivo e espera", () => {
    const antigo = lobby();
    const novo = lobby({ created_by: MEMBRO_2, seats: [assento(MEMBRO_2)] });
    const antes = estado({
      fase: "reconectando",
      lobby: antigo,
      motivo: "rede",
      retryAfterSegundos: 5,
      tentativa: 4,
    });

    const resultado = transicao(antes, { tipo: "snapshot", lobby: novo }, () => 0);

    expect(resultado).toEqual({
      estado: {
        fase: "aberto",
        lobby: novo,
        motivo: null,
        retryAfterSegundos: null,
        erro: null,
        tentativa: 0,
      },
      acao: { tipo: "seguir" },
    });
  });

  it("encerra a tela com lobby null e para", () => {
    const antes = estado({ fase: "aberto", lobby: lobby() });

    const resultado = transicao(antes, { tipo: "encerrado" }, () => 0);

    expect(resultado.acao).toEqual({ tipo: "parar" });
    expect(resultado.estado).toEqual({
      fase: "encerrado",
      lobby: null,
      motivo: null,
      retryAfterSegundos: null,
      erro: null,
      tentativa: 0,
    });
  });

  it("depois de encerrado ou em erro, qualquer evento só para", () => {
    for (const antes of [
      estado({ fase: "encerrado", lobby: null }),
      estado({ fase: "erro", erro: "generico", lobby: null }),
    ]) {
      for (const evento of [
        { tipo: "snapshot", lobby: lobby() },
        { tipo: "encerrado" },
        { tipo: "fimDoStream" },
        { tipo: "falha", falha: { tipo: "aguardar", motivo: "rede", retryAfterSegundos: null } },
      ] satisfies Evento[]) {
        const resultado = transicao(antes, evento, () => 0);
        expect(resultado.estado).toEqual(antes);
        expect(resultado.acao).toEqual({ tipo: "parar" });
      }
    }
  });

  it("reconecta no fim do stream com backoff exponencial base 1 s até o teto de 30 s", () => {
    let atual = estado({ fase: "aberto", lobby: lobby() });
    const esperas: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      const resultado = transicao(atual, { tipo: "fimDoStream" }, () => 0);
      expect(resultado.estado.fase).toBe("reconectando");
      expect(resultado.estado.motivo).toBeNull();
      expect(resultado.estado.lobby).toEqual(lobby());
      expect(resultado.acao.tipo).toBe("aguardar");
      if (resultado.acao.tipo === "aguardar") esperas.push(resultado.acao.ms);
      atual = resultado.estado;
    }

    expect(esperas).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it("aplica jitter de até metade da base sem passar de 45 s no teto", () => {
    let atual = estado({ fase: "aberto", lobby: lobby() });
    const esperas: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      const resultado = transicao(atual, { tipo: "fimDoStream" }, () => 1);
      if (resultado.acao.tipo === "aguardar") esperas.push(resultado.acao.ms);
      atual = resultado.estado;
    }

    expect(esperas).toEqual([1500, 3000, 6000, 12000, 24000, 45000, 45000, 45000]);
  });

  it.each(["nao_encontrado", "sessao", "generico"] as const)(
    "falha terminal %s vira erro e para",
    (codigo) => {
      const resultado = transicao(
        estado({ fase: "aberto", lobby: lobby() }),
        { tipo: "falha", falha: { tipo: "terminal", codigo } },
        () => 0,
      );

      expect(resultado.acao).toEqual({ tipo: "parar" });
      expect(resultado.estado).toEqual({
        fase: "erro",
        lobby: null,
        motivo: null,
        retryAfterSegundos: null,
        erro: codigo,
        tentativa: 0,
      });
    },
  );

  it("throttled com Retry-After espera exatamente os segundos do cabeçalho", () => {
    const antes = estado({ fase: "aberto", lobby: lobby() });

    const resultado = transicao(
      antes,
      { tipo: "falha", falha: { tipo: "aguardar", motivo: "throttled", retryAfterSegundos: 7 } },
      () => 1,
    );

    expect(resultado.acao).toEqual({ tipo: "aguardar", ms: 7000 });
    expect(resultado.estado.fase).toBe("reconectando");
    expect(resultado.estado.motivo).toBe("throttled");
    expect(resultado.estado.retryAfterSegundos).toBe(7);
    expect(resultado.estado.lobby).toEqual(lobby());
  });

  it("limita o atraso do Retry-After ao teto do temporizador", () => {
    const resultado = transicao(
      estado({ fase: "aberto", lobby: lobby() }),
      {
        tipo: "falha",
        falha: { tipo: "aguardar", motivo: "throttled", retryAfterSegundos: 2_147_484 },
      },
      () => 0,
    );

    expect(resultado.acao).toEqual({ tipo: "aguardar", ms: 2_147_483_647 });
  });

  it("throttled sem Retry-After cai no backoff normal", () => {
    const resultado = transicao(
      estado({ fase: "aberto", lobby: lobby() }),
      { tipo: "falha", falha: { tipo: "aguardar", motivo: "throttled", retryAfterSegundos: null } },
      () => 0,
    );

    expect(resultado.acao).toEqual({ tipo: "aguardar", ms: 1000 });
    expect(resultado.estado.motivo).toBe("throttled");
    expect(resultado.estado.retryAfterSegundos).toBeNull();
  });

  it.each(["cota", "indisponivel", "rede", "servidor", "outro"] as const)(
    "motivo %s usa backoff e mantém o último snapshot",
    (motivo) => {
      const antes = estado({ fase: "aberto", lobby: lobby() });
      const primeiro = transicao(
        antes,
        { tipo: "falha", falha: { tipo: "aguardar", motivo, retryAfterSegundos: null } },
        () => 0.5,
      );
      expect(primeiro.acao).toEqual({ tipo: "aguardar", ms: 1250 });
      expect(primeiro.estado.fase).toBe("reconectando");
      expect(primeiro.estado.motivo).toBe(motivo);
      expect(primeiro.estado.lobby).toEqual(lobby());

      const segundo = transicao(
        primeiro.estado,
        { tipo: "falha", falha: { tipo: "aguardar", motivo, retryAfterSegundos: null } },
        () => 0,
      );
      expect(segundo.acao).toEqual({ tipo: "aguardar", ms: 2000 });
      expect(segundo.estado.tentativa).toBe(2);
    },
  );
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

import { describe, expect, it } from "vitest";

import { MAX_JOGADORES_NO_LOBBY, MAX_JOGADORES_POR_TIME, MIN_PARA_SORTEAR } from "./tipos";

describe("constantes do contrato", () => {
  it("MIN_PARA_SORTEAR acompanha MIN_TO_SHUFFLE do backend", () => {
    const regras = readFileSync(resolve(cwd(), "../backend/apps/lobbies/rules.py"), "utf8");
    const achado = /^MIN_TO_SHUFFLE\s*=\s*(\d+)\s*$/m.exec(regras);

    expect(achado?.[1]).toBe(String(MIN_PARA_SORTEAR));
  });

  it("MAX_JOGADORES_POR_TIME acompanha MAX_TEAM do backend", () => {
    const regras = readFileSync(resolve(cwd(), "../backend/apps/lobbies/rules.py"), "utf8");
    const achado = /^MAX_TEAM\s*=\s*(\d+)\s*$/m.exec(regras);

    expect(achado?.[1]).toBe(String(MAX_JOGADORES_POR_TIME));
  });

  it("MAX_JOGADORES_NO_LOBBY acompanha MAX_SEATS do backend", () => {
    const regras = readFileSync(resolve(cwd(), "../backend/apps/lobbies/rules.py"), "utf8");
    const achado = /^MAX_SEATS\s*=\s*(\d+)\s*$/m.exec(regras);

    expect(achado?.[1]).toBe(String(MAX_JOGADORES_NO_LOBBY));
  });
});

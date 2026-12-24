import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

import { describe, expect, it } from "vitest";

import { MAX_JOGADORES_NO_LOBBY } from "./tipos";

describe("constantes do contrato", () => {
  it("MAX_JOGADORES_NO_LOBBY acompanha MAX_SEATS do backend", () => {
    const regras = readFileSync(resolve(cwd(), "../backend/apps/lobbies/rules.py"), "utf8");
    const achado = /^MAX_SEATS\s*=\s*(\d+)\s*$/m.exec(regras);

    expect(achado?.[1]).toBe(String(MAX_JOGADORES_NO_LOBBY));
  });
});

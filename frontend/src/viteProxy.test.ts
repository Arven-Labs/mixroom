import { afterEach, describe, expect, it, vi } from "vitest";

import config from "../vite.config";

const AMBIENTE = { command: "serve", mode: "test" } as const;

function alvoDoProxy() {
  const resolvido = config(AMBIENTE);
  const proxy = resolvido.server?.proxy as Record<string, { target: string }> | undefined;

  return proxy;
}

describe("proxy do servidor de desenvolvimento", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("encaminha /api para o backend (porta 8000 por padrão)", () => {
    vi.stubEnv("VITE_BACKEND_URL", undefined);
    const proxy = alvoDoProxy();

    expect(Object.keys(proxy ?? {})).toEqual(["/api"]);
    expect(proxy?.["/api"]).toMatchObject({ target: "http://localhost:8000" });
  });

  it("preserva o Host: o Django compara o Origin da escrita com ele (CSRF)", () => {
    const proxy = alvoDoProxy();

    // A forma de string do Vite liga `changeOrigin`; a de objeto, não.
    expect(typeof proxy?.["/api"]).toBe("object");
    expect(proxy?.["/api"]).not.toHaveProperty("changeOrigin", true);
  });

  it("usa VITE_BACKEND_URL no proxy de /api", () => {
    vi.stubEnv("VITE_BACKEND_URL", "http://127.0.0.1:9000");
    const proxy = alvoDoProxy();

    expect(proxy?.["/api"]).toMatchObject({ target: "http://127.0.0.1:9000" });
  });

  it("trata VITE_BACKEND_URL vazia como ausente", () => {
    vi.stubEnv("VITE_BACKEND_URL", "");
    const proxy = alvoDoProxy();

    expect(proxy?.["/api"]).toMatchObject({ target: "http://localhost:8000" });
  });
});

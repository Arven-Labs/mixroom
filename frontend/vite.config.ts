import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Backend Django em desenvolvimento. O proxy faz o navegador enxergar UMA origem só
// (localhost:5173): sem isso o cookie de sessão não seria enviado ao backend.
// O alvo vem de VITE_BACKEND_URL (variável de ambiente; sem ela, localhost:8000).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, false, "VITE_");
  const BACKEND = env.VITE_BACKEND_URL || "http://localhost:8000";

  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api": { target: BACKEND, changeOrigin: true },
      },
    },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      css: false,
    },
  };
});

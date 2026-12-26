import { useEffect, useState } from "react";

/**
 * Carrega uma vez por montagem; `null` enquanto espera. `carregar` precisa ser estável, senão cada
 * render refaz o pedido. Para tentar de novo, remonte quem usa (`key`).
 */
export function useCarga<T>(
  carregar: (signal: AbortSignal) => Promise<T>,
): T | { tipo: "falha" } | null {
  const [resultado, setResultado] = useState<T | { tipo: "falha" } | null>(null);

  useEffect(() => {
    const controlador = new AbortController();
    carregar(controlador.signal).then(
      (valor) => {
        if (!controlador.signal.aborted) setResultado(() => valor);
      },
      () => {
        if (!controlador.signal.aborted) setResultado({ tipo: "falha" });
      },
    );
    return () => controlador.abort();
  }, [carregar]);

  return resultado;
}

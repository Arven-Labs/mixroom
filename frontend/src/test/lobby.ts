import type { AssentoDoLobby, Lobby } from "../features/lobby/tipos";

export const UUID_LOBBY = "11111111-2222-4333-8444-555555555555";
export const UUID_LOBBY_COM_LETRAS = "a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c";
export const UUID_COMUNIDADE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
export const MEMBRO_1 = "aaaaaaaa-0000-4000-8000-000000000001";
export const MEMBRO_2 = "aaaaaaaa-0000-4000-8000-000000000002";
export const MEMBRO_3 = "aaaaaaaa-0000-4000-8000-000000000003";

export function assento(
  member_id: string,
  sobrescritas: Partial<AssentoDoLobby> = {},
): AssentoDoLobby {
  return {
    member_id,
    ready: false,
    team: null,
    joined_at: "2026-12-24T20:00:01Z",
    ...sobrescritas,
  };
}

export function lobby(sobrescritas: Partial<Lobby> = {}): Lobby {
  return {
    id: UUID_LOBBY,
    community_id: UUID_COMUNIDADE,
    created_by: MEMBRO_1,
    created_by_active: true,
    created_at: "2026-12-24T20:00:00Z",
    seats: [assento(MEMBRO_1)],
    ...sobrescritas,
  };
}

export interface StreamSseDeTeste {
  resposta: Response;
  enviar: (texto: string) => void;
  enviarBytes: (bytes: Uint8Array) => void;
  fechar: () => void;
  falhar: (erro: unknown) => void;
  foiCancelado: () => boolean;
}

export function criarStreamSse(): StreamSseDeTeste {
  let controlador: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelou = false;
  const codificador = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controlador = ctrl;
    },
    cancel() {
      cancelou = true;
    },
  });
  const resposta = new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
  const comControle = (): ReadableStreamDefaultController<Uint8Array> => {
    if (controlador === undefined) {
      throw new Error("stream de teste sem controlador");
    }
    return controlador;
  };
  return {
    resposta,
    enviar(texto) {
      comControle().enqueue(codificador.encode(texto));
    },
    enviarBytes(bytes) {
      comControle().enqueue(bytes);
    },
    fechar() {
      comControle().close();
    },
    falhar(erro) {
      comControle().error(erro);
    },
    foiCancelado() {
      return cancelou;
    },
  };
}

export function respostaJson(
  status: number,
  corpo: unknown,
  cabecalhos: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json", ...cabecalhos },
  });
}

export function eventoSse(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

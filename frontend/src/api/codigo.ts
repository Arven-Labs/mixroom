/** O `{code}` das respostas de erro da API. */

export async function lerCodigo(resposta: Response): Promise<string | null> {
  try {
    const corpo: unknown = await resposta.json();
    if (
      typeof corpo === "object" &&
      corpo !== null &&
      !Array.isArray(corpo) &&
      typeof (corpo as { code?: unknown }).code === "string"
    ) {
      return (corpo as { code: string }).code;
    }
  } catch {
    // Corpo ausente ou não-JSON (proxy, portal): classifica só pelo status.
  }
  return null;
}

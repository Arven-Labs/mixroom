/** O formato de UUID que entra em URL: o das rotas do app e o dos ids vindos da API. */

export const PADRAO_UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const SO_UUID = new RegExp(`^${PADRAO_UUID}$`, "i");

export function ehUuid(valor: unknown): valor is string {
  return typeof valor === "string" && SO_UUID.test(valor);
}

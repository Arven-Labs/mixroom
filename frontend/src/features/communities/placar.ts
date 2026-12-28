/** O placar como foi digitado, lido ou recusado. */

import type { Placar } from "../../api/matches";
import { MAX_PLACAR } from "./limites";

function lerNumero(texto: string): number | null {
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number(texto);
  return numero <= MAX_PLACAR + 1000 ? numero : null;
}

export function lerPlacar(time1: string, time2: string, mapa: string): Placar | null {
  const um = lerNumero(time1);
  const dois = lerNumero(time2);
  const nome = mapa.trim();
  if (um === null || dois === null || nome === "") return null;
  return { time1: um, time2: dois, mapa: nome };
}

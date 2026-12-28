/** Os assentos do lobby por time. Quem manda no lobby passa `controles`, um por cartão. */

import type { ReactNode } from "react";

import {
  MAX_JOGADORES_NO_LOBBY,
  MAX_JOGADORES_POR_TIME,
  type AssentoDoLobby,
  type Lobby,
} from "./tipos";

export type AssentoNumerado = AssentoDoLobby & { numero: number };
type Controles = (assento: AssentoNumerado) => ReactNode;

function Time({
  titulo,
  cheio,
  assentos,
  createdBy,
  controles,
}: {
  titulo: string;
  cheio?: boolean;
  assentos: AssentoNumerado[];
  createdBy: string;
  controles?: Controles;
}) {
  return (
    <section className="time" aria-label={titulo}>
      <h2>{cheio ? `${titulo} (${assentos.length}/${MAX_JOGADORES_POR_TIME})` : titulo}</h2>
      <ul>
        {assentos.map((assento) => (
          <li
            key={assento.member_id}
            className={`assento ${assento.ready ? "assento--pronto" : "assento--aguardando"}`}
          >
            <div className="assento__linha">
              <span className="assento__nome">Jogador {assento.numero}</span>
              <span className="assento__situacao">
                {assento.ready ? "Pronto" : "Aguardando"}
              </span>
            </div>
            {assento.member_id === createdBy ? (
              <span className="assento__marca">Quem abriu</span>
            ) : null}
            {controles?.(assento)}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Quadro({ lobby, controles }: { lobby: Lobby; controles?: Controles }) {
  const numerados: AssentoNumerado[] = lobby.seats.map((assento, indice) => ({
    ...assento,
    numero: indice + 1,
  }));
  const semTime = numerados.filter((assento) => assento.team === null);
  const time1 = numerados.filter((assento) => assento.team === 1);
  const time2 = numerados.filter((assento) => assento.team === 2);
  const comuns = { createdBy: lobby.created_by, controles };

  return (
    <>
      <p className="contagem">
        {lobby.seats.length}/{MAX_JOGADORES_NO_LOBBY} jogadores
      </p>
      <div className="quadro">
        <Time titulo="Sem time" assentos={semTime} {...comuns} />
        <Time
          titulo="Time 1"
          cheio={time1.length >= MAX_JOGADORES_POR_TIME - 1}
          assentos={time1}
          {...comuns}
        />
        <Time
          titulo="Time 2"
          cheio={time2.length >= MAX_JOGADORES_POR_TIME}
          assentos={time2}
          {...comuns}
        />
      </div>
    </>
  );
}

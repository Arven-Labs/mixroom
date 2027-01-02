/** O que registrar e corrigir têm em comum na tela: o formulário e o aviso do envio. */

import { type FormEvent, type ReactNode, useId } from "react";

import { Aviso } from "./Avisos";
import { MAX_MAPA } from "./limites";

const AVISOS = {
  mapa_recusado: "Esse mapa não foi aceito. Digite o nome em vez de colar.",
  falha: "Não foi possível confirmar. Atualize e confira a partida.",
};

/** Só sugestões: o campo aceita qualquer nome. */
const MAPAS = [
  "de_ancient",
  "de_anubis",
  "de_dust2",
  "de_inferno",
  "de_mirage",
  "de_nuke",
  "de_overpass",
  "de_train",
  "de_vertigo",
];

const idDoAvisoDoMapa = (idMapa: string) => `${idMapa}-aviso`;

export interface Digitado {
  time1: string;
  time2: string;
  mapa: string;
}

export function CamposDoResultado({
  digitado,
  aoDigitar,
  podeContinuar,
  aoContinuar,
  voltar,
  idFoco,
  idContinuar,
  idMapa,
  mapaRecusado,
}: {
  digitado: Digitado;
  aoDigitar: (campo: keyof Digitado, valor: string) => void;
  podeContinuar: boolean;
  aoContinuar: () => void;
  voltar: ReactNode;
  /** Recebe o foco ao abrir o formulário (Time 1). */
  idFoco: string;
  /** O botão que abre a confirmação: para onde o foco volta. */
  idContinuar: string;
  /** O campo Mapa: recebe o foco quando o servidor recusa o nome. */
  idMapa: string;
  /** Há aviso de recusa à vista: o campo o tem por descrição e fica marcado como inválido. */
  mapaRecusado: boolean;
}) {
  const id = useId();
  const continuar = (evento: FormEvent) => {
    evento.preventDefault();
    if (podeContinuar) aoContinuar();
  };
  return (
    <form className="formulario partida__formulario" onSubmit={continuar}>
      {(
        [
          ["Time 1", "time1"],
          ["Time 2", "time2"],
        ] as const
      ).map(([rotulo, campo]) => (
        <label key={campo} className="formulario__rotulo">
          {rotulo}
          <input
            id={campo === "time1" ? idFoco : undefined}
            className="formulario__campo"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={3}
            value={digitado[campo]}
            onChange={(evento) => aoDigitar(campo, evento.target.value)}
          />
        </label>
      ))}
      <label className="formulario__rotulo">
        Mapa
        <input
          id={idMapa}
          aria-describedby={mapaRecusado ? idDoAvisoDoMapa(idMapa) : undefined}
          aria-invalid={mapaRecusado || undefined}
          className="formulario__campo"
          type="text"
          autoComplete="off"
          list={`${id}-mapas`}
          maxLength={MAX_MAPA}
          value={digitado.mapa}
          onChange={(evento) => aoDigitar("mapa", evento.target.value)}
        />
      </label>
      <datalist id={`${id}-mapas`}>
        {MAPAS.map((nome) => (
          <option key={nome} value={nome} />
        ))}
      </datalist>
      <div className="acoes" tabIndex={-1}>
        <button
          key="continuar"
          id={idContinuar}
          type="submit"
          className="botao"
          disabled={!podeContinuar}
        >
          Continuar
        </button>
        {voltar}
      </div>
    </form>
  );
}

export function AvisoDoEnvio({
  aviso,
  aoAtualizar,
  bloqueado,
  idMapa,
}: {
  idMapa: string;
  aviso: keyof typeof AVISOS | null;
  aoAtualizar: () => void;
  bloqueado: boolean;
}) {
  if (aviso === null) return null;
  return (
    <Aviso
      texto={AVISOS[aviso]}
      {...(aviso === "mapa_recusado" ? { id: idDoAvisoDoMapa(idMapa) } : {})}
      {...(aviso === "falha"
        ? { aoTentarDeNovo: aoAtualizar, rotulo: "Atualizar", bloqueado }
        : {})}
    />
  );
}

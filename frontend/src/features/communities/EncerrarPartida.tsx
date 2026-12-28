/** Registrar o resultado ou cancelar a partida em andamento: uma confirmação por vez. */

import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import {
  cancelarPartida,
  registrarResultado,
  type Placar,
  type ResultadoDeEncerramento,
} from "../../api/matches";
import { Aviso, SESSAO_INATIVA } from "./Avisos";
import { MAX_MAPA, MAX_PLACAR } from "./limites";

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

function lerNumero(texto: string): number | null {
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number(texto);
  return numero <= MAX_PLACAR ? numero : null;
}

function lerPlacar(time1: string, time2: string, mapa: string): Placar | null {
  const um = lerNumero(time1);
  const dois = lerNumero(time2);
  const nome = mapa.trim();
  if (um === null || dois === null || nome === "") return null;
  return { time1: um, time2: dois, mapa: nome };
}

interface Props {
  matchId: string;
  /** Lobby abrindo, saída ou revogação em voo: trocar de página agora cortaria este envio. */
  bloqueado: boolean;
  /** E o contrário: enquanto este envio está em voo, abrir lobby, sair e convites esperam. */
  aoEnviar: (emVoo: boolean) => void;
  /** Recarrega a página: a partida mudou ou não se sabe se mudou. */
  aoMudar: () => void;
}

type Passo = "botoes" | "formulario" | "resultado" | "cancelamento";

export function EncerrarPartida({ matchId, bloqueado, aoEnviar, aoMudar }: Props) {
  const [passo, setPasso] = useState<Passo>("botoes");
  const [time1, setTime1] = useState("");
  const [time2, setTime2] = useState("");
  const [mapa, setMapa] = useState("");
  const [emVoo, setEmVoo] = useState(false);
  const [aviso, setAviso] = useState<keyof typeof AVISOS | null>(null);
  const [semSessao, setSemSessao] = useState(false);
  const pedidoEmVoo = useRef<AbortController | null>(null);
  const id = useId();

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  const placar = lerPlacar(time1, time2, mapa);
  const desabilitado = emVoo || bloqueado;

  const ir = (proximo: Passo) => {
    setAviso(null);
    setPasso(proximo);
  };

  const enviar = async (pedir: (sinal: AbortSignal) => Promise<ResultadoDeEncerramento>) => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    // Em voo, os dois botões ficam à vista, apagados.
    ir("botoes");
    setEmVoo(true);
    aoEnviar(true);

    let resultado: ResultadoDeEncerramento;
    try {
      resultado = await pedir(controlador.signal);
    } catch {
      return; // só rejeita quando o componente saiu da tela
    }
    if (controlador.signal.aborted) return;
    setEmVoo(false);
    aoEnviar(false);

    if (resultado.tipo === "ok") aoMudar();
    else if (resultado.tipo === "sessao") setSemSessao(true);
    else {
      // O digitado fica: é só corrigir o nome.
      if (resultado.tipo === "mapa_recusado") setPasso("formulario");
      setAviso(resultado.tipo);
    }
  };

  const continuar = (evento: FormEvent) => {
    evento.preventDefault();
    if (placar !== null && !desabilitado) ir("resultado");
  };

  // O 2º clique de um clique duplo no botão anterior poderia cair na confirmação.
  const confirmar = (
    detail: number,
    pedir: (sinal: AbortSignal) => Promise<ResultadoDeEncerramento>,
  ) => {
    if (detail > 1) return;
    void enviar(pedir);
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} />;

  const voltar = (para: Passo) => (
    <button key="voltar" type="button" className="botao" onClick={() => ir(para)}>
      Voltar
    </button>
  );

  return (
    <>
      {passo === "botoes" ? (
        <div className="acoes">
          <button
            key="registrar"
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={() => { setTime1(""); setTime2(""); setMapa(""); ir("formulario"); }}
          >
            Registrar resultado
          </button>
          <button
            key="cancelar"
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={() => ir("cancelamento")}
          >
            Cancelar partida
          </button>
        </div>
      ) : null}
      {passo === "formulario" ? (
        <form className="formulario partida__formulario" onSubmit={continuar}>
          {(
            [
              ["Time 1", time1, setTime1],
              ["Time 2", time2, setTime2],
            ] as const
          ).map(([rotulo, valor, mudar]) => (
            <label key={rotulo} className="formulario__rotulo">
              {rotulo}
              <input
                className="formulario__campo"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={3}
                value={valor}
                onChange={(evento) => mudar(evento.target.value)}
              />
            </label>
          ))}
          <label className="formulario__rotulo">
            Mapa
            <input
              className="formulario__campo"
              type="text"
              autoComplete="off"
              list={`${id}-mapas`}
              maxLength={MAX_MAPA}
              value={mapa}
              onChange={(evento) => {
                // A recusa era do nome anterior.
                if (aviso === "mapa_recusado") setAviso(null);
                setMapa(evento.target.value);
              }}
            />
          </label>
          <datalist id={`${id}-mapas`}>
            {MAPAS.map((nome) => (
              <option key={nome} value={nome} />
            ))}
          </datalist>
          <div className="acoes">
            <button
              key="continuar"
              type="submit"
              className="botao"
              disabled={desabilitado || placar === null}
            >
              Continuar
            </button>
            {voltar("botoes")}
          </div>
        </form>
      ) : null}
      {passo === "resultado" && placar !== null ? (
        <div className="acoes">
          <p className="vazio acoes__frase">
            {placar.time1} x {placar.time2} em {placar.mapa}. Depois de salvar, não dá para mudar
            por aqui.
          </p>
          <button
            key="confirmar"
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={(evento) =>
              confirmar(evento.detail, (sinal) => registrarResultado(matchId, placar, sinal))
            }
          >
            Confirmar resultado
          </button>
          {voltar("formulario")}
        </div>
      ) : null}
      {passo === "cancelamento" ? (
        <div className="acoes">
          <p className="vazio acoes__frase">A partida é apagada e não entra no histórico.</p>
          <button
            key="confirmar-cancelamento"
            type="button"
            className="botao"
            disabled={desabilitado}
            onClick={(evento) =>
              confirmar(evento.detail, (sinal) => cancelarPartida(matchId, sinal))
            }
          >
            Confirmar cancelamento
          </button>
          {voltar("botoes")}
        </div>
      ) : null}
      {aviso !== null ? (
        <Aviso
          texto={AVISOS[aviso]}
          {...(aviso === "falha"
            ? { aoTentarDeNovo: aoMudar, rotulo: "Atualizar", bloqueado: desabilitado }
            : {})}
        />
      ) : null}
    </>
  );
}

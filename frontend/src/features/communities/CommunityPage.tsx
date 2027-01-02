import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { carregarComunidade, type Comunidade } from "../../api/communities";
import { abrirLobby, type ResultadoDeAbertura } from "../../api/lobbyActions";
import { carregarPartidas } from "../../api/matches";
import { focarSecao, idDaSecao, type AoMudar, type SecaoDaPagina } from "../focoNaSecao";
import { ApagarPartida } from "./ApagarPartida";
import { Aviso, Carregando, MUITAS_TENTATIVAS, SESSAO_INATIVA } from "./Avisos";
import { Banidos } from "./Banidos";
import { ConvitesAtivos, useRevogacao } from "./ConvitesAtivos";
import { CorrigirResultado } from "./CorrigirResultado";
import { EncerrarPartida } from "./EncerrarPartida";
import { ExcluirComunidade } from "./ExcluirComunidade";
import { GerarConvite, useConvite } from "./GerarConvite";
import { RenomearComunidade } from "./RenomearComunidade";
import { Membros } from "./Membros";
import { useModeracao } from "./moderacao";
import { LimparHistorico } from "./LimparHistorico";
import { Historico, PartidaEmAndamento } from "./Partidas";
import { SairDaComunidade, useSaida } from "./SairDaComunidade";
import { useCarga } from "./useCarga";

const AVISOS_DE_ABERTURA = {
  falha: "Não foi possível confirmar. Tente de novo.",
  limite: MUITAS_TENTATIVAS,
};

/** `aoMudar` recarrega a página quando o servidor diz que ela está velha. */
function AbrirLobby({
  communityId,
  aoMudar,
  bloqueado,
  aoEnviar,
}: {
  communityId: string;
  aoMudar: () => void;
  /** Outra escrita em voo: trocar de página agora a cortaria sem aviso. */
  bloqueado: boolean;
  /** E o contrário: enquanto o lobby abre, as outras esperam. */
  aoEnviar: (emVoo: boolean) => void;
}) {
  const [emVoo, setEmVoo] = useState(false);
  const [semSessao, setSemSessao] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const pedidoEmVoo = useRef<AbortController | null>(null);

  useEffect(() => () => pedidoEmVoo.current?.abort(), []);

  const abrir = async () => {
    const controlador = new AbortController();
    pedidoEmVoo.current = controlador;
    setEmVoo(true);
    aoEnviar(true);
    setAviso(null);

    let resultado: ResultadoDeAbertura;
    try {
      resultado = await abrirLobby(communityId, controlador.signal);
    } catch {
      return; // só rejeita quando o componente saiu da tela
    }
    if (controlador.signal.aborted) return;
    // Também no sucesso: o "voltar" do navegador pode restaurar esta tela como está.
    setEmVoo(false);
    // No sucesso quem espera segue esperando: a página do lobby ainda vai carregar e o cortaria.
    if (resultado.tipo !== "ok") aoEnviar(false);

    if (resultado.tipo === "ok") window.location.assign(`/lobbies/${resultado.lobbyId}`);
    else if (resultado.tipo === "sessao") setSemSessao(true);
    else if (resultado.tipo === "ja_aberto" || resultado.tipo === "nao_encontrado") aoMudar();
    else setAviso(AVISOS_DE_ABERTURA[resultado.tipo]);
  };

  if (semSessao) return <Aviso texto={SESSAO_INATIVA} focar />;

  return (
    <>
      {aviso !== null ? <Aviso texto={aviso} /> : null}
      <button
        type="button"
        className="botao"
        disabled={emVoo || bloqueado}
        onClick={() => void abrir()}
      >
        Abrir lobby
      </button>
    </>
  );
}

function Detalhe({
  communityId,
  comunidade,
  aoMudar,
  aoMostrar,
  painelDaDona,
  revogando,
  saida,
  moderacao,
  gerandoConvite,
}: {
  communityId: string;
  comunidade: Comunidade;
  aoMudar: AoMudar;
  aoMostrar: () => void;
  painelDaDona: (
    abrindoLobby: boolean,
    encerrando: boolean,
    renomeando: boolean,
    excluindo: boolean,
  ) => ReactNode;
  gerandoConvite: boolean;
  revogando: boolean;
  saida: ReturnType<typeof useSaida>;
  moderacao: ReturnType<typeof useModeracao>;
}) {
  const [abrindoLobby, setAbrindoLobby] = useState(false);
  const [encerrando, setEncerrando] = useState(false);
  const [renomeando, setRenomeando] = useState(false);
  const [excluindo, setExcluindo] = useState(false);
  useEffect(() => {
    aoMostrar();
  }, [aoMostrar]);
  const carregarAsPartidas = useCallback(
    (signal: AbortSignal) => {
      void carregarPartidas(communityId, signal);
      return carregarPartidas(communityId, signal);
    },
    [communityId],
  );
  const partidas = useCarga(carregarAsPartidas);
  // Só decide o que desenhar: quem autoriza o convite é o servidor.
  const souDona = comunidade.members.some(
    (membro) => membro.member_id === comunidade.member_id && membro.role === "owner",
  );
  // Uma escrita por vez: a recarga (ou a troca de página) de uma cortaria a outra.
  const ocupada =
    abrindoLobby ||
    saida.emVoo ||
    revogando ||
    encerrando ||
    moderacao.emVoo ||
    gerandoConvite ||
    renomeando ||
    excluindo;
  // O que a moderação espera: as outras escritas da responsável. Ela não sai da comunidade.
  const bloqueiaModeracao =
    abrindoLobby || revogando || encerrando || gerandoConvite || renomeando || excluindo;
  return (
    <>
      <header className="cabecalho">
        <h1 id={idDaSecao("titulo")} tabIndex={-1}>
          {comunidade.name}
        </h1>
      </header>
      {souDona ? (
        <RenomearComunidade
          communityId={communityId}
          nomeAtual={comunidade.name}
          bloqueado={ocupada}
          aoEnviar={setRenomeando}
          aoMudar={aoMudar}
        />
      ) : null}
      {comunidade.lobbyId !== null ? (
        <p className="lobby-aberto">
          <a className="botao" href={`/lobbies/${comunidade.lobbyId}`}>
            Ver lobby aberto
          </a>
        </p>
      ) : (
        <>
          <p className="vazio">Nenhum lobby aberto no momento.</p>
          <AbrirLobby
            communityId={communityId}
            aoMudar={aoMudar}
            bloqueado={
              saida.emVoo || revogando || encerrando || moderacao.emVoo || renomeando || excluindo
            }
            aoEnviar={setAbrindoLobby}
          />
        </>
      )}
      {/* O retry recarrega a página, membros antes das partidas: só as partidas, contra uma
          lista de membros velha, poria quem acabou de entrar como "Ex-membro". */}
      <PartidaEmAndamento
        resultado={partidas}
        membros={comunidade.members}
        aoTentarDeNovo={() => aoMudar()}
        bloqueado={abrindoLobby || moderacao.emVoo || renomeando || excluindo}
        acoes={(partida) =>
          souDona ||
          (partida.iniciadaPor === comunidade.member_id && partida.iniciadorAtivo) ? (
            <EncerrarPartida
              matchId={partida.id}
              bloqueado={ocupada}
              aoEnviar={setEncerrando}
              aoMudar={aoMudar}
            />
          ) : null
        }
      />
      {souDona ? painelDaDona(abrindoLobby, encerrando, renomeando, excluindo) : null}
      <Membros
        membros={comunidade.members}
        meuId={comunidade.member_id}
        souDona={souDona}
        moderacao={moderacao}
        bloqueado={bloqueiaModeracao}
      />
      {souDona ? (
        <Banidos
          communityId={communityId}
          moderacao={moderacao}
          bloqueado={bloqueiaModeracao}
        />
      ) : null}
      {souDona ? null : (
        <SairDaComunidade {...saida} bloqueado={abrindoLobby || encerrando} />
      )}
      <Historico
        communityId={communityId}
        resultado={partidas}
        membros={comunidade.members}
        limpar={
          souDona ? (
            <LimparHistorico
              communityId={communityId}
              bloqueado={ocupada}
              aoEnviar={setEncerrando}
              aoMudar={aoMudar}
            />
          ) : null
        }
        acoes={(partida, placar, idDaData) =>
          souDona ? (
            <>
              <CorrigirResultado
                matchId={partida.id}
                atual={placar}
                descritoPor={idDaData}
                bloqueado={ocupada}
                aoEnviar={setEncerrando}
                aoMudar={aoMudar}
              />
              <ApagarPartida
                matchId={partida.id}
                descritoPor={idDaData}
                bloqueado={ocupada}
                aoEnviar={setEncerrando}
                aoMudar={aoMudar}
              />
            </>
          ) : null
        }
      />
      {souDona ? (
        <ExcluirComunidade
          communityId={communityId}
          bloqueado={ocupada}
          aoEnviar={setExcluindo}
        />
      ) : null}
    </>
  );
}

function Conteudo({
  communityId,
  aoTentarDeNovo,
  aoMudar,
  aoMostrar,
  painelDaDona,
  revogando,
  saida,
  moderacao,
  gerandoConvite,
}: {
  communityId: string;
  aoTentarDeNovo: () => void;
  aoMudar: AoMudar;
  aoMostrar: () => void;
  painelDaDona: (
    abrindoLobby: boolean,
    encerrando: boolean,
    renomeando: boolean,
    excluindo: boolean,
  ) => ReactNode;
  gerandoConvite: boolean;
  revogando: boolean;
  saida: ReturnType<typeof useSaida>;
  moderacao: ReturnType<typeof useModeracao>;
}) {
  const carregar = useCallback(
    (signal: AbortSignal) => carregarComunidade(communityId, signal),
    [communityId],
  );
  const resultado = useCarga(carregar);

  if (resultado === null) return <Carregando />;
  if (resultado.tipo === "sessao") return <Aviso texto={SESSAO_INATIVA} />;
  if (resultado.tipo === "nao_encontrado") {
    return <Aviso texto="Comunidade não encontrada ou você não é membro." />;
  }
  if (resultado.tipo === "falha") {
    return (
      <Aviso texto="Não foi possível carregar a comunidade." aoTentarDeNovo={aoTentarDeNovo} />
    );
  }
  return (
    <Detalhe
      communityId={communityId}
      comunidade={resultado.comunidade}
      aoMudar={aoMudar}
      aoMostrar={aoMostrar}
      painelDaDona={painelDaDona}
      revogando={revogando}
      saida={saida}
      moderacao={moderacao}
      gerandoConvite={gerandoConvite}
    />
  );
}

export function CommunityPage({ communityId }: { communityId: string }) {
  const [tentativa, setTentativa] = useState(0);
  // Refazer a lista de convites não remonta a página.
  const [versaoDaLista, setVersaoDaLista] = useState(0);
  const novaBusca = () => setVersaoDaLista((atual) => atual + 1);
  // Enquanto recarrega, a página encolheria para um "Carregando" e o navegador voltaria ao topo.
  // O CSS segura esta altura até a última carga chegar.
  const principal = useRef<HTMLElement>(null);
  const [altura, setAltura] = useState<number | null>(null);
  const focoPendente = useRef<{ secao: SecaoDaPagina; manterPosicao: boolean } | null>(null);
  const recarregar = () => {
    // Antes da troca: depois dela o conteúdo já saiu.
    setAltura(principal.current?.offsetHeight ?? null);
    focoPendente.current = null;
    setTentativa((atual) => atual + 1);
  };
  const consumirFocoPendente = useCallback(() => {
    const alvo = focoPendente.current;
    if (alvo === null) return;
    focoPendente.current = null;
    focarSecao(alvo.secao, alvo.manterPosicao);
  }, []);
  const convite = useConvite(communityId, recarregar, novaBusca);
  const { descartar } = convite;
  const saida = useSaida(communityId);
  const revogacao = useRevogacao(communityId, {
    esquecer: convite.esquecer,
    aoRevogar: convite.limparAvisoDoLimite,
    novaBusca,
    aoMudar: () => aoMudar(),
    aoConfirmarRevogacao: () => focarSecao("convites"),
  });
  const moderacao = useModeracao(communityId, { aoMudar: (secao) => aoMudar(secao) });
  // Aviso que estava na tela é do estado anterior da página; o código fica. No "Tentar de novo" da
  // página em falha não se limpa: o que houver chegou com ela e ainda não apareceu.
  const aoMudar: AoMudar = (secao, manterPosicao = false) => {
    convite.limparAviso();
    saida.limparAviso();
    revogacao.limparAviso();
    moderacao.limparAviso();
    recarregar();
    focoPendente.current = secao === undefined ? null : { secao, manterPosicao };
  };

  // O código não pode voltar com o "voltar": sai da tela antes de o navegador guardar a página
  // (`flushSync`, senão o quadro guardado ainda o teria) e a restaurada recarrega.
  useEffect(() => {
    const aoSair = () => flushSync(descartar);
    const aoMostrar = (evento: PageTransitionEvent) => {
      if (!evento.persisted) return;
      descartar();
      focoPendente.current = null;
      setTentativa((atual) => atual + 1);
    };
    window.addEventListener("pagehide", aoSair);
    window.addEventListener("pageshow", aoMostrar);
    return () => {
      window.removeEventListener("pagehide", aoSair);
      window.removeEventListener("pageshow", aoMostrar);
    };
  }, [descartar]);

  return (
    <main
      ref={principal}
      className="tela"
      style={altura === null ? undefined : ({ "--altura-guardada": `${altura}px` } as CSSProperties)}
    >
      <nav className="voltar">
        <a href="/">Minhas comunidades</a>
      </nav>
      <Conteudo
        key={tentativa}
        communityId={communityId}
        aoTentarDeNovo={recarregar}
        aoMudar={aoMudar}
        aoMostrar={consumirFocoPendente}
        painelDaDona={(abrindoLobby, encerrando, renomeando, excluindo) => (
          <>
            <GerarConvite
              {...convite}
              bloqueado={encerrando || moderacao.emVoo || renomeando || excluindo}
            />
            <ConvitesAtivos
              communityId={communityId}
              versao={versaoDaLista}
              conviteNaTela={convite.conviteId}
              revogacao={revogacao}
              bloqueado={
                abrindoLobby || encerrando || moderacao.emVoo || renomeando || excluindo
              }
              aoTentarDeNovo={novaBusca}
            />
          </>
        )}
        revogando={revogacao.emVoo}
        saida={saida}
        moderacao={moderacao}
        gerandoConvite={convite.emVoo}
      />
    </main>
  );
}

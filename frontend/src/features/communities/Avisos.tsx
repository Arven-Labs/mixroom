/** O que as duas telas de comunidade mostram quando não há o que listar. */

export function Carregando() {
  return (
    <p role="status" aria-live="polite" className="status">
      Carregando…
    </p>
  );
}

export function Aviso({ texto, aoTentarDeNovo }: { texto: string; aoTentarDeNovo?: () => void }) {
  return (
    <>
      <p role="alert" className="aviso">
        {texto}
      </p>
      {aoTentarDeNovo !== undefined ? (
        <button type="button" className="botao" onClick={aoTentarDeNovo}>
          Tentar de novo
        </button>
      ) : null}
    </>
  );
}

export const SESSAO_INATIVA = "Sessão não ativa. Entre novamente.";

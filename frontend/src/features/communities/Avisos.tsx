/** Carregando e aviso de falha, usados pelas telas de comunidade e pelo botão do lobby. */

export function Carregando() {
  return (
    <p role="status" aria-live="polite" className="status">
      Carregando…
    </p>
  );
}

export function Aviso({
  texto,
  aoTentarDeNovo,
  bloqueado = false,
  rotulo = "Tentar de novo",
}: {
  texto: string;
  aoTentarDeNovo?: () => void;
  rotulo?: string;
  /** Tentar de novo agora cortaria um envio em andamento. */
  bloqueado?: boolean;
}) {
  return (
    <>
      <p role="alert" className="aviso">
        {texto}
      </p>
      {aoTentarDeNovo !== undefined ? (
        <button type="button" className="botao" disabled={bloqueado} onClick={aoTentarDeNovo}>
          {rotulo}
        </button>
      ) : null}
    </>
  );
}

export const SESSAO_INATIVA = "Sessão não ativa. Entre novamente.";

export const MUITAS_TENTATIVAS = "Muitas tentativas. Espere um minuto e tente de novo.";

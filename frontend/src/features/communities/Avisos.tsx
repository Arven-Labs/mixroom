/** Carregando e aviso de falha, usados pelas telas de comunidade e pelo botão do lobby. */

import { useEffect, useRef } from "react";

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
  focar = false,
  id,
}: {
  /** Para um campo apontar para o aviso com `aria-describedby`. */
  id?: string;
  texto: string;
  aoTentarDeNovo?: () => void;
  rotulo?: string;
  /** Tentar de novo agora cortaria um envio em andamento. */
  bloqueado?: boolean;
  /** O aviso que substitui os controles recebe o foco ao montar (bloco com `tabIndex={-1}`). */
  focar?: boolean;
}) {
  const bloco = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (focar) bloco.current?.focus();
  }, [focar]);

  return (
    <>
      <p ref={bloco} id={id} role="alert" className="aviso" tabIndex={focar ? -1 : undefined}>
        {texto}
      </p>
      {aoTentarDeNovo !== undefined ? (
        <button
          type="button"
          className="botao"
          disabled={bloqueado}
          onClick={() => aoTentarDeNovo()}
        >
          {rotulo}
        </button>
      ) : null}
    </>
  );
}

export const SESSAO_INATIVA = "Sessão não ativa. Entre novamente.";

export const MUITAS_TENTATIVAS = "Muitas tentativas. Espere um minuto e tente de novo.";

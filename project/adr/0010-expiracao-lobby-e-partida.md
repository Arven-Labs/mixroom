# 0010: Expiração de lobby parado e partida sem resultado

**Data:** 2026-12-30. **Status:** decisão do dono delegada ao Dev (Sessão 58); opção recomendada.

## Contexto
Cada comunidade tem no máximo um lobby aberto e uma partida em andamento. Quem abre um
lobby e some deixa a comunidade sem conseguir abrir outro até quem abriu ou a dona
encerrar; uma partida iniciada sem resultado só sai se quem iniciou ou a dona cancelar
ou registrar o resultado. Se a dona não age, a comunidade fica presa para sempre (P-25).
Não há cron nem fila no projeto (ADR 0004: sem produção, um processo Django).

## Decisão
- **Lobby parado:** expira depois de **12 h sem nenhuma escrita que mude estado**
  (`LOBBY_IDLE_SECONDS = 12 * 60 * 60`, `apps/lobbies/rules.py`). A atividade fica em
  `Lobby.last_activity_at` (migração `0004`, backfill com o instante da migração para dar
  12 h de folga aos lobbies existentes) e é renovada por criar, entrar (vaga nova), sair
  (com vaga restante), marcar pronto com outro valor, sortear, ajustar time para outro
  time e trocar times de times diferentes. Pedido que não muda estado não renova
  (entrar já sentado, sair sem vaga, pronto com o mesmo valor, time já igual, troca no
  mesmo time).
- **Partida sem resultado:** expira **12 h depois do início**
  (`MATCH_OPEN_SECONDS = 12 * 60 * 60`, `apps/matches/rules.py`, relógio =
  `Match.started_at`). Partida encerrada (`ended_at` preenchido) nunca expira.
- **Sem cron, preguiçoso e sob a trava da comunidade:**
  - leituras escondem o expirado: `lobbies_of` (lista), `history_of` (histórico) e
    `_snapshot_sync` (SSE devolve `{"lobby": null}` e fecha);
  - ação sobre expirado devolve 404 `not_found` (como inexistente) e **não apaga** — o
    rollback da transação desfaria a exclusão e o `pg_notify`;
  - a exclusão acontece na abertura da vaga, na mesma transação e trava:
    `create_lobby` chama `sweep_expired_lobby` (apaga o lobby parado e avisa
    `notify_lobby` para fechar os streams) e `start_match` chama `sweep_expired_match`
    (apaga a partida abandonada).
- A linha expirada intocada pode ficar no banco (no máximo 1 lobby e 1 partida aberta
  por comunidade), invisível, até a próxima abertura de vaga ou a cascata de exclusão
  da comunidade.
- Sem mudança de API, serializer ou frontend.

## Alternativas descartadas
- **Prazo absoluto desde a criação do lobby:** apagaria um lobby ativo (gente que
  entrou/marcou pronto há pouco); por isso o relógio é a última atividade.
- **Varredura global em middleware ou comando agendado:** escreveria em toda leitura ou
  exigiria cron/infra nova; o bloqueio só aparece quando alguém disputa a vaga, e a
  leitura já filtra.
- **Só checar em `create_lobby`/`start_match` sem filtrar leituras:** lista, histórico e
  SSE mostrariam lobby/partida fantasmas até alguém tentar abrir.
- **Apagar na recusa:** dentro de `transaction.atomic()`, levantar erro desfaz o DELETE e
  o `pg_notify` não chega ao barramento.
- **Prazo curto (1 h):** arriscaria apagar lobby em uso ou partida ainda rolando; 12 h é
  folga deliberada, e quem manda pode encerrar/cancelar antes.

## Consequências
- Prazos são constantes de `rules.py` (como `HISTORY_MAX`); mudar exige deploy.
- Custo: um `UPDATE` de `last_activity_at` por escrita aceita no lobby e um filtro simples
  nas consultas de lista/histórico/snapshot.
- **Limites:** sem cron, ninguém é avisado no instante exato da expiração se a comunidade
  não tiver escrita — o stream já aberto não recebe `null` no prazo (o teto de
  `SSE_STREAM_MAX_SECONDS`, 600 s, só encerra o stream e o cliente reconecta no fim dele,
  `frontend/src/features/lobby/regras.ts`); na notificação, na varredura ou na reconexão
  enquanto a linha existir, o snapshot devolve `{"lobby": null}`; se a linha já foi
  apagada pela varredura, a reconexão dá 404 como num lobby
  encerrado. Partida expirada some do histórico na próxima leitura; ação numa expirada
  devolve 404 sem apagá-la; a linha intocada permanece no banco até a próxima abertura
  de vaga. Quem quiser manter o lobby vivo renova escrevendo (limitado a 60 ações/min
  por conta); a expiração é limpeza de abandono, não defesa contra abuso — a dona pode
  encerrar, remover ou banir (P-13). A migração de backfill não é exercitada com banco
  populado no CI (sem produção, ADR 0004).

# mixroom: Estado do projeto

## Como usar este arquivo

| Para saber sobre | Leia |
|---|---|
| Visão geral, princípios, decisões e status | `OVERVIEW.md` |
| O planejamento do dono, com os avisos do que mudou depois (faz o papel de `SPEC.md`) | `PLANEJAMENTO.md` |
| Decisões em aberto | `PENDING.md` |
| Decisões tomadas e seus motivos | `adr/` |
| Log de sessões de trabalho (mais recente no topo) | `SESSIONS.md` |
| Dependências, licenças e como gerar o lock | `DEPENDENCIAS.md` |

**Ao começar uma sessão:** use `/projeto mixroom` na raiz do workspace.
**Ao terminar uma sessão:** adicione a entrada no topo de `SESSIONS.md` e atualize `PENDING.md`.
**Ao tomar uma decisão não óbvia:** registre um ADR em `adr/` (pergunte antes de criar).
**Fluxo:** branch por tarefa, PR por intenção, `guard` verde antes de mesclar. Regras gerais em `AGENTS.md` do workspace.

## Decisões vigentes
- ADR 0001: login só pelo arven (proposto).
- ADR 0002: stack, Django com SSE e pool, e gerenciador do servidor de jogo separado (decidido; falta medir no Proxmox, P-40).
- ADR 0003: nome provisório, repo público e AGPL-3.0.
- ADR 0004: layout do backend (`backend/`) e conta local sem senha.
- ADR 0005: saída de membro, aviso por sinal e memória de quem saiu.
- ADR 0006: partida como registro próprio, com resultado digitado.
- ADR 0007: limite de taxa por escopo e conta no Postgres, com janela deslizante.
- ADR 0008: frontend React + TypeScript + Vite (SPA estática, sem Next.js) (decidido; a tela do lobby é o P-41).
- ADR 0009: identidade pública por comunidade (`member_id` opaco, não o `account_id` global) (decidido; implementado na Sessão 26, mixroom#401).
- ADR 0010: expiração do lobby parado (12 h sem escrita que mude estado) e da partida sem resultado (12 h do início), com varredura sem cron sob a trava da comunidade (decidido; implementado na Sessão 58, mixroom#1118).

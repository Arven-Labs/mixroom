# 0003: Nome provisório, repo público e AGPL-3.0

**Data:** 2026-12-21. **Status:** decisão do dono (2026-12-21, perguntas de opção no workspace).

## Contexto
O repo nasceu de um planejamento do dono para organizar partidas de CS2 entre amigos. A receita de projeto novo do workspace pede registrar nome, visibilidade e licença antes de ligar a governança.

## Decisão
- **Nome:** `mixroom`, **provisório** (o planejamento o chama assim; o nome definitivo é o P-06 do `PENDING.md`). O nome **não foi checado** em registro de marca, npm, PyPI ou crates.io; só `Arven-Labs/mixroom` foi consultado no GitHub.
- **Repo:** `Arven-Labs/mixroom`, na organização do arven e do bahazar.
- **Visibilidade:** **público**, escolha do dono ("Arven-Labs/mixroom, público"). Público é praticamente irreversível para o que já entrou no histórico.
- **Licença:** AGPL-3.0, a mesma do arven e do bahazar (`LICENSE`; a API do GitHub devolve `AGPL-3.0`).

## Alternativas descartadas
- **Privado até o nome sair do provisório:** oferecida ao dono; ele escolheu público.
- **MIT:** o dono concordou com a AGPL ("concordo com o agpl").

## Consequências
- O que for escrito aqui é publicação. Dado de infraestrutura doméstica do dono no `PLANEJAMENTO.md` foi lido pelo `security-auditor` em 2026-12-21 (ver a entrada da Sessão 1 em `SESSIONS.md`).
- Mudar o nome depois renomeia o repo e quebra links de PRs e ADRs que citam `mixroom`.
- A AGPL obriga quem hospeda uma versão modificada a oferecer o código; isso combina com o self-host previsto no ADR 0001.

## Não verificado
- Nome em registros de marca e de pacotes.

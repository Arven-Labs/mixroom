# 0005: A saída de um membro é avisada por sinal

**Data:** 2026-12-21. **Status:** decisão do dono (plano do P-13, aprovado em 2026-12-21).

## Contexto
Sair, ser removido ou banido apaga o pertencimento, e a vaga no lobby cai em cascata. O lobby que fica sem ninguém precisa ser apagado, e `communities` não pode importar `lobbies`, que já depende dela.

## Decisão
`communities` declara o sinal `membership_removed` (`apps/communities/signals.py`) e o envia no único ponto de saída, depois de apagar o pertencimento, com a comunidade travada e na mesma transação. Leva só `community_id`. Quem depende recebe (`apps/lobbies/receivers.py`, ligado em `ready`). É `send`: a falha do receptor desfaz a saída.

## Alternativas descartadas
- **`communities` importar `lobbies`:** ciclo entre os apps.
- **`post_delete` de `Membership`:** dispara também na cascata de apagar a comunidade e a cada linha, sem dizer que houve uma saída.
- **As views chamarem os dois serviços:** fora da transação e fácil de esquecer num caminho novo.

## O que isto permite afirmar e o que NÃO permite
- **Permite:** que toda saída que passa pelo serviço apaga o lobby vazio, ou não acontece.
- **Não permite:** dizer o mesmo de um `Membership` apagado por fora do serviço (admin, shell, cascata).

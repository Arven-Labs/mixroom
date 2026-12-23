# 0005: Saída de membro: aviso por sinal e memória de quem saiu

**Data:** 2026-12-21. **Status:** decisão do dono (plano do P-13, aprovado em 2026-12-21).

## Contexto
Sair, ser removido ou banido apaga o pertencimento, e a vaga no lobby cai em cascata. O lobby que fica sem ninguém precisa ser apagado, e `communities` não pode importar `lobbies`, que já depende dela.

## Decisão
`communities` declara o sinal `membership_removed` (`apps/communities/signals.py`) e o envia no único ponto de saída, depois de apagar o pertencimento, com a comunidade travada e na mesma transação. Leva `community_id` e, desde a Sessão 12 (2026-12-23), `account_id` para a rota SSE fechar o stream de quem saiu/foi removido/banido; quem depende recebe (`apps/lobbies/receivers.py`, ligado em `ready`). É `send`: a falha do receptor desfaz a saída.

O preço: um defeito num receptor impede sair, remover e banir quem ainda é membro. O receptor só escreve no banco (inclui `pg_notify` da saída para o tempo real) e não trava convite nem conta.

**Quem saiu fica em `FormerMember`**, uma linha por pessoa e comunidade, e o banimento é um campo dela: é o que permite banir quem já saiu e responder "não encontrado" para quem nunca foi membro. A mesma linha faz a pessoa voltar sem gastar uso do convite (o uso conta quem é novo na comunidade). Apagar linhas antigas desfaria banimentos e essa isenção.

## Alternativas descartadas
- **Tabela só de banimentos:** não sabe quem já foi membro.
- **Marcar a saída no próprio `Membership`:** toda leitura e contagem teria de filtrar, e a vaga não cairia em cascata.
- **`post_delete` de `LobbySeat`, dentro de `lobbies`:** efeito implícito, que dispara por vaga, inclusive quando o próprio lobby é encerrado.
- **`communities` importar `lobbies`:** ciclo entre os apps.
- **`post_delete` de `Membership`:** dispara também na cascata de apagar a comunidade e a cada linha, sem dizer que houve uma saída.
- **As views chamarem os dois serviços:** fora da transação e fácil de esquecer num caminho novo.

## O que isto permite afirmar e o que NÃO permite
- **Permite:** que toda saída que passa pelo serviço apaga o lobby vazio, ou não acontece.
- **Não permite:** dizer o mesmo de um `Membership` apagado direto, por código ou shell, sem passar pelo serviço.

# 0006: Partida como registro próprio, com resultado digitado

**Data:** 2026-12-22. **Status:** decisão do dono (plano da fatia "partida e histórico", aprovado em 2026-12-22).

## Contexto
O lobby é apagado ao encerrar, e o histórico precisa sobreviver a ele e à saída de quem jogou. O resultado oficial virá do servidor de jogo (`PLANEJAMENTO.md`), que ainda não existe.

## Decisão
App próprio, `apps/matches`, que depende de contas, comunidades e lobby; nenhum deles depende dele.

- `Match` não aponta para o lobby. Os participantes são **copiados** dos times ao iniciar, e `MatchPlayer` pende da **conta**, não do pertencimento.
- Uma partida é um mapa jogado; só uma sem resultado por comunidade. Série seria um agrupamento depois.
- O resultado (dois placares e o nome do mapa) é digitado e **provisório**: a resposta diz `"source": "manual"` em toda partida, também na aberta. `source` qualifica o resultado. A coluna nasce quando houver resultado do servidor; corrigir um resultado vindo do servidor fica em aberto.
- O mapa digitado é só exibição: nada decide por ele.
- `ended_at` é a hora do primeiro registro; corrigir não a muda.
- Quem iniciou ou a dona registra ou cancela; depois de registrado, só a dona corrige e **só a dona apaga**, de vez (decisão do dono em 2026-12-22, para desfazer partidas falsas no histórico). Apagar tem rota própria: se "cancelar" também alcançasse a partida encerrada, um cancelar atrasado apagaria um resultado recém-registrado. Os outros membros não são avisados.
- Dados do servidor de CS2 vão em módulo próprio que aponta para `Match`.

## O que não se recupera depois
Quem registrou e quem corrigiu o resultado, o placar anterior a uma correção, a partida cancelada e a encerrada que a dona apagou (nem quem apagou, nem quando). O módulo do servidor de CS2, que vai apontar para `Match`, precisa escolher o `on_delete` sabendo disso. Se o histórico vier a alimentar ranking, guardar ao menos quem registrou e a data da última correção.

## Consequências
- Apagar a comunidade apaga o histórico (`CASCADE`). Hoje nenhum código apaga comunidade; quem criar essa ação decide antes.
- A conta que iniciou ou jogou não se apaga (`PROTECT`): a exclusão de conta terá de anonimizar a linha (P-11).
- Repetir o `PUT` do resultado, para quem iniciou e não é a dona, dá 403.

## Alternativas descartadas
- **Partida como estado do lobby:** o histórico morreria com o lobby.
- **Participante apontando para o pertencimento:** quem sai sumiria das partidas que jogou.
- **Guardar o id do lobby:** nada precisa dele, e ele aponta para linha apagada.

# 0009: Identidade pública por comunidade (`member_id`), não o `account_id` global

**Data:** 2026-12-24. **Status:** decisão do dono (opção B do P-45, 2026-12-24); implementado na Sessão 26 (mixroom#401).

## Contexto
- O único identificador de pessoa exposto pela API é o `Account.id` local, um UUID4 aleatório (`backend/apps/accounts/models.py`), **não** o `sub`/`account_id` externo do arven (ADR 0001 item 3: `iss`/`sub` não saem na API).
- Ele aparece em membros (`MemberSerializer`), ex-membros e banidos (`FormerMemberSerializer`/`BanSerializer`, só a dona), assentos de lobby e snapshots SSE (`SeatSerializer`, `LobbySerializer.created_by`), histórico de partidas (`PlayerSerializer`, `MatchSerializer.started_by`) e nas rotas de entrada (`/members/<account_id>/`, `/bans/<account_id>/`, `/seats/<account_id>/team/`).
- É o mesmo valor em todas as comunidades: quem está em duas reconhece a mesma pessoa; quem entra depois vê o identificador de quem saiu ou foi banido no histórico e nos assentos de lobby (`Lobby.created_by`). O princípio declarado é "comunidades independentes (membros, convites, regras e histórico próprios)".
- Não há cliente nem dados de produção (ADR 0004): o custo de trocar o contrato público é baixo agora e alto depois do primeiro cliente.

## Decisão
1. **`member_id`**: UUID4 opaco por par (comunidade, conta), gerado pelo serviço no primeiro pertencimento, **não derivado do `Account.id`** nem de hash dele. Nunca é token de autorização: toda rota continua conferindo sessão e pertencimento na trava.
2. **Onde mora:** `Membership.member_id` enquanto a pessoa é membro; ao sair/remover/banir, o valor é copiado para `FormerMember.member_id` (`update_or_create` na única saída, `communities/services.py:_end_membership`); quem volta reusa o handle do `FormerMember` (estável dentro da comunidade; distinto entre comunidades). `MemberSerializer`, `FormerMemberSerializer` e `BanSerializer` leem esse campo. **Sem default no modelo:** quem cria pertencimento (`create_community`, `redeem_invite`) gera ou copia o valor; escrita que esquecer falha em vez de gerar um handle novo em silêncio.
3. **Cópias imutáveis** para leitura sem join e para o histórico sobreviver à saída: `Lobby.created_by_member_id`, `Match.started_by_member_id` e `MatchPlayer.member_id`, preenchidos por `create_lobby` e `start_match`. Invariante: um handle nunca muda enquanto existir (se P-11 decidir rotacionar/apagar na exclusão de conta, as cópias históricas precisam de decisão e migração próprias).
4. **Contrato da API:** `account_id` sai de todas as respostas; em membros, ex-membros, banidos, assentos e jogadores o campo vira `member_id`. As chaves `created_by` (lobby) e `started_by` (partida) permanecem e passam a carregar o handle. `CommunitySerializer` ganha `member_id` (o do próprio solicitante, em lista, criação, resgate e detalhe) — é como o cliente descobre o próprio handle, sem rota nova.
5. **Rotas:** mantêm a forma e recebem o handle: `DELETE /api/communities/<id>/members/<member_id>/`, `PUT|DELETE /api/communities/<id>/bans/<member_id>/`, `PUT /api/lobbies/<id>/seats/<member_id>/team/`. O serviço resolve handle → conta **dentro da transação e da trava já existentes** (mesma ordem de `communities.services.locked_member`/`lobbies.services.locked_manager`); handle desconhecido ou de outra comunidade → 404 (`not_found`/`MemberNotFound`/`SeatNotFound`) como qualquer coisa inexistente; o `Account.id` cru deixa de ser aceito. `unban` de handle desconhecido continua 204 idempotente (o `UPDATE` de zero linhas já era mudo).
6. **Ordem dos jogadores na resposta:** `MatchSerializer.get_players` ordena por `(team, member_id)` — a ordem visível passa a depender só de dado público, não do `Account.id`.
7. **O que continua interno:** `Account.id` em FKs, no payload do `pg_notify` (`realtime.py`), no `Hub` (`_by_member`/`_open_streams`) e em logs do servidor. Exclusão/anonimização de conta e o destino do handle ficam com o P-11.

## Alternativas descartadas
- **A — manter o `account_id` global:** linkability entre comunidades e exposição de ex-membros a recém-chegados; mudar depois, com cliente e dados em uso, quebra API e URLs. Defensável só aceitando o risco; o dono escolheu não aceitar.
- **C — esconder ex-membros/banidos de quem entrou depois:** não fecha a correlação entre membros atuais de duas comunidades; exigiria histórico de intervalos de pertencimento (Membership é apagada e `FormerMember.left_at` é sobrescrito a cada saída) e mudaria o produto (histórico deixa de ser compartilhado igualmente).
- **Tabela `CommunityIdentity` separada + joins:** mais consultas e código em quatro serializers e no histórico; as cópias resolvem a leitura direta. A coluna no `FormerMember`/`Membership` aproveita o registro que já sobrevive à saída.
- **Handle assinado/cifrado:** desnecessário; o handle não autoriza nada, é só identidade opaca.

## Consequências
- **Quebra de contrato** de API/URLs (sem cliente ainda; P-41 nascerá no contrato novo). Depois de um cliente público, o custo de reverter é alto.
- Migrações adicionam colunas únicas não nulas em `communities` (`Membership`, `FormerMember`), `lobbies` (`Lobby`) e `matches` (`Match`, `MatchPlayer`), preenchidas por código + backfill em três passos (nula → dados → única). **Backfill não exercitado com banco populado** nem reversão medidas; CI roda em banco limpo e não há produção (ADR 0004).
- Testes existentes mudam de contrato (~8 arquivos, ~60 referências e ~40 fixtures que criam linhas direto, agora precisam do campo); a garantia nova fica por testes de API e pela rodada de mutações.
- **O que não garante:** anonimato dentro da comunidade (membros veem o mesmo handle); que a dona não reconheça quem saiu e voltou; que um aparelho/sessão não correlacione por outro meio (IP, cookies, histórico); retenção na exclusão de conta (P-11).

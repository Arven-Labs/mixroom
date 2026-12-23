# mixroom: Log de sessões

Mais recente no topo.

### 2026-12-23 — Sessão 12 (tempo real do lobby: SSE, pool e escuta refeita, mixroom#212)

- **Pedido:** fatia do tempo real (P-37, P-38 e P-39), recomendada na abertura e aceita pelo dono. Produto da vez (anchor): nada.
- **Decisões do dono:** adotar `psycopg-pool==3.3.4` no runtime, com lock regenerado e pool `min_size=4`, `max_size=DB_POOL_MAX` (padrão 20) por réplica; fechar o stream na hora quando a pessoa sai/é removida/banida, com `account_id` no sinal `membership_removed` + `NOTIFY` (atualiza o ADR 0005); P-38 opção A (servidor garante snapshot completo, resync e retry; a tela fica no P-41).
- **Feito:** `backend/apps/lobbies/realtime.py` (barramento com uma conexão `LISTEN` fora do pool, supervisor com backoff/log/resync, leitura serial por lobby, snapshot completo, fila de 1 por inscrito, checagem de pertencimento antes de cada broadcast, fechamento por `removed`, retry com log); `views.py`/`urls.py` (`GET /api/lobbies/<uuid>/events/`, assinar antes da última releitura, `try/finally` de posse, `_EventsResponse.close()` threadsafe, 403/404/405/503, `Cache-Control: no-store`); `services.py`/`receivers.py` (`pg_notify` na transação de cada mutação que altera lobby existente, `membership_ended` com ordem `notify_removed` → `drop_empty_lobby`, `account_id` capturado antes do `delete`); `communities/{services,signals,selectors}.py`; `config/settings/base.py` (pool e `db_pool_max`); `config/asgi.py` (exige `DJANGO_SETTINGS_MODULE`); `requirements*.txt/.in`, `DEPENDENCIAS.md`; P-37/P-39 fechados, P-38 lado servidor fechado e lado tela no P-41, P-42 (limite de conexões SSE/prazo) aberto; ADRs 0002/0004/0005 e `OVERVIEW.md` atualizados; `tests/test_lobby_events.py` com rota real em Postgres (pool, LISTEN/NOTIFY, remoção, fechamento, erros), barramento falso (backoff, retry, reconexão, pertencimento, fila, serialização) e ASGI sem settings em subprocesso.
- **CI e revisão:** commits de código até `8964edb` com CI verde (`51382792278` CI e `51382792276` CI Private Files) e commit de testes `fb09e2f` com CI verde (`51386182897` CI e `51386182778` CI Private Files). `security-auditor`: relatório inicial (`bcaf71d`) sem crítico/alto; 4 achados (revogação com escuta fora, TOCTOU, fila/throttle, fechamento sem iterar) tratados; delta `bcaf71d..4d02325` achou close em thread e vazamento pós-subscribe, tratados com loop/`call_soon_threadsafe` e `try/finally`; delta `4d02325..8964edb` fechou os anteriores e só deixou lacunas baixas de teste, cobertas em `9c2eb8a`/`fb09e2f`. `adversarial-reviewer`: relatório inicial e deltas sem crítico/importante de produto restante; achados de fila/backoff/testes/asgi/OPTIONS tratados; sugestões não aplicadas: relógio injetado para o limiar de 5 s (teste usa limiar 0) e `except RuntimeError` amplo em `_EventsResponse.close`. `revisao-de-arquitetura` (skill): sem crítico estrutural; aplicados seletor `member_account_ids`, `membership_ended`, `_listener_params`, `asgi` fail-closed, rename do receptor e `account_id` antes do `delete`; não aplicado wrapper único de `connection.close()` (três `finally` explícitos) e política `thread_sensitive` (`True` na autorização, `False` em snapshot/pertencimento, como na medição). Relatórios literais no scratchpad da sessão (`/tmp/opencode/mixroom-s12/`).
- **Mutações:** 13 patches em 13 PRs `mut/*` sobre `fb09e2f`; 6 lidos no CI (`#213` m01, `#214` m02, `#215` m03, `#216` m04, `#219` m08, `#221` m10), todos derrubaram pelo menos o teste previsto (m01 e m02 derrubaram extras; nenhum sobrevivente). O `#213` precisou de `workflow_dispatch` (run `51394740644`) porque o run de `pull_request` ficou 30 min `queued`. Os outros 7 (`m05`–`m07`, `m09`, `m11`–`m13`) foram fechados sem rodar CI por fila de runner (>15 min por job) e ficam **não verificados** por mutação. PRs `mut/*` fechados e branches locais apagadas.
- **Não verificado:** servidor ASGI real (uvicorn/daphne), desconexão TCP real no meio do stream, `response.close()` pela thread do `ASGIHandler` (coberto por `to_thread` e leitura do Django 5.2.20); proxy/TLS e Proxmox (P-40); memória/FD com 500 telas e clientes lentos; sessão expirada/logout em stream longo (não há login real); `config/asgi.py` em produção (P-14); bloqueio de conexões SSE (P-42); as 7 mutações fechadas sem CI e o limiar real de 5 s do reset do backoff.
- **Próximo:** P-41 (frontend consumir o SSE), P-40 (medir no Proxmox), P-42 (teto de conexões/prazo), P-01 (login do arven); P-14 antes de deploy.

### 2026-12-22 — Sessão 11 (medição do SSE, etapa 0 do ADR 0002)

- **Pedido:** o P-02, escolhido pelo dono. Produto da vez (anchor): nada.
- **Decisões do dono:** alvo de 500 conexões com p95 de até 1 s; incluir o cenário de reconexão em massa depois da revisão; medir com o pool de conexões antes de registrar.
- **Feito:** scripts em `project/medicoes/sse/` (rota SSE que estende o `backend/` real, montado só para leitura; gerador de carga e tabela; o `psycopg-pool` só na medição, lock com hashes); resultado no ADR 0002; P-02 fechado, P-37, P-38 e P-39 abertos.
- **Resultado:** 500 conexões passam. Abrir as 500 de uma vez (sem eventos nesse cenário): das duas configurações medidas, só a com pool passou. Sem pool, em 2 das 3 rodadas a escuta de uma réplica não abriu e não foi refeita (P-39). Números no ADR 0002.
- **Retomada:** um reinício da máquina interrompeu a rodada com pool depois do cenário de 500; os contêineres parados foram removidos, a rodada com pool foi refeita inteira e o controle sem pool foi rodado, no commit `b8df8f6`.
- **Revisão:** `adversarial-reviewer` sobre `8aabe2f`: nenhum erro que mudasse o resultado de 500; o medidor ganhou reconexão em massa, telas com estado velho, erros separados e premissas impressas (`d5e7c36`), e o pool veio depois (`b8df8f6`). Uma 2ª leitura, do delta `8aabe2f..c84f0b8`: 0 críticos, 6 importantes, todos de texto, aplicados. A 3ª, do delta até `451b310`: 3 importantes de texto, aplicados; as frases dessa correção não foram relidas.
- **Não verificado:** os scripts não rodam no CI, e o `ruff` do CI só olha `backend/` (rodado sobre `project/medicoes/` acusa linha longa, ordem de import e um `B023`); nada com proxy, TLS ou outra máquina; conexões longas; cliques simultâneos no mesmo lobby.
- **Decisão (2026-12-23):** o dono decidiu o ADR 0002, com pool, seguindo a recomendação; medir atrás de proxy e TLS no Proxmox ficou no P-40.
- **Próximo:** P-01 (login pelo arven) e o frontend; P-37, P-38 e P-39 na fatia do tempo real; P-40 antes de usuário real.

### 2026-12-22 — Sessão 10 (a dona apaga partida encerrada, mixroom#200)

- **Pedido:** o P-33, escolhido pelo dono. Produto da vez (anchor): nada.
- **Decisões do dono:** a dona apaga a partida encerrada, uma a uma; apaga de vez, sem esconder. Sem paginação por ora. Tabela de testes aprovada antes da implementação.
- **Feito:** `DELETE /api/matches/{id}/`, no mesmo limite de 30 escritas por minuto; sem migração; ADR 0006 atualizado.
- **Revisão:** `security-auditor` e `adversarial-reviewer`: nenhum bug no código de produção. O teste de CSRF passaria com o CSRF desligado, e ninguém provava o papel da dona relido depois da trava; corrigidos em `c26ca1c`, que no código de produção só muda uma docstring, sem nova releitura.
- **CI:** rodada vermelha `8fbe036` (run 51203238188): 13 falharam, 294 passaram. Implementação `6e2d882` (run 51203805335): verde, 307. Reforços `c26ca1c` (run 51204755869): verde de primeira (sem rodada vermelha: CSRF com a dona, papel relido no apagar, 403 antes de 409, partida em andamento preservada).
- **Mutações** (PRs #201 a #209, fechados; base `c26ca1c`): 9 de 9 derrubaram exatamente os testes previstos.
- **Não verificado:** nenhum cliente real; não há frontend para pedir confirmação antes de apagar.
- **Próximo:** P-01 (login pelo arven), P-02 (medir SSE) e o frontend; P-35 e P-36 antes de usuário real.

### 2026-12-22 — Sessão 9 (partida e histórico, mixroom#157)

- **Pedido:** a fatia seguinte, escolhida pelo dono. Produto da vez (anchor): nada.
- **Decisões do dono:** o lobby continua aberto depois de iniciar; uma partida sem resultado por comunidade; iniciar exige 1 ou mais em cada time; resultado é placar e nome do mapa, digitado; quem iniciou ou a dona registra ou cancela; depois de registrado, só a dona corrige. Tabela de testes aprovada antes da implementação.
- **Feito:** app `apps/matches` (iniciar, histórico das 50 mais novas, registrar e corrigir resultado, cancelar), migração `0001`, 30 escritas por minuto; ADR 0006.
- **Revisão:** `security-auditor`, `adversarial-reviewer` e `arquiteto`: nenhum bug no código de produção. O revisor achou filtros que podiam sair sem teste cair (entre eles, o dono de outra comunidade mexendo numa partida); os testes entraram em `ab24703`, que no código de produção só muda docstring, sem nova releitura. Auditor e revisor apontaram que o histórico pode ser enchido de partidas falsas: virou o P-33.
- **CI:** rodada vermelha `506296a` (run 51085347340): 66 falharam, 226 passaram. Implementação `88be80f` (run 51089067001): verde. Reforços `ab24703` (run 51090518714): verde de primeira (caracterização, sem rodada vermelha; mudaram os testes de não membro, histórico, registrar, corrigir, cancelar e restrições, e entraram os de "abrir o lobby não é iniciar" e conta protegida). São provados pelas mutações, menos um: "cada partida com os seus jogadores" não tem mutação própria (a #178 só prova a ordem).
- **Mutações** (PRs #158 a #199, fechados; base `ab24703`): 42 de 42 derrubaram os testes previstos. A #158 derrubou também um caso de cancelar que depende da ordem das linhas; a #180, o teste do limite de taxa.
- **Não verificado:** nenhum cliente real; a migração não foi aplicada sobre banco com dados nem revertida (reverter apaga o histórico).
- **Próximo:** P-33 (decisão do dono, antes de usuário real), P-01 (login pelo arven), P-02 (medir SSE) e o frontend.

### 2026-12-22 — Sessão 8 (times no lobby, mixroom#133)

- **Pedido:** a fatia seguinte, escolhida pelo dono: times no lobby. Produto da vez (anchor): nada.
- **Decisões do dono:** sorteia e ajusta quem abriu o lobby ou o dono da comunidade; sortear os sentados e depois mover ou tirar uma pessoa; entrar ou sair não desfaz os times; sorteio com 2 ou mais, no máximo 5 por time, ímpar com um a mais. Tabela de testes aprovada antes da implementação.
- **Feito:** sortear e pôr, mover ou tirar do time; `LobbySeat.team` (nulo, 1 ou 2) e migração `0002`; `close`, sortear e mover passam pela mesma conferência de quem manda.
- **Revisão:** `security-auditor` (nenhum crítico ou importante) e `adversarial-reviewer` (nenhum bug; três filtros que podiam sair sem teste cair, dois deles entre comunidades). Os testes que faltavam entraram em `315f5aa`, que no código de produção só muda comentário e docstring, sem nova releitura.
- **CI:** rodada vermelha `84e1236` (run 51073867670): 32 falharam, 189 passaram; **29 valem como prova**: três casos de entrada inválida (`"a"`, `true`, corpo vazio) caíram só porque o teste esperava o código errado. Implementação `0717fee` (run 51074734521): 5 falharam por esse código, 216 passaram. `199fb28` (run 51075064672): 221. Reforços `315f5aa` (run 51076195710): passou, verdes de primeira; a versão final do teste de recusa não teve rodada vermelha.
- **Mutações** (PRs #134 a #156, fechados; base `315f5aa`): 23 de 23 derrubaram os testes previstos, inclusive as duas de leitura antes da trava (#148 e #149) e os filtros entre comunidades (#138, #142, #143).
- **Não verificado:** nenhum cliente real; a migração não foi aplicada sobre banco com dados nem revertida (reverter apaga os times).
- **Próximo:** P-01 (login pelo arven), P-02 (medir SSE) e o frontend.

### 2026-12-21 — Sessão 7 (sair, remover e banir membro, mixroom#101)

- **Pedido:** a fatia do P-13. Produto da vez (anchor): nada.
- **Decisões do dono:** banimento que só o dono desfaz; o dono não sai; dá para banir membro atual ou ex-membro; banido recebe `banned`; guardar por qual convite cada pessoa entrou. **Depois da revisão:** voltar para a comunidade não gasta uso do convite (antes um só membro o esgotava saindo e entrando). Tabela de testes aprovada antes da implementação.
- **Feito:** sair, remover, banir, desbanir e listar banidos; 30 mudanças por minuto; `FormerMember` e migração `0003`; o lobby que fica vazio é apagado por um sinal (ADR 0005).
- **Revisão:** `security-auditor`, `adversarial-reviewer` e `arquiteto`; nada crítico. O revisor achou três filtros que podiam sair sem teste cair (um banimento atingindo outras pessoas). Auditor e revisor releram depois da mudança dos usos.
- **CI:** rodada vermelha `d6d7d85` (run 50954123180): 35 falharam, 145 passaram; **9 deles caíram por `ValueError` ou `IntegrityError`, não pela regra**, e são provados só pelas mutações. Implementação `e4a4954` (run 50956403377): 180. Reforços `0f5a4e1` (run 50957385392): 183, verdes de primeira. Usos: vermelho `1b04b26` (run 50958953312), 1 falhou; `1296076` (run 50959686471): 185. Base final `fe853dc` (run 50960572227): 187; os testes novos desse commit não tiveram rodada vermelha.
- **Mutações** (PRs #102 a #132, fechados; base `fe853dc`): 31 de 31 derrubaram os testes previstos. #102, #123, #124 e #132 derrubaram testes a mais.
- **Não verificado:** nenhum cliente real; a migração não foi aplicada sobre banco com dados nem revertida (reverter apaga os banimentos); o teste de impasse entre remover e resgatar depende de as transações se cruzarem (caiu na mutação #126, uma vez).
- **Próximo:** P-01 (login pelo arven), P-02 (medir SSE) e o frontend; transferir dono e apagar comunidade não têm item próprio.

### 2026-12-21 — Sessão 6 (lobby sem tempo real, mixroom#65)

- **Pedido:** a fatia seguinte às comunidades e convites. Produto da vez (anchor): nada.
- **Decisões do dono:** 10 vagas; qualquer membro abre; um lobby aberto por comunidade; se quem abriu sai, o lobby continua; fecha sozinho quando fica vazio; quem abriu ou o dono da comunidade encerra; encerrar apaga. Tabela de testes aprovada antes da implementação. **Mudança sobre o plano, depois da revisão:** as ações travam a comunidade, não o lobby, para a futura remoção de membro (P-13) não correr contra elas.
- **Feito:** `apps/lobbies` (abrir, listar, entrar, sair, pronto, encerrar); 5 aberturas e 60 ações por minuto. `Conflict`, `PostThrottledView`, `lock_community` e `run_together` passaram a servir os dois apps.
- **Revisão:** `security-auditor`, `adversarial-reviewer` e `arquiteto`; nada crítico. O arquiteto e os outros dois apontaram a trava; o revisor mostrou mudanças erradas que os testes deixariam passar, inclusive vagas de outra comunidade na resposta e "pronto" sem transação.
- **CI:** rodada vermelha `37f5889` (run 50941599248): 38 falharam, 98 passaram; parte caiu só porque as rotas não existiam. Implementação `2f9c308` (run 50943622637) passou. Testes da trava e reforços `0426ec2` (run 50945478344): caíram os 5 de espera. Correção `2c69f86` (run 50945975771): 145 passaram. `48a12dd` (run 50946693729) passou; o teste da ordem de chegada foi reescrito aí e não teve rodada vermelha (a prova é a mutação `v5`).
- **Mutações** (PRs #66 a #100, fechados; base `48a12dd`): 35 de 35 derrubaram os testes previstos, inclusive a trava em criar (#67), nas ações (#66) e a releitura do lobby (#93). Alguns derrubaram testes a mais (#75, #77, #100).
- **Não verificado:** nenhum cliente real; impasse entre resgate de convite e lobby só por leitura; troca de dono durante a espera sem teste; tempo de espera na trava da comunidade não medido.
- **Próximo:** P-01 (login pelo arven), P-02 (medir SSE) antes de atualização ao vivo, e o frontend.

### 2026-12-21 — Sessão 5 (1ª fatia, PR 3: convites)

- **Antes:** o #16 foi mesclado (`4e7d021`) e o CI da `main` passou.
- **Decisões do dono:** tabela de testes aprovada; quem já é membro e resgata recebe a comunidade sem gastar uso, mesmo com o convite morto; a lista do dono mostra só os utilizáveis.
- **Feito:** convites de 128 bits, só o sha256 guardado; 7 dias e 10 usos por padrão (teto 30 e 50); 10 utilizáveis por comunidade; 50 membros; 10 criações e 10 resgates por minuto.
- **Revisão:** `security-auditor` aprovou, sem achado médio ou maior. O `adversarial-reviewer` mostrou mudanças erradas que os testes deixariam passar e um desvio do plano (o papel de dono era lido só antes da trava): criar agora o relê com a comunidade travada.
- **CI:** rodada vermelha `c2a5a34` (run 50926932058): 39 falharam, a maioria só porque as rotas não existiam. Implementação (`eed4420`, run 50931129968) passou. Testes da revisão (`76a440d`, run 50932175348): caiu só o do papel relido (`DID NOT RAISE`), 95 passaram; os demais são caracterização. Depois da releitura, mais testes (`c7eb2ee`, run 50933316958, passou); a versão final não teve rodada vermelha.
- **Mutações** (PRs #37 a #64, fechados; base `c7eb2ee`): 28 de 28 derrubaram o teste previsto, inclusive as das três travas (#37 a #39) e a da ordem trava-depois-leitura (#40). Só a #61 derrubou 2 testes a mais que o previsto.
- **Não verificado:** nenhum cliente real; listar e revogar não releem o papel (P-13).
- **Próximo:** P-01 (login pelo arven) e o frontend; a fatia de comunidades e convites acaba aqui.

### 2026-12-21 — Sessão 4 (1ª fatia, PR 2: comunidades)

- **Antes:** o #5 foi mesclado (`e7f0435`) e o check `Python (lint, types and tests)` passou a ser obrigatório no ruleset `protect-main`, junto com o `guard` (a Sessão 3 dizia que ainda não era).
- **Decisões do dono:** tabela de testes aprovada; nome de comunidade até 60 caracteres.
- **Feito:** `apps/communities` (criar, listar, ver; 5 por dono), erros como `{"code"}`, `Cache-Control: no-store`, DRF fechado por padrão, 5 tentativas de criação por minuto (nome inválido também conta; corpo malformado, não).
- **Revisão:** o revisor mostrou que os testes não provavam o isolamento entre comunidades nem a trava do limite; os testes foram reforçados depois da aprovação do dono. O teste de concorrência da rodada vermelha caiu porque não havia limite nenhum, o que não prova a corrida.
- **CI:** rodada vermelha `32365ef` (run 50921617434): os 27 testes novos falharam, a maioria só porque as rotas não existiam. Com a implementação (`812a78f`, run 50922528994) passou. Depois da revisão (`cc7e477`, run 50923441149), 37 passaram; a versão final dos testes novos (28) não teve rodada vermelha.
- **Mutações** (PRs #17 a #35, fechados; base `cc7e477`): 19 de 19 derrubaram o teste previsto, inclusive a que tira a trava do limite (#17, só o teste de concorrência) e as duas de isolamento (#20 e #21). Em #23 e #29 a previsão errou um nome: caiu um teste a menos e um a mais.
- **Não verificado:** nenhum cliente real; a API não tem como abrir sessão fora dos testes, porque não há login.
- **Próximo:** PR 3, convites (plano aprovado).

### 2026-12-21 — Sessão 3 (1ª fatia, PR 1: esqueleto, conta local e CI)

- **Pedido:** planejar e implementar a primeira fatia. Produto da vez (anchor): nada.
- **Decisões do dono:** só comunidades e convites, sem login; Django 5.2 LTS; 50 membros e 5 comunidades por dono; testes deste PR aprovados antes da implementação.
- **Feito:** `backend/` com `Account` e o backend sem senha, `ci.yml`, ADR 0004, `DEPENDENCIAS.md`. O plano foi lido por `arquiteto` e `security-auditor` antes da aprovação.
- **CI:** a rodada vermelha (`c2e2779`, run 50915864572) falhou em 6 testes e passou em 1 (`sub` igual de outro emissor). Depois da implementação (`d8f5f06`, run 50916521586), 7 passaram.
- **Revisão:** o `security-auditor` e o `adversarial-reviewer` acharam que `aauthenticate()` ainda aceitava senha. Teste vermelho em `222e06e` (run 50917512702: 1 falhou, 7 passaram), depois corrigido. O revisor também mostrou que os testes passariam com `iss` único sozinho; entrou o teste que falta. Esses dois testes vieram depois da aprovação do dono, e o do `iss` igual não teve rodada vermelha (passa no código anterior; a prova é a mutação). Em `4434806` (run 50918240414) 9 passaram, e os dois revisores aprovaram.
- **Mutações** (PRs #6 a #15, fechados; base `6de481a`): 10 de 10 derrubaram os testes esperados (#6 e #7, cada caminho de senha; #8, o `ModelBackend` de volta; #9, senha utilizável; #10 a #12, a unicidade; #13 e #14, os campos vazios; #15, o `sub` no texto). A tabela de previsão não foi escrita antes de publicar.
- **Atenção antes de tornar o check obrigatório:** a auditoria de dependências está no mesmo job, então um aviso novo, até em dependência de dev, reprova todo PR.
- **Não verificado:** nada rodou contra um login, porque não há; o check novo ainda não é obrigatório no ruleset.
- **Próximo:** tornar o check `Python (lint, types and tests)` obrigatório (dono) e o PR 2, comunidades (plano aprovado).

### 2026-12-21 — Sessão 2 (P-03: o que já existe; só docs)

- **Pedido:** fazer o P-03. Produto da vez (anchor): nada.
- **Feito:** estudo por leitura de docs, licenças e repositórios, sem instalar nada. Relatório no workspace privado (`docs/pesquisa/reuso/mixroom.md`, workspace#595). P-03 fechado; a decisão do caminho virou o P-12.
- **Governança, correção da Sessão 1:** lida pela API nesta data, a `main` tem o ruleset `protect-main` ativo com o check `guard`, `sha_pinning_required` é `true`, o secret scanning e o push protection estão ligados, e o `guard` passou em `1166da4`. Os alertas do Dependabot seguem desligados ou não verificáveis (404).
- **Não verificado:** requisitos e recursos do 5Stack são o que os docs dizem; FACEIT (403) e PRACC não lidos.
- **Depois do estudo:** o dono decidiu o P-12: **B** (construir o núcleo e usar o MatchZy). O P-05 ficou parcial (ver `PENDING.md`).
- **Próximo:** planejar a primeira fatia do núcleo (ADR 0002: Django; ADR 0001: identidade falsa em dev), antes de escrever código. P-04 e o resto do P-05 dependem de medição do dono.

### 2026-12-21 — Sessão 1 (criação do repo, docs iniciais e governança; só docs)

- **Pedido:** o dono quis organizar partidas de CS2 entre amigos numa plataforma de comunidades e perguntou se fazia dentro do bahazar. Decisões dele: repo próprio (`Arven-Labs/mixroom`, **público**, AGPL-3.0), **login 100% no arven**, e a direção de stack (Django no núcleo, gerenciador do servidor de jogo separado, Rust ou Go só se vier gargalo). Produto da vez (anchor): nada.
- **Feito:** repo criado; PR #1 (docs: README, OVERVIEW, PENDING, PLANEJAMENTO, ADR 0001 e 0002), mesclado **sem nenhum check** (o repo ainda não tinha CI nem ruleset); este PR (governança): `guard`, template de PR, `dependabot.yml` (só GitHub Actions), `.github/SECURITY.md`, `INDEX.md`, ADR 0003 e este registro.
- **Registros irmãos (já mesclados):** ADR 0012 do arven (arven#67, **proposto**) e ADR 0025 do bahazar (bahazar#1692, proposto).
- **Leitura de segurança do conteúdo público** (`security-auditor`, 2026-12-21, relatório literal no scratchpad da sessão, não versionado; o repo já era público): **nenhum segredo, chave, token, IP, porta, hostname, provedor ou endereço** no conteúdo nem no histórico (7 commits, `git grep`; sem `gitleaks` instalado: "não achei" não prova ausência). Aplicado neste PR: README e ADR 0001 deixam de falar no presente de algo não implementado; ressalva do convite (segredo adivinhável); nota do `PLANEJAMENTO.md` sobre as edições; P-09 (rede do servidor de jogo separada da de casa), P-10 (nada de infraestrutura ou credencial no repo) e P-11 (idade mínima e LGPD art. 14).
- **Leitura de segurança do diff deste PR** (`security-auditor`, 2º relatório, scratchpad): sem crítico; **2 importantes no `guard`, reproduzidos rodando o passo numa cópia e corrigidos neste PR**: (1) `git ls-files` sem `-z` escrevia caminho com acento, aspas ou tab entre aspas com escape octal e nenhum padrão com `$` casava (`configuração/.env` passava); (2) uma regex inválida em `guard-patterns.txt` fazia o `grep` sair com 2 e o `|| true` deixava o guard verde. Teste local do passo corrigido (GNU grep, em script; no shell interativo do harness `grep` é uma função que chama o ugrep, então o teste foi num script `bash`): 14 casos, todos como esperado; a releitura do auditor rodou mais 100 casos (`deny` e `ok` conferidos) com GNU grep 3.12. **No runner só o caminho "ok" rodou**; os ramos que barram e o de regex inválida ficam sem prova no CI. **Limites escritos no workflow, não corrigidos** (baixa, latente: não existe `guard-patterns.txt`): padrão extra com CRLF, BOM, UTF-16, espaço ou comentário no fim da linha vale em silêncio sem casar (os padrões padrão seguem valendo); byte não UTF-8 no nome pode escapar de `[^/]`. O esboço de correção do auditor (`LC_ALL=C`, recusa de CR, NUL, BOM) fica para a hora de criar o `guard-patterns.txt`, junto com o arven e o `padrao/`. **A mesma falha está no `ci-private-files.yml` do arven e em `padrao/workflows/ci-private-files.yml` do workspace**: fora deste PR, ver abaixo.
- **Aberto, do dono:** (0) corrigir o `guard` também no arven e no `padrao/` (PRs próprios; o do arven é mudança de CI, §4); (a) o e-mail pessoal e o nome ficam nos metadados dos commits (autor e `Signed-off-by`); **não** reescrever o histórico sem decisão dele (irreversível, não alcança `refs/pull/1/head`); a saída para a frente é o e-mail `noreply` do GitHub; (b) o desenho da rede (P-09); (c) a marca "MixRoom" não foi checada.
- **Governança do repo, lida de volta pela API em 2026-12-21:** por decisão do dono (pergunta de opção, "Recomendada"), **antes do merge deste PR** foram ligados `secret_scanning` (`enabled`), `secret_scanning_push_protection` (`enabled`), `delete_branch_on_merge` (`true`) e o private vulnerability reporting (`{"enabled":true}`), porque não dependem do `guard` (desvio da ordem do `padrao/README.md`, só nesses quatro). **Ainda NÃO valem:** o ruleset `protect-main` (0 rulesets) e o `sha_pinning_required` (`false`), que só ligam depois de o `guard` rodar verde na `main`; **os alertas do Dependabot** (`vulnerability-alerts` devolveu 404) também seguem desligados. Esta entrada não diz "protegido": a `main` aceita push direto até o ruleset.
- **Não verificado:** nada executado no código (não há). Nome em registros de marca e de pacotes. Se o RCON do CS2 escuta em TCP na porta do jogo (de memória).
- **Fica:** mesclar este PR; confirmar o `guard` verde na `main`; ligar o ruleset e a segurança pela API; checkout no workspace e o ADR 0023 do workspace.

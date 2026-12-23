# 0002: Stack: núcleo em Django e gerenciador do servidor de jogo separado

**Data:** 2026-12-21. **Status:** **decidido** pelo dono em 2026-12-23, **com pool de conexões** no tempo real, depois da medição da etapa 0 (resultado abaixo). Decidido sem medir atrás de proxy e TLS no Proxmox (ver "O que isto permite afirmar"). Implementação do tempo real na Sessão 12 (mixroom#212): rota SSE do lobby com pool, `LISTEN/NOTIFY` e snapshots; proxy/TLS no Proxmox continua no P-40.

## Contexto
O planejamento (`project/PLANEJAMENTO.md`, §5.2) propõe Next.js, NestJS, Prisma, Socket.IO e PostgreSQL, "uma proposta inicial, não uma obrigação". Como o login é do arven (ADR 0001), a stack não herda nada de autenticação. O dono perguntou se Python e Django seriam gargalo se o produto crescer, e aceita mudar para Rust ou Go se for o caso.

## Decisão
1. **Núcleo (comunidades, convites, lobby, partidas, histórico): Python, Django, DRF e PostgreSQL**, em monólito modular (núcleo pequeno que funciona sozinho e módulo CS2 opcional). É a stack do arven (backend direção) e do bahazar, e `rooms` (dono, admin, membro, convite com hash) do bahazar serve de referência de desenho.
2. **Tempo real do lobby: SSE** sobre ASGI (ADR 0005 do bahazar já escolheu polling primeiro e SSE depois). Socket.IO só se a medição mostrar necessidade de canal bidirecional. **Com pool de conexões** (o medido: pool do Django com `psycopg-pool`, 20 por réplica) e a conexão do banco fechada depois de autorizar o pedido. A dependência, o lock e o tamanho do pool entram na fatia do tempo real (P-37).
3. **Gerenciador do servidor de jogo (RCON, MatchZy, provedores) em processo separado**. O motivo principal é **isolamento de privilégio e ciclo de vida** (senha RCON, credenciais do provedor, acesso a Docker ficam fora do processo web), não a linguagem. Com um só `LocalProvider`, a "interface" é o contrato do processo, não uma hierarquia de classes no núcleo, até existir o 2º provedor. **É também o candidato natural a Rust ou Go**, se vier gargalo, sem mexer no núcleo.
4. **Frontend:** React; Next.js só se houver motivo (o planejamento o cita; o bahazar usa Vite). Aberto.

## Por que não Rust ou Go agora
- **Custo avaliado por leitura, não por medição:** o trabalho caro do produto é manter 10 jogadores num servidor CS2 (CPU e rede do servidor de jogo), o fan-out do lobby (entregar o mesmo evento a todos os conectados) e o Postgres; nenhum deles é a linguagem do núcleo.
- Django em ASGI atende muitas conexões ociosas por processo. Com **mais de uma réplica** o evento do lobby precisa chegar à réplica que segura a conexão SSE: precisa de barramento (o ADR 0005 do bahazar nomeia `LISTEN/NOTIFY` do Postgres e diz que precisa de protótipo medido), e cada `LISTEN` segura uma conexão do Postgres. Era hipótese até a etapa 0 (resultado abaixo).
- Rust já existe no workspace (arca, kin, herald); Go seria um terceiro ecossistema novo para o dono. Trocar só o gerenciador mantém essa porta aberta.

## Etapa 0: medição antes de fixar
**Antes de medir, o dono escreve o alvo** (pico de lobbies abertos e de espectadores, e a latência de entrega aceitável); o veredito compara o medido com esse alvo, e sem alvo a medição não pode reprovar. Teste descartável (PR de medição "NÃO MESCLAR", ou VM com `timeout`): Django ASGI com **2 réplicas e o barramento escolhido**, N conexões SSE ociosas e lobbies de 10 jogadores, medindo RAM, CPU, latência de entrega **e número de conexões do Postgres** por N, com workers, banco e `settings` impressos junto do resultado. Sem esse número, este ADR continua "direção" e a frase "Django aguenta" é hipótese.

## Resultado da etapa 0 (2026-12-22)

**Alvo escrito pelo dono:** 500 conexões SSE (50 lobbies de 10), p95 de até 1 s entre alguém marcar "pronto" e os outros do lobby receberem. **Critério, fixado antes de rodar:** 2 réplicas, p95 ≤ 1 s nos cenários com eventos, nenhuma entrega perdida, 500 conectadas até o fim e menos conexões no Postgres que o `max_connections` padrão (100).

**Como foi medido** (scripts em `project/medicoes/sse/`, comando no cabeçalho do `run.sh`; o CI não os roda): VM de 8 núcleos e 7,7 GiB, tudo na mesma máquina, sem TLS nem proxy; 2 réplicas de `uvicorn` 0.58.0 com 1 worker cada, sem uvloop, Django 5.2.20, psycopg 3.3.10, `postgres:17.12-alpine` sem ajuste, aplicação como superusuário; uma conexão `LISTEN` por réplica; a view SSE fecha a conexão do banco depois de autorizar o pedido. "Constante" é 10 "prontos" por segundo por 60 s; "rajada" são os N "prontos" espalhados em 5 s; a entrada é limitada a 50 conexões simultâneas, menos em "reconexão", que abre as N de uma vez (cenário acrescentado depois da revisão, informado à parte do critério). Nos cenários constante e rajada com 500, todas as entregas chegaram, em todas as rodadas com a conexão fechada. **O cenário de reconexão não envia nenhum "pronto"**: ele só mede se as N conexões abrem, numa entrada simultânea a frio (réplicas recém-subidas, ninguém conectado antes).

| 500 conexões | p95 constante | p95 rajada | N de uma vez (sem eventos) |
|---|---|---|---|
| sem pool, 6 rodadas | 34 a 243 ms (máx. 1,3 s numa) | 94 a 911 ms (máx. 1,07 s numa) | 56 a 100 conectam, nas 3 rodadas que a mediram; o resto recebe 500 |
| sem pool, controle na janela do pool | 34 ms | 90 ms | 105 conectam |
| pool do Django, máx. 20 por réplica, 3 rodadas | 16 a 79 ms | 18 a 49 ms | 500 de 500 |

Recursos, maior amostra (RAM e CPU por réplica; conexões PG nos cenários com eventos). O `docker stats` rendeu só 1 a 3 amostras por rajada de 100 e de 500:

| N | configuração | RAM MiB | CPU na rajada | CPU do Postgres na rajada | conexões PG |
|---|---|---|---|---|---|
| 100 | sem pool | 59 a 64 | 22 a 23% | 40 a 41% | 2 a 41 |
| 100 | pool (1 rodada) | 58 a 61 | 13% | 5% | 28 a 30 |
| 500 | sem pool | 87 a 106 | 124 a 130% | 208 a 232% | 16 a 68 |
| 500 | pool | 80 a 87 | 64 a 73% | 21 a 23% | 28 a 32 |
| 1000 | sem pool (2 rodadas) | 120 a 182 | 132 a 149% | 230 a 235% | 20 a 99 |
| 1000 | pool (1 rodada) | 108 a 135 | 104% | 42% | 30 a 42 |

- **Veredito:** 500 conexões passam no critério. Sem pool passam com pouca folga na pior rodada (p95 de 911 ms contra 1 s). Abrir as 500 de uma vez não passa sem pool; das duas configurações medidas (sem pool e pool de 20 por réplica, `max_connections` 100), só a com pool passou. Outras saídas não foram medidas (`max_connections` maior, PgBouncer, espera sorteada no cliente, limite de entrada no servidor); com a entrada limitada a 50 por vez, as 500 conectaram sem pool em todas as rodadas com a conexão fechada.
- **Sem pool, a falha teve duas causas.** O Postgres ficou sem conexões e, em 2 das 3 rodadas com 500 (e na de 1000), a conexão `LISTEN` de uma réplica não abriu e **nunca foi refeita** (`sse_bench/hub.py:27-32`): a réplica respondeu 500 a todos os pedidos dela (250 de 250 com 500). Desses 250, 36 e 46 caíram esperando a escuta e os outros 214 e 204 por falta de conexão no Postgres. Essas são as rodadas com 56 e 65 conectadas; com as duas réplicas ouvindo, foram 100 e 105. O Postgres se recuperou; a réplica não (P-39).
- **Fechar a conexão depois de autorizar foi obrigatório no que se mediu, que foi só sem pool.** Sem fechar, com a entrada de 50 por vez, só cerca de 97 SSE abrem e a API inteira passa a responder 500; com a entrada simultânea, abriram 48 de 100 e 0 de 500, números que também misturam as duas causas (com 100, os 50 pedidos de uma réplica caíram por escuta que não abriu; com 500, as duas réplicas ficaram sem escuta). Com pool e sem fechar não foi medido; pela leitura do Django 5.2.20, fechar devolve a conexão ao pool (`putconn`), então cada SSE aberto prenderia uma vaga dele (hipótese).
- **Com pool**, nas 3 rodadas da tabela, a maior amostra no Postgres com 500 foi 42, o teto configurado (20 por réplica mais as 2 de `LISTEN`). Houve uma amostra de 43 em duas aberturas simultâneas (com 100, e com 500 na 4ª rodada), sem causa conferida.
- **1000 conexões (folga, fora do critério):** com pool, **uma rodada**: todas conectam de uma vez, todas as entregas chegam, mas a rajada (200/s) tem p95 de 4,7 s. O processo Python único ou o tamanho do pool como limite é hipótese. Sem pool, ao abrir as 1000 de uma vez (medido numa rodada) conectaram 38; na rajada, duas rodadas: 392 e 421 de 1000 `PUT` deram 500; chegaram 3825 de 6080 e 3270 de 5790 entregas; na segunda, a única que conferia isso, 290 telas ficaram com estado velho.
- Há uma 4ª rodada com pool, interrompida por um reinício da máquina depois do cenário de 500, fora da tabela: constante 17 ms, rajada 22 ms, 500 de 500 ao abrir de uma vez, com carga da máquina de 2,0 a 2,7 nos cenários de 500.
- A variação da rajada sem pool (94 a 911 ms) não teve causa medida. A carga da máquina só foi impressa na rodada interrompida e na última janela (nesta, 0,4 a 1,7); nas seis rodadas sem pool não foi, então os tempos de janelas diferentes não se comparam.

## O que isto permite afirmar e o que NÃO permite
- **Permite:** o núcleo pode começar em Django sem custo de reverter alto (nada implementado), e o servidor de jogo fica fora dele. Neste ambiente, Django ASGI com 2 réplicas, `LISTEN/NOTIFY` e pool entrega o lobby a 500 telas dentro do alvo; e as 500 conseguem conectar de uma vez (sem eventos nesse cenário).
- **Não permite:** afirmar o mesmo em outra máquina, com proxy ou TLS, com o banco em outro host ou acima de 500; **que os eventos chegam durante ou depois de uma reconexão** (deploy ou queda com lobbies ativos); nada sobre conexões de horas, sobre as 10 pessoas de um lobby clicando juntas, sobre a queda do banco ou sobre a ordem das mensagens (o estado final de cada tela só é conferido a partir de `d5e7c36`, fora das três primeiras rodadas sem pool); escolher o frontend. O código medido era descartável: naquela medição não havia rota SSE no produto, o aviso saía depois da view (e não no `on_commit`), evento perdido não era reenviado e a escuta não era refeita (P-37, P-38 e P-39 do `PENDING.md`; a rota real entrou na Sessão 12, com as correções descritas abaixo).
- **Não medido e decidido assim mesmo:** o mesmo alvo atrás de proxy e TLS no Proxmox, onde o produto vai rodar. O host tem outra memória e outra carga (P-05). Se o alvo não passar lá, esta decisão é revista (P-40).

## Alternativas
- **NestJS, Prisma e Socket.IO (planejamento):** TypeScript de ponta a ponta com o frontend e WebSocket nativo. Não reaproveita nada do bahazar, e seria uma terceira stack para manter.
- **Go ou Rust no núcleo:** custo de linguagem sem gargalo medido; a etapa 0 passou; reabre se a medição no Proxmox reprovar (P-40).

## Implementação do tempo real (2026-12-23, Sessão 12, mixroom#212)
- **Rota:** `GET /api/lobbies/<uuid>/events/` (SSE sobre view Django async), sessão + pertencimento; 403 `not_authenticated`, 404 `not_found`, 503 `realtime_unavailable`, 405 `method_not_allowed`. Fecha a conexão do banco depois de autorizar (volta para o pool).
- **Contrato:** cada `data:` é `{"lobby": <LobbySerializer>}` lido do banco; o primeiro evento ao conectar é o snapshot atual; `{"lobby": null}` encerra o stream (lobby apagado ou membro removido). Ping `: ping` a cada 15 s. Não há delta nem replay.
- **Barramento:** `pg_notify` na transação de cada mutação que altera um lobby já existente (abrir lobby não avisa); uma conexão `LISTEN` própria fora do pool por processo, supervisor com backoff e log da causa; resync de todos os lobbies inscritos quando a escuta reconecta; retry com log se o snapshot falhar; uma tarefa de leitura por lobby por vez.
- **Saída de membro:** `membership_removed` leva `account_id`; o receptor chama `services.membership_ended`, que fecha o stream da pessoa e depois avisa o lobby (`drop_empty_lobby`).
- **Pool:** `psycopg-pool==3.3.4`, `min_size=4`, `max_size=DB_POOL_MAX` (padrão 20) por réplica; teto somado `N * (DB_POOL_MAX + 1)` (escuta incluída) tem de caber em `max_connections`; com 2 réplicas = 42 < 100. `config/asgi.py` é o ponto de entrada ASGI de desenvolvimento (exige `DJANGO_SETTINGS_MODULE`); settings de produção continuam no P-14.
- **Revogação e limites:** cada snapshot relê o pertencimento no banco antes do broadcast (ex-membro fechado mesmo se o `NOTIFY` de remoção se perdeu numa queda da escuta); a assinatura vem antes da última releitura de autorização, e fechar a resposta sem iterar também remove o inscrito; a fila de cada inscrito guarda só o último snapshot. Tetos de conexão e prazo de stream foram feitos na Sessão 13 (seção abaixo); o que continua aberto está no P-42.
- **Não medido:** o comportamento atrás de proxy/TLS e no Proxmox continua P-40; o lado da tela (P-38) vira P-41 quando houver frontend.

## Limites de conexão e prazo do stream (2026-12-23, Sessão 13, mixroom#226)
- **Tetos por processo (`Hub`, em memória):** por conta (padrão 5), por lobby (padrão 50) e por processo (padrão 250), configuráveis por `SSE_MAX_STREAMS`, `SSE_MAX_STREAMS_PER_ACCOUNT`, `SSE_MAX_STREAMS_PER_LOBBY` (inteiro 1..10 000) e prazo `SSE_STREAM_MAX_SECONDS` (padrão 600, inteiro 1..86 400), validados em `config/settings/base.py`. A checagem ocorre em `Hub.subscribe` sem `await` entre contar e inscrever, depois de autorizar o pertencimento; recusa com `429 {"code": "too_many_streams"}`. O teto vale por réplica (N réplicas = N × teto); não há teto global entre réplicas.
- **Prazo total:** `Subscriber.deadline` é marcado em `subscribe()` e não reinicia com ping ou evento; ao vencer, o gerador retorna sem emitir `{"lobby": null}` (esse frame continua significando lobby encerrado/membro removido); a reconexão passa de novo pela autorização. Ping continua a cada 15 s.
- **Vaga do teto:** `Hub._open_streams` é separado da inscrição de broadcast; a vaga só sai no `finally` do gerador (`_release`) ou no `unsubscribe` do fechamento da resposta, não quando `_close` tira do broadcast por remoção de membro/lobby. Uma resposta com `send` bloqueado continua contando contra os tetos.
- **Limites conhecidos:** (a) o prazo só é observado quando o gerador retoma; um cliente que para de ler e bloqueia o `await send` do ASGI segura tarefa/socket além do prazo e depende de timeout de escrita no servidor/proxy (P-40/P-14), não coberto pela view/response; (b) sessão expirada/logout não fecha stream aberto antes do prazo (reavaliar com login real, P-01; o teto configurável de 86 400 s amplia a janela); (c) throttle de taxa de tentativas de conexão SSE e teto entre réplicas ficam fora (P-15 / P-42); (d) consumo com 500 telas e mutações frequentes ainda não medido (P-42).

## Consequências
- Custo de reverter: baixo antes de código; médio depois do módulo CS2.
- A fronteira "núcleo ↔ gerenciador do servidor de jogo" vira contrato escrito antes da fase 3 do planejamento.

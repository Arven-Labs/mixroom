# 0002: Stack, direção: núcleo em Django e gerenciador do servidor de jogo separado

**Data:** 2026-12-21. **Status:** **direção, não decisão**. A medição da etapa 0 foi feita em 2026-12-22 (resultado abaixo); passar a "decidido" é escolha do dono, ainda não feita. Nenhum código de produto.

## Contexto
O planejamento (`project/PLANEJAMENTO.md`, §5.2) propõe Next.js, NestJS, Prisma, Socket.IO e PostgreSQL, "uma proposta inicial, não uma obrigação". Como o login é do arven (ADR 0001), a stack não herda nada de autenticação. O dono perguntou se Python e Django seriam gargalo se o produto crescer, e aceita mudar para Rust ou Go se for o caso.

## Direção
1. **Núcleo (comunidades, convites, lobby, partidas, histórico): Python, Django, DRF e PostgreSQL**, em monólito modular (núcleo pequeno que funciona sozinho e módulo CS2 opcional). É a stack do arven (backend direção) e do bahazar, e `rooms` (dono, admin, membro, convite com hash) do bahazar serve de referência de desenho.
2. **Tempo real do lobby: SSE** sobre ASGI (ADR 0005 do bahazar já escolheu polling primeiro e SSE depois). Socket.IO só se a medição mostrar necessidade de canal bidirecional.
3. **Gerenciador do servidor de jogo (RCON, MatchZy, provedores) em processo separado**. O motivo principal é **isolamento de privilégio e ciclo de vida** (senha RCON, credenciais do provedor, acesso a Docker ficam fora do processo web), não a linguagem. Com um só `LocalProvider`, a "interface" é o contrato do processo, não uma hierarquia de classes no núcleo, até existir o 2º provedor. **É também o candidato natural a Rust ou Go**, se vier gargalo, sem mexer no núcleo.
4. **Frontend:** React; Next.js só se houver motivo (o planejamento o cita; o bahazar usa Vite). Aberto.

## Por que não Rust ou Go agora
- **Custo avaliado por leitura, não por medição:** o trabalho caro do produto é manter 10 jogadores num servidor CS2 (CPU e rede do servidor de jogo), o fan-out do lobby (entregar o mesmo evento a todos os conectados) e o Postgres; nenhum deles é a linguagem do núcleo.
- Django em ASGI atende muitas conexões ociosas por processo. Com **mais de uma réplica** o evento do lobby precisa chegar à réplica que segura a conexão SSE: precisa de barramento (o ADR 0005 do bahazar nomeia `LISTEN/NOTIFY` do Postgres e diz que precisa de protótipo medido), e cada `LISTEN` segura uma conexão do Postgres. **Isto é hipótese até a etapa 0.**
- Rust já existe no workspace (arca, kin, herald); Go seria um terceiro ecossistema novo para o dono. Trocar só o gerenciador mantém essa porta aberta.

## Etapa 0: medição antes de fixar
**Antes de medir, o dono escreve o alvo** (pico de lobbies abertos e de espectadores, e a latência de entrega aceitável); o veredito compara o medido com esse alvo, e sem alvo a medição não pode reprovar. Teste descartável (PR de medição "NÃO MESCLAR", ou VM com `timeout`): Django ASGI com **2 réplicas e o barramento escolhido**, N conexões SSE ociosas e lobbies de 10 jogadores, medindo RAM, CPU, latência de entrega **e número de conexões do Postgres** por N, com workers, banco e `settings` impressos junto do resultado. Sem esse número, este ADR continua "direção" e a frase "Django aguenta" é hipótese.

## Resultado da etapa 0 (2026-12-22)

**Alvo escrito pelo dono:** 500 conexões SSE (50 lobbies de 10), p95 de até 1 s entre alguém marcar "pronto" e os outros do lobby receberem. **Critério, fixado antes de rodar:** 2 réplicas, p95 ≤ 1 s nos cenários com eventos, nenhuma entrega perdida, 500 conectadas até o fim e menos conexões no Postgres que o `max_connections` padrão (100).

**Como foi medido** (scripts em `project/medicoes/sse/`, comando no cabeçalho do `run.sh`; o CI não os roda): VM de 8 núcleos e 7,7 GiB, tudo na mesma máquina, sem TLS nem proxy; 2 réplicas de `uvicorn` 0.58.0 com 1 worker cada, sem uvloop, Django 5.2.20, psycopg 3.3.10, `postgres:17.12-alpine` sem ajuste, aplicação como superusuário; uma conexão `LISTEN` por réplica; a view SSE fecha a conexão do banco depois de autorizar o pedido. "Constante" é 10 "prontos" por segundo por 60 s; "rajada" são os N "prontos" espalhados em 5 s; a entrada é limitada a 50 conexões simultâneas, menos em "reconexão", que abre as N de uma vez (cenário acrescentado depois da revisão, informado à parte do critério). Todas as entregas abaixo são 100% das esperadas, salvo onde dito.

| 500 conexões | p95 constante | p95 rajada | reconexão em massa |
|---|---|---|---|
| sem pool, 6 rodadas | 34 a 243 ms (máx. 1,3 s numa) | 94 a 911 ms | 56 a 100 conectam, nas 3 rodadas que a mediram; o resto recebe 500 |
| sem pool, controle na janela do pool | 34 ms | 90 ms | 105 conectam |
| pool do Django, máx. 20 por réplica, 3 rodadas | 16 a 79 ms | 18 a 49 ms | 500 de 500 |

- **Veredito:** 500 conexões passam no critério. A reconexão em massa (depois de um deploy ou de uma queda) só passa **com pool**: sem ele o Postgres fica sem conexões.
- **Fechar a conexão depois de autorizar é obrigatório.** Sem isso só cerca de 97 SSE abrem e a API inteira passa a responder 500.
- **Com pool**, a maior amostra de conexões no Postgres foi 43 (amostra a cada 0,5 s: limite inferior do pico).
- **1000 conexões (folga, fora do critério):** com pool, todas reconectam e todas as entregas chegam, mas a rajada (200/s) tem p95 de 4,7 s. Sem pool, na rajada, 421 de 1000 `PUT` deram 500, só 3270 de 5790 entregas chegaram e 290 telas ficaram com estado velho.
- A variação da rajada sem pool (94 a 911 ms) não teve causa medida. A carga da máquina só foi impressa na última janela (0,4 a 1,7), então os tempos de janelas diferentes não se comparam.

## O que isto permite afirmar e o que NÃO permite
- **Permite:** o núcleo pode começar em Django sem custo de reverter alto (nada implementado), e o servidor de jogo fica fora dele. Neste ambiente, Django ASGI com 2 réplicas, `LISTEN/NOTIFY` e pool entrega o lobby a 500 telas dentro do alvo, inclusive quando todas reconectam juntas.
- **Não permite:** afirmar o mesmo em outra máquina, com proxy ou TLS, com o banco em outro host ou acima de 500; nada sobre conexões de horas, sobre as 10 pessoas de um lobby clicando juntas ou sobre a ordem das mensagens (só o estado final de cada tela é conferido); escolher o frontend. O código medido é descartável: não há rota SSE no produto, o aviso sai depois da view (e não no `on_commit`) e evento perdido não é reenviado (P-37 e P-38 do `PENDING.md`).

## Alternativas
- **NestJS, Prisma e Socket.IO (planejamento):** TypeScript de ponta a ponta com o frontend e WebSocket nativo. Não reaproveita nada do bahazar, e seria uma terceira stack para manter.
- **Go ou Rust no núcleo:** custo de linguagem sem gargalo medido; reabre se a etapa 0 reprovar.

## Consequências
- Custo de reverter: baixo antes de código; médio depois do módulo CS2.
- A fronteira "núcleo ↔ gerenciador do servidor de jogo" vira contrato escrito antes da fase 3 do planejamento.

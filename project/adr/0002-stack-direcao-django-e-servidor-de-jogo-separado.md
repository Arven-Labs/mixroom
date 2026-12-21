# 0002: Stack, direção: núcleo em Django e gerenciador do servidor de jogo separado

**Data:** 2026-12-21. **Status:** **direção, não decisão**: condicionada à medição da etapa 0 (abaixo). Nenhum código.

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

## O que isto permite afirmar e o que NÃO permite
- **Permite:** o núcleo pode começar em Django sem custo de reverter alto (nada implementado), e o servidor de jogo fica fora dele.
- **Não permite:** dizer que Django aguenta uma carga X (não medido); dizer que o produto atende o nível de usuários de uma plataforma grande; escolher o frontend.

## Alternativas
- **NestJS, Prisma e Socket.IO (planejamento):** TypeScript de ponta a ponta com o frontend e WebSocket nativo. Não reaproveita nada do bahazar, e seria uma terceira stack para manter.
- **Go ou Rust no núcleo:** custo de linguagem sem gargalo medido; reabre se a etapa 0 reprovar.

## Consequências
- Custo de reverter: baixo antes de código; médio depois do módulo CS2.
- A fronteira "núcleo ↔ gerenciador do servidor de jogo" vira contrato escrito antes da fase 3 do planejamento.

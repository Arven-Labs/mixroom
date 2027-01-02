# 0008: Frontend em React com Vite (SPA estática), sem Next.js

**Data:** 2026-12-24. **Status:** decisão do dono (opção A da Etapa B do P-07, 2026-12-24). Substitui o item 4 do ADR 0002 ("Next.js só se houver motivo") fixando o veículo: Vite.

## Contexto
- O ADR 0002 item 4 fixou React e deixou Next.js como opcional "só se houver motivo"; o planejamento original (`PLANEJAMENTO.md` §5.2) citava Next.js.
- O backend é uma API JSON fechada e same-origin: `SessionAuthentication`, `IsAuthenticated`, só JSON e CSRF do Django (`backend/config/settings/base.py`, `REST_FRAMEWORK`); não há CORS configurado. O SSE do lobby (`GET /api/lobbies/<uuid>/events/`, `backend/apps/lobbies/views.py`) é consumido pelo navegador (`EventSource` ou `fetch` com stream).
- Comunidades são privadas por padrão (`PLANEJAMENTO.md` §4); não há requisito de página pública indexável nem de SSR.
- O login será OIDC, cliente do arven, sem senha nem tela de login próprias (ADR 0001); nada implementado ainda (P-01).
- Privacidade do dia a dia: uma VM no Proxmox, memória disputada (P-05); proxy/TLS e deploy ainda abertos (P-14/P-40).
- Precedente no workspace: `bahazar/frontend` é React + TypeScript + Vite, com `vite.config.ts` fazendo proxy de `/api` para o Django em desenvolvimento e build estático.

## Decisão
1. **Frontend = React + TypeScript + Vite (SPA)**, em `frontend/` quando a tela existir (P-41). Em desenvolvimento, o proxy do Vite encaminha `/api` ao Django (uma origem no navegador, cookies e CSRF sem CORS). Em produção, `vite build` gera estáticos servidos na mesma origem do `/api` pelo proxy reverso/Tunnel (P-40/P-14), **sem processo Node de aplicação**.
2. **Sessão, CSRF e login continuam no Django.** O frontend não guarda sessão nem implementa login; o fluxo OIDC do arven (P-01) é conduzido pelo backend e a SPA só consome a API.
3. **SSE consumido direto no cliente** (`EventSource` ou `fetch` com stream e backoff). Os limites do `EventSource` nativo (não expor `429`/`Retry-After` de `throttled`/`too_many_streams`) valem em qualquer framework e ficam com o P-41.
4. Testes na linha do bahazar: Vitest + Testing Library para componentes e lógica; E2E em navegador (Playwright) depois, se necessário; job próprio no CI, sem acoplar ao job Python.

## Alternativas descartadas
- **Next.js:** exigiria processo Node em produção e convenções de servidor (RSC, route handlers, rewrites). Só paga o custo com páginas públicas indexáveis/SSR ou streaming de páginas no servidor, nada disso no escopo atual; e tentaria a colocar sessão/autenticação no servidor do front, duplicando o contrato do arven (ADR 0001). Se um dia houver páginas públicas com SEO, a decisão é outra fatia/ADR (área pública separada), não migração cega do app privado.
- **Templates Django + HTMX:** reabriria o ADR 0002 (React decidido); o lobby com assentos, times e estado ao vivo pede estado no cliente.
- **Autenticação no frontend (ex.: Auth.js/BFF):** segunda camada de sessão/login, contra o ADR 0001.

## Consequências
- **Reverter:** baixo hoje (nada existe). Com o app pronto, migrar para Next é médio (componentes React e chamadas de API reaproveitam; mudam roteamento, entrypoint e busca de dados), e o backend não muda enquanto a API continuar a mesma.
- O P-41 constrói a tela do lobby sobre esta escolha; o P-07 fecha e o P-41 segue aberto.
- Comportamento de SSE através do proxy/Tunnel e TLS continua não medido (P-40); o build estático na mesma origem depende do proxy reverso (P-14/P-40).
- **O que muda esta decisão:** requisito real de páginas públicas indexáveis/SSR ou decisão de produto de servir HTML renderizado a usuários anônimos.
- **Não verificado:** nada executado (não há frontend); versões atuais de Vite/React não fixadas aqui (entram no PR de dependências do P-41, conforme `padrao/dependencias-novas.md`); servidor de estáticos/proxy de produção fica junto do P-14/P-40.

## Implementação (2026-12-24, Sessão 27, mixroom#422 — 1ª fatia do P-41)
- `frontend/` criado com React 19.3.1 + TypeScript 6.0.3 + Vite 8.3.8 e as versões de teste/lint do `bahazar/frontend` (`package-lock.json`, `npm audit` 0 no CI); proxy `/api` de dev para `VITE_BACKEND_URL` ou `http://localhost:8000`; job `Frontend (lint, types, tests and build)` no CI (Node 24, actions por SHA; ainda não obrigatório no ruleset).
- Tela de **leitura** do lobby em `/lobbies/<uuid>` (barra final opcional, UUID em minúsculas): consome `GET /api/lobbies/<id>/events/` via `fetch` + `ReadableStream` (não `EventSource`, que não expõe status/`Retry-After` e reconecta sozinho), parser SSE próprio com tetos, transição pura (snapshot substitui estado; `{"lobby": null}` encerra; fim de stream reconecta; `429 throttled` espera o `Retry-After` limitado a 60 s; `429 too_many_streams` é cota com backoff; `404`/`403 not_authenticated` terminais; 503/5xx/rede com backoff exponencial base 1 s/teto 30 s/jitter até metade; `200` sem `text/event-stream` vira retry `servidor`; `429` sem `code` conhecido é retry `outro`). Sem login, ~~navegação~~ ou ~~escrita (nenhuma rota emite o cookie CSRF hoje)~~ (3ª fatia, abaixo); sem E2E em navegador real e sem proxy/TLS (P-40). Limites e registro completo no P-41 do `PENDING.md` e na Sessão 27 de `SESSIONS.md`.

## Implementação (2026-12-26, Sessão 28, mixroom#451 — 2ª fatia do P-41)
- Lista de comunidades em `/` e detalhe em `/communities/<uuid>`, só leitura, com link para o lobby aberto. Navegação por `<a href>` com carga de página, sem biblioteca de rotas: o servidor de estáticos precisa devolver `index.html` para essas rotas (P-40).

## Implementação (2026-12-26, Sessão 30, mixroom#511 — 3ª fatia do P-41)
- Primeira escrita: botão de "pronto" na tela do lobby. `GET /api/csrf/` devolve `{"token": ...}` (só para conta autenticada; o cookie é gravado pelo `CsrfViewMiddleware`) e o `PUT` leva o token em `X-CSRFToken`, pedido antes de cada escrita. O SSE continua sendo a única fonte do estado: a resposta do `PUT` não altera a tela. A origem precisa ser a mesma para o navegador e para o Django: o proxy de dev preserva o `Host` (um teste recusa `changeOrigin: true`), e em produção vale o que está no P-40. Limites no P-41.

## Implementação (2026-12-26, Sessão 31, mixroom#537 — 4ª fatia do P-41)
- Entrar e sair do lobby (`POST .../join/` e `.../leave/`), pela mesma escrita com token do "pronto". O estado do clique mora num componente que não desmonta quando o assento aparece ou some, senão o snapshot que confirma o pedido o abortaria. O aviso de falha guarda o pedido e só some quando o snapshot o atende. Limites no P-41.

## Implementação (2026-12-26, Sessão 32, mixroom#559 — 5ª fatia do P-41)
- Abrir lobby (`POST /api/communities/<id>/lobbies/`) na página da comunidade, pela mesma escrita com token. Aqui o `id` da resposta é usado, só para navegar até `/lobbies/<id>`, e precisa ser UUID. 409 `lobby_already_open` e 404 recarregam a página em vez de mostrar erro. Limites no P-41.

## Implementação (2026-12-27, Sessão 33, mixroom#576 — 6ª fatia do P-41)
- Encerrar lobby (`POST /api/lobbies/<id>/close/`) na tela do lobby, para quem o abriu ou a dona; o papel vem do `role` do detalhe da comunidade e só decide o que desenhar (quem autoriza é o servidor). Confirmação em dois passos na própria tela. "Confirmar encerramento" cobre a borda de baixo de onde estava "Encerrar lobby", então ignora o clique com `detail > 1` (2º de um clique duplo); o jsdom não vê essa sobreposição, medida no Chromium. Limites no P-41.

## Implementação (2026-12-28, Sessão 44, mixroom#934 — 17ª fatia do P-41)
- Ao se recarregar, a página da comunidade guarda a altura que tinha (`--altura-guardada`, lida antes da troca), e o CSS a segura enquanto houver um "Carregando" dentro de `.tela`. A posição não muda; a área visível fica vazia até os dados chegarem (decisão do dono, contra manter o conteúdo antigo na tela).
- A altura fica num `::after` de 1 px, fora do `<main>`. Com `min-height` no `<main>`, ligar e desligar a regra desligava a ancoragem de rolagem, e a página pulava quando a lista de convites recarregava (medido no Chromium). O degradê do fundo passou a `no-repeat`, senão recomeçava no meio da área vazia. Limites no P-41.
- Desde a Sessão 68 (2027-01-01, mixroom#1243), o sucesso de registrar, cancelar e corrigir leva o foco ao cabeçalho "Partidas" com `preventScroll`, para a posição continuar a mesma (medido no Chromium a 375, 390 e 430 px, build real com API simulada). Sem a opção, o `focus()` rolava até o cabeçalho.

## Implementação (2026-12-28, Sessão 43, mixroom#898 — 16ª fatia do P-41)
- A dona corrige o resultado em cada partida do histórico, com o mesmo `PUT` do registro (só o 200 confirma) e confirmação "Trocar … por …?". A frase do registro passou a "só a responsável pode corrigir" (decisão do dono).
- Registro e correção dividem o formulário, o aviso e o envio. Uma escrita por vez na página. ~~Depois de salvar, a página volta ao topo: limite no P-41, a tratar em fatia própria (decisão do dono).~~ (tratado na Sessão 44, acima).

## Implementação (2026-12-28, Sessão 42, mixroom#861 — 15ª fatia do P-41)
- Na seção "Em andamento", quem iniciou ou a dona registra o resultado (`PUT /api/matches/<uuid>/result/`, só o 200 confirma) ou cancela (`POST .../cancel/`, só o 204), cada um com confirmação. A tela só decide o que desenhar; quem autoriza é o servidor.
- Com o envio em voo, "Abrir lobby", "Sair da comunidade", "Gerar convite" e "Revogar" ficam apagados. Os dois últimos por medição: em 390, 412 e 430 px "Gerar convite" subia, aceso, para o lugar de "Confirmar resultado" (decisão do dono). Limites no P-41.

## Implementação (2026-12-28, Sessão 41, mixroom#829 — 14ª fatia do P-41)
- "Iniciar partida" no lobby (`POST /api/lobbies/<id>/matches/`, só o 201 confirma) e partidas na página da comunidade (`GET /api/communities/<uuid>/matches/`, primeira página de 50). Com a confirmação de início aberta, "Encerrar lobby" fica apagado: medido no navegador, "Confirmar encerramento" nascia no lugar do botão tocado (decisão do dono).
- A falha das partidas aparece no alto da página, e o "Tentar de novo" recarrega membros e partidas, para não marcar quem acabou de entrar como "Ex-membro" (decisões do dono). Limites no P-41.

## Implementação (2026-12-27, Sessão 40, mixroom#798 — 13ª fatia do P-41)
- Mover jogador de time pelo cartão (`PUT .../seats/<member_id>/team/`), para quem abriu o lobby ou a dona; o servidor decide. O quadro saiu para `Quadro.tsx` e passou a ser desenhado pelas ações (`MinhaVaga.tsx`), que passam os controles de cada cartão: o movimento divide o mesmo "um envio por vez" das outras ações. O `member_id` vem do snapshot e só vira URL se for UUID. A falha do movimento aparece depois do quadro, presa no rodapé (`position: sticky`, com a largura do aviso, para a faixa não engolir cliques). Limites no P-41.

## Implementação (2026-12-27, Sessão 39, mixroom#745 — 12ª fatia do P-41)
- "Convites ativos" na página da comunidade, para a responsável (`GET /api/communities/<uuid>/invites/` e `DELETE .../invites/<uuid>/`). Só o 204 confirma a revogação; sem resposta, a lista seguinte sem o convite a confirma. Refazer a lista não remonta a página.
- Toda lista carregada sem o convite do código na tela apaga o código (decisão do dono): convite que sai dos ativos não volta. A lista só desmente o código que estava na tela quando foi desenhada. Limites no P-41.

## Implementação (2026-12-27, Sessão 38, mixroom#708 — 11ª fatia do P-41)
- "Sair da comunidade" (`POST /api/communities/<uuid>/leave/`, sem corpo) na página da comunidade, em dois passos, para quem não é a responsável. 204 e 404 `not_found` vão para "Minhas comunidades" substituindo a página no histórico.
- A saída e o "Abrir lobby" esperam um pelo outro: a troca de página de um cortaria o pedido do outro sem aviso. Depois de o lobby ser criado, a saída segue apagada. Limites no P-41.

## Implementação (2026-12-27, Sessão 37, mixroom#675 — 10ª fatia do P-41)
- "Entrar com convite" em "Minhas comunidades" (`POST /api/invites/redeem/`). O código vai só no corpo do pedido; o estado mora na página (`useResgate`), e a recarga da lista não aborta o envio.
- Sair da página aborta o envio e apaga o código e o aviso (decisão do dono para o apagamento). Cada recusa exige status e `code` juntos; o que não casa vira "Não foi possível confirmar". Limites no P-41.

## Implementação (2026-12-27, Sessão 36, mixroom#633 — 9ª fatia do P-41)
- "Gerar convite" na página da comunidade (`POST /api/communities/<uuid>/invites/`), para a responsável. O código só existe na memória da aba: o estado mora na página (`useConvite`), fora do trecho que a recarga remonta, e é apagado no `pagehide` e na restauração pelo "voltar". Não vai para URL, armazenamento nem log.
- A carga da comunidade tem prazo de 10 s (decisão do dono), porque uma recarga presa esconderia um código que não volta. Limites no P-41.
- A recarga no "voltar" e o aviso do envio descartado da 8ª fatia foram aprovados pelo dono antes do merge do #606.

## Implementação (2026-12-27, Sessão 35, mixroom#606 — 8ª fatia do P-41)
- "Criar comunidade" em "Minhas comunidades" (`POST /api/communities/`). O helper de escrita com CSRF passou para `api/escrita.ts`, usado pelo lobby e pelas comunidades.
- Comunidade não se apaga, então sem confirmação do servidor a tela recarrega a lista antes de a pessoa repetir; o nome e o aviso ficam no estado da página, fora do trecho remontado. A leitura da lista tem prazo de 10 s por ser essa a saída. A página restaurada pelo "voltar" (`pageshow` com `persisted`) também recarrega; esse caminho só tem prova por teste. Limites no P-41.

## Implementação (2026-12-27, Sessão 34, mixroom#592 — 7ª fatia do P-41)
- Sortear os times (`POST /api/lobbies/<id>/teams/shuffle/`) na tela do lobby, para quem o abriu ou a dona, apagado com menos de 2 sentados (`MIN_PARA_SORTEAR`, unido ao `rules.py` por teste). Os times vêm só do snapshot.
- O aviso de falha das ações do lobby fica **abaixo** dos botões: acima deles os empurrava, e o clique repetido caía em outro botão. O teste fixa a ordem no DOM; a geometria foi medida no Chromium. Limites no P-41.

## Atualização (2026-12-29, Sessão 57, P-32, mixroom#1103)
- O comando do lobby aberto e da partida em andamento passou a exigir, para quem não é dono, pertencimento contínuo desde a abertura/início: menções anteriores a "quem abriu ou a dona" e "quem iniciou ou a dona" valem com essa condição (P-32). A API expõe `created_by_active`/`started_by_active` (`iniciadorAtivo` no TS) para a tela esconder os controles de quem saiu e voltou.

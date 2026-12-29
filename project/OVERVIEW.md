# MixRoom: visão geral

## O que é
Plataforma simples de comunidades que organizam partidas, eventos e atividades em grupo. Nasceu de uma necessidade concreta (partidas fechadas de CS2 entre amigos), mas o núcleo não é limitado a um jogo: o CS2 é o primeiro módulo. O documento do dono está em [`PLANEJAMENTO.md`](PLANEJAMENTO.md).

## Princípios
Simplicidade; comunidades independentes (membros, convites, regras e histórico próprios); family-friendly; flexibilidade (partidas casuais, amistosos, campeonatos, ranking opcional); expansível sem acoplar tudo ao CS2; infraestrutura econômica (uma VM no Proxmox no começo).

## Decisões
| ADR | Decisão | Estado |
|---|---|---|
| [0001](adr/0001-login-so-pelo-arven.md) | Login só pelo arven; este repo não guarda senha | proposto |
| [0002](adr/0002-stack-direcao-django-e-servidor-de-jogo-separado.md) | Stack: núcleo em Django, gerenciador do servidor de jogo separado | decidido (falta medir no Proxmox, P-40) |
| [0003](adr/0003-nome-provisorio-repo-publico-e-agpl.md) | Nome provisório, repo público, AGPL-3.0 | decidido |
| [0004](adr/0004-layout-do-backend-e-conta-local.md) | Layout do backend e conta local sem senha | decidido |
| [0005](adr/0005-sinal-de-saida-de-membro.md) | Saída de membro: aviso por sinal e memória de quem saiu | decidido |
| [0006](adr/0006-partida-como-registro-proprio.md) | Partida como registro próprio, com resultado digitado | decidido |
| [0007](adr/0007-limite-de-taxa-no-postgres.md) | Limite de taxa por escopo e conta no Postgres, com janela deslizante | decidido |
| [0008](adr/0008-frontend-react-com-vite.md) | Frontend React + TypeScript + Vite (SPA estática), sem Next.js | decidido (tela do lobby no P-41) |
| [0009](adr/0009-identidade-publica-por-comunidade.md) | `member_id` opaco por comunidade no lugar do `account_id` global | decidido (implementado na Sessão 26, mixroom#401) |

## Escopo do MVP
Ver "Definição de pronto para o primeiro teste" em `PLANEJAMENTO.md` §10: criar comunidade, entrar por convite, 10 pessoas no lobby, formar times, iniciar partida de CS2, conectar de redes diferentes, concluir e registrar o resultado. Não entram ELO, cosméticos, torneios, vários jogos nem cloud sob demanda.

## Status
Backend Django (`backend/`) com a conta local, a API de comunidades (criar, listar paginado por cursor `{"communities", "next_cursor"}` em páginas de 10 e teto de 20 comunidades ativas por conta, ver), a de convites (criar, listar, revogar, resgatar; os convites mortos acima de 50 por comunidade são podados na criação, P-23), a de membros (sair, remover, banir, desbanir), a de ex-membros (listar, só a dona, `GET /api/communities/<id>/former-members/`), a do lobby (abrir, entrar, sair, pronto, encerrar, sortear e ajustar times, além da rota SSE `GET /api/lobbies/<uuid>/events/` com `LISTEN/NOTIFY`, snapshots, tetos de conexão por conta/lobby/processo, prazo de stream e limite de taxa de tentativas SSE (escopo `lobby_events`, 30/min por conta) e a de partidas (iniciar, histórico paginado por cursor com `next_cursor` e teto de 500 partidas encerradas por comunidade, limpar histórico encerrado pela dona em `POST /api/communities/<id>/matches/clear/`, resultado digitado, cancelar, apagar) e a de edição da comunidade (renomear em `PATCH /api/communities/<id>/`, 200, e excluir em cascata em `DELETE /api/communities/<id>/`, 204, só a dona; escopo `community_change` 30/min; o sinal `community_deleted` fecha os streams SSE dos lobbies da comunidade), com `member_id` opaco por comunidade no lugar do `account_id` em todas as respostas e rotas de membro/ban/assento (ADR 0009), e com o frontend parcial em `frontend/` (React + TS + Vite, ADR 0008): a tela de leitura do lobby em `/lobbies/<uuid>` consome o SSE via `fetch` + `ReadableStream`, aplica snapshots, fecha em `{"lobby": null}`, reconecta no fim do stream e trata 404/403/429/503/rede, mais a lista de comunidades em `/` (com "Criar comunidade") e o detalhe em `/communities/<uuid>` (membros, link do lobby aberto e, sem lobby, o botão "Abrir lobby"), e, na tela do lobby, entrar, sair, marcar "pronto", sortear os times, mover cada jogador entre eles e encerrar (quem abriu ou a dona; encerrar em dois passos), com o token CSRF de `GET /api/csrf/`; quem abriu o lobby ou a dona inicia a partida, e todo membro vê a que está em andamento e o histórico na página da comunidade (P-41 parcial; quem iniciou ou a dona registra o resultado ou cancela, a dona corrige/apaga pelo histórico, limpa o histórico encerrado, renomeia a comunidade e a exclui em dois passos; falta o login P-01 e restam os limites registrados no P-41 (decisões de 2026-12-29: banir vale para a conta e convite é da comunidade, banir não revoga convites, a dona revoga convites ativos pela tela; resposta perdida na moderação mantém o aviso e "Tente de novo"; listas de membros e banidos mostram segundos; confirmação de exclusão só na tela com sessão/CSRF/dona)); o job `Frontend (lint, types, tests and build)` roda no CI (não é obrigatório no ruleset) e há 966 testes Vitest/RTL; a responsável gera o código de convite, vê os ativos e os revoga na página da comunidade, e quem o recebe entra por "Minhas comunidades" (com sessão: não há tela de login); quem não é a responsável sai da comunidade pela própria página, em dois passos. Para ver as telas sem login há o script de desenvolvimento `backend/devtools/sessao_falsa.py` (README). Sem login. Desde a Sessão 20 há `config/settings/prod.py` com as travas de produção e `check --deploy` no CI (P-14 parcial; falta proxy/teto de corpo/deploy, P-40). **Bloqueio para usuários reais:** o login do arven (P-10 do arven) não existe ainda; até lá, só desenvolvimento com identidade falsa.

## Licença
AGPL-3.0.

# 0001: Login só pelo arven; o MixRoom não guarda senha

**Data:** 2026-12-21. **Status:** decisão do dono (2026-12-21); **proposto** até a leitura dele. Espelha o [ADR 0012 do arven](https://github.com/Arven-Labs/arven/blob/main/project/adr/0012-login-de-pessoas-nos-produtos-vive-no-arven.md) (proposto; arven#67). Nenhum código.

## Contexto
O MixRoom nasce para organizar partidas entre amigos. Autenticação é a área de maior risco (AGENTS.md §4) e o ecossistema decidiu que o login de pessoas nos produtos web tem um só dono: o arven (ADR 0003 e 0008 do arven, mesclados, e ADR 0012, **ainda proposto**). O bahazar tem hoje um login próprio (allauth), que a decisão tornou provisório (ADR 0025 do bahazar). Copiá-lo para cá criaria a segunda base de senhas.

## Decisão
1. **Nenhuma senha de login, reset de senha, verificação de e-mail ou tela de cadastro neste repo.** O "entrar" é um redirecionamento ao emissor configurado (o arven na implantação da Arven Labs). O staff (moderador, admin) também entra só por OIDC, com uma flag local de papel: **nenhum backend em `AUTHENTICATION_BACKENDS` autentica por senha** (subclasse do `ModelBackend` com `authenticate` devolvendo `None`, para manter as permissões), com o teste comportamental e a checagem de senha utilizável do ADR 0012 do arven, item 2 (decidido pelo dono, 2026-12-21).
2. **O produto é cliente OIDC com emissor configurável** (ADR 0012 do arven, itens 3 e 4; a regra de recusa do emissor e a validação do `id_token` moram lá, sem cópia aqui): na implantação da Arven Labs o emissor é o arven; quem hospeda por conta própria aponta para o próprio IdP.
3. **A chave externa do usuário é o par (`iss`, `sub`)**; na implantação da Arven Labs o `sub` é o `account_id` (UUID v7 minúsculo com hífens, ADR 0009 do arven). Dentro do MixRoom, uma linha local por conta (chave primária própria) com a chave (`iss`, `sub`) única e imutável enquanto a conta existe; o `account_id` só entra por `id_token` validado e não aparece em URL, tela nem API pública. Nome de usuário, avatar e e-mail não são chave. O perfil de jogador (apelido na comunidade, cartão) é dado do MixRoom. **Um SteamID ligado ao perfil é dado do produto, não login.**
4. **Cada comunidade, partida e resultado é dado do MixRoom**; o arven não os guarda. Se a conta é excluída no arven, o MixRoom **apaga ou desvincula** os dados ligados a ela: o `account_id` e os dados pessoais saem da linha local, e o que outros jogadores referenciam (resultado de uma partida de 10) permanece pelo id local (mecanismo no P-10 do arven).
5. **Em desenvolvimento** o provedor de identidade falso é **outro processo** (servidor OIDC de teste), nunca um ramo de código do produto, e nunca em produção (ADR 0012 do arven, item 9). **Exceção provisória (decisão do dono, 2026-12-26, mixroom#491):** enquanto não houver login, `backend/devtools/sessao_falsa.py` cria dados de exemplo e uma sessão para ver as telas. Fica fora do produto (nada em `apps/` ou `config/` o importa, e um teste confere), só roda com a chave pública de dev, num banco local e sem conta de outro emissor. **Sai junto com o login (P-01).**
6. **Convites por código** (entrar numa comunidade) são autorização do MixRoom, não identidade: quem usa o convite já está autenticado pelo arven.

## O que isto permite afirmar e o que NÃO permite
- **Permite:** o MixRoom não precisa de senha, e-mail transacional nem proteção de força bruta de **login**. **O código de convite continua sendo um segredo que se pode adivinhar:** precisa de entropia, prazo e limite de taxa (item 6 da Decisão, acima, e `PLANEJAMENTO.md` §4, "abuso de convites"; o ADR ainda não define entropia, prazo nem limite: fica para o módulo de comunidades).
- **Não permite:** dizer que o login existe. O arven não tem backend de conta (P-05 e P-09 abertos); o contrato para produtos de web é o **P-10 do arven**, aberto. **O MixRoom só recebe usuários reais depois dele.** O protocolo é OIDC padrão (ADR 0012 do arven, item 3); o que falta é o contrato, incluindo se o emissor da Arven Labs é o Keycloak ou o portal e quem gera o `account_id` (P-10).

## Alternativas descartadas
- **Copiar `accounts` e o allauth do bahazar:** segunda base de senhas, contra o ADR 0012 do arven.
- **Fazer o MixRoom dentro do bahazar:** acopla um organizador de partidas a um jogo de economia virtual (domínio, CI e público diferentes) e não resolve a identidade.

## Consequências
- O MixRoom **atrasa se o arven atrasar**, e o arven trabalha antes para o anchor (produto da vez do dono). O desenvolvimento segue com o provedor falso.
- Mudar o contrato do P-10 muda este ADR (baixo custo hoje, nada implementado).
- Porque a identidade é externa, a **stack do MixRoom é livre** (ADR 0002).

## Não verificado
- Nada executado. O ADR 0012 do arven está mesclado como **proposto** (arven#67), e o P-10 segue aberto.

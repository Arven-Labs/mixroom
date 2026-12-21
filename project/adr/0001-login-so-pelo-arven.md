# 0001: Login só pelo arven; o MixRoom não guarda senha

**Data:** 2026-12-21. **Status:** decisão do dono (2026-12-21); **proposto** até a leitura dele. Espelha o [ADR 0012 do arven](https://github.com/Arven-Labs/arven/blob/main/project/adr/0012-todo-login-do-ecossistema-vive-no-arven.md) (proposto; arven#67). Nenhum código.

## Contexto
O MixRoom nasce para organizar partidas entre amigos. Autenticação é a área de maior risco (AGENTS.md §4) e o ecossistema já decidiu ter um só dono dela: o arven (ADR 0003, 0008 e 0012 do arven). O bahazar tem hoje um login próprio (allauth), que a decisão tornou provisório (ADR 0025 do bahazar). Copiá-lo para cá criaria a segunda base de senhas.

## Decisão
1. **Nenhuma tabela de senha, reset de senha, verificação de e-mail ou tela de cadastro neste repo.** O "entrar" é um redirecionamento ao arven.
2. **A chave do usuário é o `account_id`** (UUID v7 minúsculo com hífens, ADR 0009 do arven). Nome de usuário, avatar e e-mail não são chave. O perfil de jogador (apelido na comunidade, cartão) é dado do MixRoom.
3. **Cada comunidade, partida e resultado é dado do MixRoom**; o arven não os guarda.
4. **Em desenvolvimento** vale um provedor de identidade falso, só em dev e em teste, nunca em produção. Ele não vira o login do produto.
5. **Convites por código** (entrar numa comunidade) são autorização do MixRoom, não identidade: quem usa o convite já está autenticado pelo arven.

## O que isto permite afirmar e o que NÃO permite
- **Permite:** o MixRoom não precisa de senha, e-mail transacional nem proteção de força bruta de login.
- **Não permite:** dizer que o login existe. O arven não tem backend de conta (P-05 e P-09 abertos); o contrato para produtos de web é o **P-10 do arven**, aberto. **O MixRoom só recebe usuários reais depois dele.** Também não diz qual protocolo será usado (OIDC direto no IdP ou contrato do arven).

## Alternativas descartadas
- **Copiar `accounts` e o allauth do bahazar:** segunda base de senhas, contra o ADR 0012 do arven.
- **Fazer o MixRoom dentro do bahazar:** acopla um organizador de partidas a um jogo de economia virtual (domínio, CI e público diferentes) e não resolve a identidade.

## Consequências
- O MixRoom **atrasa se o arven atrasar**, e o arven trabalha antes para o anchor (produto da vez do dono). O desenvolvimento segue com o provedor falso.
- Mudar o contrato do P-10 muda este ADR (baixo custo hoje, nada implementado).
- Porque a identidade é externa, a **stack do MixRoom é livre** (ADR 0002).

## Não verificado
- Nada executado. O ADR 0012 do arven e o P-10 estão em revisão (arven#67).

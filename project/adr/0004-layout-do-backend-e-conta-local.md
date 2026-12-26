# 0004: Layout do backend e conta local

**Data:** 2026-12-21. **Status:** decisão do dono (plano da primeira fatia, aprovado em 2026-12-21).

## Contexto
O ADR 0002 aponta Django e o ADR 0001 proíbe senha de login. Trocar o model de usuário depois da primeira migração é caro, então ele é decidido antes de qualquer outra tabela.

## Decisão
1. **Layout:** um backend Django em `backend/` (no lugar do `apps/api` do `PLANEJAMENTO.md` §5.1), com `config/` e um app por domínio em `apps/`. Testes em `backend/tests/`. Ferramentas de desenvolvimento, fora do produto, em `backend/devtools/` (Sessão 29; `apps/` e `config/` não a importam).
2. **Fronteira de módulos:** o núcleo nunca importa um módulo de jogo. Um módulo de jogo pode depender do núcleo.
3. **Conta local** (`accounts.Account`, `AbstractBaseUser` sem `PermissionsMixin`): `id` UUID próprio, e (`iss`, `sub`) únicos e não vazios. Sem nome nem e-mail. O `id` é o `USERNAME_FIELD` e o texto da conta. Chaves estrangeiras para a conta usam `PROTECT`: excluir conta é desvincular (ADR 0001, item 4), e nesse dia `iss` e `sub` precisarão aceitar nulo.
4. **Sem senha:** o único backend é uma subclasse do `ModelBackend` cujos `authenticate` e `aauthenticate` devolvem `None`.
5. **Produção só com travas:** desde a Sessão 12 (mixroom#212) há `config/asgi.py` para a rota SSE, exigindo `DJANGO_SETTINGS_MODULE` (ex.: `config.settings.dev`; sem default para não subir dev por omissão). Desde a Sessão 20 (P-14, mixroom#299) existe `config/settings/prod.py` com chave/hosts obrigatórios, cookies `Secure`, HSTS, HTTPS e `check --deploy` no CI; continua sem `wsgi`, sem deploy e sem proxy (P-40: teto de corpo, `SECURE_PROXY_SSL_HEADER` e timeout de escrita). Quando o deploy entrar, ele nasce com o que ainda falta no `PENDING.md`.

## Alternativas descartadas
- **`User` padrão do Django:** traz usuário, e-mail e senha, e trocar depois custa caro.
- **`AUTHENTICATION_BACKENDS = []`:** `authenticate()` falha por configuração e não dá para abrir sessão nem em teste.
- **`sub` como `USERNAME_FIELD`:** ignora o emissor e põe o identificador externo em logs.

## O que isto permite afirmar e o que NÃO permite
- **Permite:** que senha nenhuma autentica por este código.
- **Não permite:** dizer que existe login. O Django ainda aceita gravar uma senha utilizável numa conta; a checagem que recusa isso na subida vem com o OIDC.

## Não depende
Esta fatia não depende da medição do ADR 0002 (P-02), que precisa acontecer antes do tempo real do lobby.

# mixroom: Log de sessões

Mais recente no topo.

### 2026-12-21 — Sessão 1 (criação do repo, docs iniciais e governança; só docs)

- **Pedido:** o dono quis organizar partidas de CS2 entre amigos numa plataforma de comunidades e perguntou se fazia dentro do bahazar. Decisões dele: repo próprio (`Arven-Labs/mixroom`, **público**, AGPL-3.0), **login 100% no arven**, e a direção de stack (Django no núcleo, gerenciador do servidor de jogo separado, Rust ou Go só se vier gargalo). Produto da vez (anchor): nada.
- **Feito:** repo criado; PR #1 (docs: README, OVERVIEW, PENDING, PLANEJAMENTO, ADR 0001 e 0002), mesclado **sem nenhum check** (o repo ainda não tinha CI nem ruleset); este PR (governança): `guard`, template de PR, `dependabot.yml` (só GitHub Actions), `.github/SECURITY.md`, `INDEX.md`, ADR 0003 e este registro.
- **Registros irmãos (já mesclados):** ADR 0012 do arven (arven#67, **proposto**) e ADR 0025 do bahazar (bahazar#1692, proposto).
- **Leitura de segurança do conteúdo público** (`security-auditor`, 2026-12-21, relatório literal no scratchpad da sessão, não versionado; o repo já era público): **nenhum segredo, chave, token, IP, porta, hostname, provedor ou endereço** no conteúdo nem no histórico (7 commits, `git grep`; sem `gitleaks` instalado: "não achei" não prova ausência). Aplicado neste PR: README e ADR 0001 deixam de falar no presente de algo não implementado; ressalva do convite (segredo adivinhável); nota do `PLANEJAMENTO.md` sobre as edições; P-09 (rede do servidor de jogo separada da de casa), P-10 (nada de infraestrutura ou credencial no repo) e P-11 (idade mínima e LGPD art. 14).
- **Aberto, do dono:** (a) o e-mail pessoal e o nome ficam nos metadados dos commits (autor e `Signed-off-by`); **não** reescrever o histórico sem decisão dele (irreversível, não alcança `refs/pull/1/head`); a saída para a frente é o e-mail `noreply` do GitHub; (b) o desenho da rede (P-09); (c) a marca "MixRoom" não foi checada.
- **Governança do repo:** o `guard` e o ruleset **ainda não valem**. Esta entrada não diz "protegido": o ruleset, o secret scanning, a push protection, o `delete_branch_on_merge`, o private vulnerability reporting e o `sha_pinning_required` só são ligados depois de o `guard` rodar verde na `main` (`padrao/README.md`, "Ordem de aplicação"); o resultado lido de volta pela API entra no ADR 0023 do workspace e numa nota curta aqui.
- **Não verificado:** nada executado no código (não há). Nome em registros de marca e de pacotes. Se o RCON do CS2 escuta em TCP na porta do jogo (de memória).
- **Fica:** mesclar este PR; confirmar o `guard` verde na `main`; ligar o ruleset e a segurança pela API; checkout no workspace e o ADR 0023 do workspace.

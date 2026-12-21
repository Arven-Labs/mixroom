# Política de segurança

## Como reportar uma vulnerabilidade

**Não abra uma issue pública.** Use o relato privado do GitHub: aba **Security** do repositório, **Report a vulnerability** (`https://github.com/Arven-Labs/mixroom/security/advisories/new`).

Inclua o que for possível: o que acontece, passos para reproduzir, versão ou commit afetado e o impacto que você enxerga.

## O que esperar

Este é um projeto mantido por uma pessoa, sem prazo garantido de resposta. A intenção é confirmar o recebimento e responder o quanto antes, e creditar quem reportou, se a pessoa quiser.

## Escopo

Hoje o repositório contém só documentação e o workflow de CI; não há código em execução. Quando houver (comunidades, lobby, gerenciador do servidor de jogo), esta política passa a cobrir esse código. O login não será feito aqui: a decisão é que ele viva no arven (ver `project/adr/0001-login-so-pelo-arven.md`, proposto; nada implementado). Segredos não devem entrar no repositório; o CI barra, pelo nome, arquivos que parecem segredo (não olha o conteúdo).

# Política de segurança

## Como reportar uma vulnerabilidade

**Não abra uma issue pública.** Use o relato privado do GitHub: aba **Security** do repositório, **Report a vulnerability** (`https://github.com/Arven-Labs/mixroom/security/advisories/new`).

Inclua o que for possível: o que acontece, passos para reproduzir, versão ou commit afetado e o impacto que você enxerga.

## O que esperar

Este é um projeto mantido por uma pessoa, sem prazo garantido de resposta. A intenção é confirmar o recebimento e responder o quanto antes, e creditar quem reportou, se a pessoa quiser.

## Escopo

Esta política cobre o código do repositório (hoje, o esqueleto do backend em `backend/`; nada está implantado). O login não será feito aqui: a decisão é que ele viva no arven (ver `project/adr/0001-login-so-pelo-arven.md`, proposto; nada implementado). Segredos não devem entrar no repositório; o CI barra, pelo nome, arquivos que parecem segredo (não olha o conteúdo).

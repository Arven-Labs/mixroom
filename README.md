# MixRoom (nome provisório)

Plataforma simples para comunidades que querem organizar partidas, eventos e atividades em grupo. O primeiro módulo é o de **CS2**: uma pessoa cria uma comunidade, convida os amigos, organiza uma partida 5v5 e acompanha o histórico.

**Estado:** backend com conta local e API de comunidades, convites, membros, lobby e partidas, sem login; nada para usar ainda. Testes rodam no CI (`backend/`, Django e PostgreSQL). Ver [`project/OVERVIEW.md`](project/OVERVIEW.md) e [`project/PLANEJAMENTO.md`](project/PLANEJAMENTO.md).

## Login só pelo arven
Este projeto **não vai guardar senha de login nem ter fluxo de login próprio**: será cliente OIDC, e o login de pessoas vai viver no [arven](https://github.com/Arven-Labs/arven) ([ADR 0012 do arven](https://github.com/Arven-Labs/arven/blob/main/project/adr/0012-login-de-pessoas-nos-produtos-vive-no-arven.md), proposto; **nada implementado**: o arven ainda não tem login). Quem hospedar por conta própria aponta o emissor para o próprio IdP. O MixRoom guardará só a chave externa do usuário (`account_id`, ou `iss` e `sub` em self-host; ADR 0001) e os dados que são dele (comunidades, partidas, perfil de jogador). Ver [ADR 0001](project/adr/0001-login-so-pelo-arven.md).

## Licença
AGPL-3.0 (ver `LICENSE`).

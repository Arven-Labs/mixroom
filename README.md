# MixRoom (nome provisório)

Plataforma simples para comunidades que querem organizar partidas, eventos e atividades em grupo. O primeiro módulo é o de **CS2**: uma pessoa cria uma comunidade, convida os amigos, organiza uma partida 5v5 e acompanha o histórico.

**Estado:** só planejamento. Nenhum código ainda. Ver [`project/OVERVIEW.md`](project/OVERVIEW.md) e [`project/PLANEJAMENTO.md`](project/PLANEJAMENTO.md).

## Login só pelo arven
Este projeto **não guarda senha e não tem fluxo de login próprio**. Toda autenticação e conta vive no [arven](https://github.com/Arven-Labs/arven) ([ADR 0012 do arven](https://github.com/Arven-Labs/arven/blob/main/project/adr/0012-todo-login-do-ecossistema-vive-no-arven.md), proposto). O MixRoom guarda só o `account_id` do usuário e os dados que são dele (comunidades, partidas, perfil de jogador). Ver [ADR 0001](project/adr/0001-login-so-pelo-arven.md).

## Licença
AGPL-3.0 (ver `LICENSE`).

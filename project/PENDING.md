# MixRoom: pendências

## Em aberto
| ID | Pendência | Observação |
|---|---|---|
| P-01 | Login do arven (P-10 do arven) | O MixRoom não recebe usuários reais antes dele. Depende do P-05 e do P-09 do arven. Até lá, identidade falsa em dev (ADR 0001). |
| P-02 | Medir Django ASGI com SSE (etapa 0 do ADR 0002) | Sem o número, "Django aguenta" é hipótese. |
| P-03 | Estudar o 5Stack e outras soluções antes de construir | `PLANEJAMENTO.md` §8: o que já resolve, o que se reaproveita legalmente (licenças), o que falta. Fase 0. |
| P-04 | Confirmar rede: IPv4 público ou CGNAT, acesso ao roteador, UDP de fora, UDP na LAN house | Fase 0. É o maior risco do primeiro teste. |
| P-05 | Hardware do Proxmox e uso real de CPU, RAM e disco | Fase 0; o modelo exato da CPU está por confirmar. |
| P-06 | Nome definitivo, identidade visual | Decisão do dono; não trava o desenvolvimento. |
| P-07 | Frontend: Next.js ou Vite | ADR 0002 deixa aberto. |
| P-08 | Comunidades só privadas ou também públicas desde o início; SteamID como dado do perfil (sim ou não) | `PLANEJAMENTO.md` §12. O login em si é do arven (ADR 0001). Um SteamID ligado ao perfil é dado do produto, não login (ADR 0012 do arven, item 2); se for usado para algo de confiança (estatística, vaga em partida) exige prova de posse (Steam OpenID, não lido). |

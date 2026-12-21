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
| P-09 | **Rede do servidor de jogo separada da rede de casa** (antes da fase 3) | Lacuna do plano, achada pelo `security-auditor` em 2026-12-21: o CS2 recebe UDP da internet e roda plugins de terceiros (MatchZy, Metamod, CounterStrikeSharp); quem executar código na VM não pode ver a LAN nem o Proxmox. Pontos: rede ou VLAN separada para a VM; porta 8006 e SSH do Proxmox nunca encaminhadas; só a porta UDP do jogo encaminhada; **conferir na fase 3** se o RCON do CS2 escuta em TCP na mesma porta do jogo (de memória, não conferido): encaminhar "TCP e UDP" exporia o RCON (`PLANEJAMENTO.md` §5.3). O Cloudflare Tunnel não esconde o IP de casa quando o endereço do jogo vai para cada jogador. O desenho da rede é decisão do dono. |
| P-10 | **Regra: nada de infraestrutura nem credencial neste repo** | O repo é público: IP, hostname de DDNS, portas, provedor, nome da LAN house e qualquer arquivo com credencial (`server.cfg` com `rcon_password`, `.env` com token do Tunnel) ficam fora. O `guard` barra `.env` e chaves, não `server.cfg`; padrões extras vão em `.github/guard-patterns.txt` quando houver `game-server/`. |
| P-11 | Idade mínima e LGPD art. 14 antes de usuário real | "Family-friendly" com grupos de escola (`PLANEJAMENTO.md` §2) abre espaço para menores num jogo de classificação adulta (classificação de memória, não conferida). A parte legal já está adiada em §4. Quando houver site: linha "sem afiliação com a Valve". |
| P-08 | Comunidades só privadas ou também públicas desde o início; SteamID como dado do perfil (sim ou não) | `PLANEJAMENTO.md` §12. O login em si é do arven (ADR 0001). Um SteamID ligado ao perfil é dado do produto, não login (ADR 0012 do arven, item 2); se for usado para algo de confiança (estatística, vaga em partida) exige prova de posse (Steam OpenID, não lido). |

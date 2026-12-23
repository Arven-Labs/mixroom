# MIXROOM — Planejamento do produto e MVP

Documento de planejamento do dono, de 21/12/2026. O texto é o do dono; as edições posteriores estão marcadas em itálico entre parênteses (§3.1, §9 fase 1, §11 e §12) ou no aviso abaixo; **o repo não guarda o original sem edições**. **Status:** conceito definido; implementação ainda não iniciada.

> **Atualizações posteriores (2026-12-21 a 23), que prevalecem sobre este texto:**
> - **Cadastro e autenticação (§3.1, §12):** não são construídos aqui. O login vai viver no arven (decisão proposta, nada implementado); este projeto guardará só a chave do usuário (`account_id`, ou `iss` e `sub` em self-host) ([ADR 0001](adr/0001-login-so-pelo-arven.md)). As identidades de login são as do arven (ADR 0003 do arven; a Steam não está na lista); um SteamID ligado ao perfil é dado do produto, não login.
> - **Tecnologias candidatas (§5.2):** decidido em 2026-12-23: Django no núcleo, tempo real por SSE com pool de conexões e gerenciador do servidor de jogo separado; o frontend segue em aberto ([ADR 0002](adr/0002-stack-direcao-django-e-servidor-de-jogo-separado.md)).

## 1. Visão do projeto
MIXROOM é um nome provisório para uma plataforma simples de comunidades que querem organizar partidas, eventos e atividades em grupo.

A ideia nasceu de uma necessidade concreta: organizar partidas fechadas de CS2 entre amigos. Porém, o produto não deve ser limitado a Counter-Strike. O CS2 será o primeiro módulo integrado, enquanto o núcleo da plataforma poderá atender outras comunidades, jogos e atividades.

A experiência desejada é simples: uma pessoa cria uma comunidade, convida os amigos, organiza uma partida e acompanha o histórico. Os participantes não precisam entender de servidores, RCON, plugins ou infraestrutura.

### Princípios do produto
- Simplicidade: organizar uma partida deve ser fácil.
- Comunidades independentes: cada grupo tem membros, convites, identidade, regras e histórico próprios.
- Family-friendly: foco em diversão, convivência, privacidade e moderação.
- Flexibilidade: partidas casuais, amistosos, campeonatos e rankings opcionais.
- Expansibilidade: CS2 primeiro, sem acoplar todo o produto a um único jogo.
- Infraestrutura econômica: começar usando recursos existentes e só pagar por infraestrutura adicional quando houver necessidade real.

## 2. Público e casos de uso
A plataforma deve poder atender:
- Grupos de amigos que organizam 5v5 de CS2.
- Comunidades de Discord que fazem partidas e campeonatos internos.
- LAN houses que organizam torneios.
- Grupos de faculdade, escola ou trabalho.
- Comunidades de outros jogos competitivos ou casuais.
- Grupos que desejam organizar eventos sem integração direta com um jogo.

A plataforma não deve exigir que todo grupo seja competitivo. Rankings, ELO e temporadas devem ser recursos opcionais.

## 3. Estrutura funcional
### 3.1 Núcleo da plataforma
Funcionalidades comuns a qualquer comunidade:
- Cadastro e autenticação de usuários. *(Vai viver no arven, ADR 0001, proposto.)*
- Perfil de jogador.
- Criação e administração de comunidades.
- Convites por link ou código.
- Membros, cargos e permissões.
- Eventos e agendamentos.
- Partidas e histórico.
- Notificações.
- Rankings e temporadas opcionais.
- Integrações externas, inicialmente com Discord.

### 3.2 Módulo de CS2
O primeiro módulo deve oferecer:
- Criação de lobby privado.
- Dez vagas para partidas 5v5.
- Entrada por convite.
- Lista de participantes e status de prontidão.
- Formação de times: aleatória; balanceada por habilidade/ELO; escolha por capitães (draft); manual.
- Configuração da partida.
- Pool de mapas e veto.
- Comando/endereço para conectar ao servidor.
- Registro do resultado.
- Estatísticas e histórico por jogador, mapa e comunidade.
- Futuramente, demos, MVP e estatísticas mais avançadas.

Para gerenciamento competitivo do servidor, avaliar MatchZy, Metamod e CounterStrikeSharp em vez de implementar toda a lógica de partida do zero. Confirmar compatibilidade e requisitos das versões no momento da instalação.

### 3.3 Perfis e cosméticos
Os perfis podem ter: cartão de jogador personalizável; avatar, banner e identidade visual; conquistas e emblemas; loadouts informativos; exibição de itens do inventário Steam quando houver integração confiável.

Os cosméticos são elementos de perfil e apresentação. Não criar inventários falsos, conceder skins dentro do CS2 ou alterar inventários Steam por plugins. Não prometer propriedade de itens que o usuário não possui.

### 3.4 Outros jogos e atividades
A arquitetura deve permitir módulos específicos por jogo. Cada integração pode ter suas próprias regras, APIs, servidores e limitações.

Não tentar suportar vários jogos no MVP. Primeiro validar o núcleo e o módulo CS2. Outros jogos podem vir depois, conforme demanda e viabilidade técnica.

## 4. Experiência e segurança da comunidade
A plataforma deve nascer com boas práticas de convivência:
- Comunidades privadas por padrão.
- Convites e permissões controlados por administradores.
- Opções de comunidade pública ou privada no futuro.
- Ferramentas de moderação e denúncia.
- Controles de privacidade para perfis e estatísticas.
- Rankings opcionais.
- Sem apostas, loot boxes ou recompensas ligadas a dinheiro.
- Proteção contra spam, abuso de convites e criação excessiva de partidas.

Se o produto for aberto ao público, será necessário definir termos de uso, política de privacidade, retenção de dados, processo de moderação e requisitos legais aplicáveis.

## 5. Arquitetura inicial
### 5.1 Decisão atual
Começar com uma única VM no Proxmox, sem comprar máquinas, contratar VPS ou implementar cloud sob demanda neste momento.

Dentro da VM, manter os componentes separados e organizados, preferencialmente com Docker Compose. Uma única VM não significa um único processo ou código misturado.

Componentes previstos: aplicação web; API/backend; banco de dados; serviço de comunicação em tempo real para lobbies; servidor dedicado de CS2; integração de gerenciamento do servidor.

Uma estrutura possível:

```
mixroom/
├── apps/
│   ├── web/
│   └── api/
├── packages/
│   ├── shared/
│   ├── validation/
│   └── config/
├── game-server/
│   └── configs/
├── infrastructure/
│   ├── docker/
│   └── deployment/
├── docs/
└── README.md
```

### 5.2 Tecnologias candidatas
- Frontend: Next.js, React e TypeScript.
- Backend: NestJS com TypeScript, ou uma estrutura equivalente simples.
- Banco: PostgreSQL.
- ORM: Prisma.
- Comunicação em tempo real: Socket.IO.
- Empacotamento: Docker Compose.
- Servidor de jogo: CS2 Dedicated Server em Linux.
- Gerenciamento competitivo: avaliar MatchZy, Metamod e CounterStrikeSharp.

Essas tecnologias são uma proposta inicial, não uma obrigação. O Claude Code deve avaliar compatibilidade, simplicidade operacional e versões atuais antes de implementar.

### 5.3 Segurança e separação
- Nunca expor RCON ao navegador ou à internet pública.
- Credenciais e tokens ficam em variáveis de ambiente/secrets.
- A API valida permissões antes de executar ações no servidor.
- O navegador recebe apenas informações necessárias para entrar na partida.
- Resultados oficiais devem vir do servidor sempre que possível, não de um botão livre do usuário.
- Fazer backup do banco e das configurações importantes.

## 6. Hospedagem e conectividade
### 6.1 Situação inicial
- Proxmox já está instalado.
- Uma única VM será usada inicialmente.
- Hardware informado: CPU descrita como "i9 11f" (modelo exato ainda precisa ser confirmado), 16 GB de RAM e upload acima de 100 Mbps.
- O servidor pode permanecer ligado, mas não é necessário manter o servidor de jogo ativo quando ninguém estiver jogando.
- O IP público é dinâmico.
- O acesso atual ao roteador e a possibilidade de encaminhar portas precisam ser confirmados.

### 6.2 Acesso dos jogadores
Os amigos devem precisar apenas de navegador e CS2. Não exigir Tailscale, VPN, agente ou instalação administrativa nos computadores da LAN house.

Uma possibilidade é: site e API publicados por Cloudflare Tunnel; servidor CS2 acessível diretamente por UDP, com encaminhamento de portas no roteador; DDNS para acompanhar mudanças no IP público.

Cloudflare Tunnel para HTTP não substitui a conectividade UDP necessária ao tráfego do CS2. A conexão do jogo precisa ser testada de fora da rede doméstica.

Verificações necessárias:
1. Confirmar se o provedor entrega IPv4 público ou usa CGNAT.
2. Confirmar acesso ao roteador e encaminhamento da porta UDP do servidor.
3. Testar conexão a partir de uma rede externa.
4. Testar especificamente a rede da LAN house, que pode bloquear UDP de saída.
5. Medir ping, jitter e perda de pacotes durante uma partida.
6. Configurar DDNS se o IP mudar.

Se a conexão direta não funcionar, reavaliar com o provedor de internet ou considerar hospedagem externa apenas para o servidor de jogo. Isso não é necessário para começar o desenvolvimento.

### 6.3 Limites de hardware
Dez jogadores em uma partida não equivalem a dez servidores. Uma instância de CS2 é o primeiro alvo.

Os 16 GB de RAM são um limite relevante porque Proxmox e outros serviços já podem consumir memória. A alocação de CPU, RAM e disco deve ser decidida após verificar o uso real do host.

Não assumir que uma configuração específica será suficiente sem teste. Começar com uma instância, monitorar CPU/RAM/disco e ajustar. Evitar bots, gravação contínua de demos e serviços pesados no primeiro teste.

## 7. Hospedagem sob demanda — ideia futura, não implementar agora
No futuro, se houver várias comunidades e partidas simultâneas, a plataforma poderá criar servidores de jogo em provedores externos conforme a demanda.

Modelo pretendido:
1. Usuário agenda ou inicia uma partida.
2. O gerenciador verifica capacidade e limites.
3. Solicita uma instância de servidor ao provedor.
4. Configura o servidor e aguarda ficar pronto.
5. Entrega o endereço/comando de conexão aos jogadores.
6. Ao terminar, encerra e remove a instância para evitar cobrança desnecessária.

Possíveis provedores/serviços a avaliar no futuro: AWS EC2; Amazon GameLift Servers; Hetzner Cloud; Microsoft PlayFab Multiplayer Servers; outros provedores com suporte adequado a Linux, UDP e automação.

A arquitetura futura pode usar uma camada de abstração:

```
Game Server Manager
├── Local Proxmox Provider
├── AWS Provider
├── Hetzner Provider
└── Other Providers
```

O restante da plataforma não deve depender de um provedor específico.

Atenção: desligar uma VM nem sempre encerra a cobrança. Alguns provedores continuam cobrando armazenamento, IP ou recursos reservados. Para interromper o custo de computação pode ser necessário excluir a instância. Conferir sempre o modelo de cobrança.

Antes de oferecer isso publicamente, implementar: limites de partidas simultâneas; tempo máximo de execução; desligamento automático; proteção contra abuso e criação repetitiva; limite global de gastos; registro de consumo por comunidade; confirmação de ações que geram custo; controle de regiões e latência.

Não comprar máquinas para esse estágio. A infraestrutura deve crescer somente quando uso real justificar.

## 8. Concorrência e posicionamento
Existem produtos consolidados que cobrem partes importantes da ideia, incluindo FACEIT, PRACC, PopFlash e projetos self-hosted como 5Stack Community Edition.

A proposta não é competir diretamente com FACEIT em matchmaking global, anti-cheat ou esports profissional.

O posicionamento desejado é: *Uma plataforma acessível para comunidades criarem seus próprios espaços e organizarem partidas e eventos com o mínimo de configuração.*

O diferencial deve ser a facilidade, independência das comunidades, flexibilidade e possibilidade de usar a plataforma sem ser uma equipe profissional.

Antes de desenvolver funcionalidades grandes, estudar o 5Stack e outros projetos existentes para entender o que já está resolvido, o que pode ser reutilizado legalmente e quais necessidades continuam sem boa solução. Verificar licenças antes de copiar ou incorporar código.

## 9. Plano de desenvolvimento por fases
**Fase 0 — Preparação:** confirmar hardware e recursos disponíveis no Proxmox; verificar rede, IP público/CGNAT e acesso ao roteador; definir nome e identidade visual provisórios; estudar soluções existentes, especialmente 5Stack; definir o escopo exato do primeiro teste.

**Fase 1 — MVP social:** cadastro/login simples *(via arven)*; criar comunidade; convidar amigos; criar lobby privado; entrar e sair do lobby; lista de participantes; status de pronto; interface utilizável em desktop e celular.

**Fase 2 — Partida 5v5:** dez vagas; formação manual e aleatória de times; configurações básicas; escolha/veto de mapa simplificado; registro de resultado; histórico básico.

**Fase 3 — Servidor CS2:** instalar e configurar CS2 Dedicated Server; configurar MatchZy e dependências compatíveis; controlar o servidor pela API de forma segura; iniciar e encerrar servidor; disponibilizar endereço/comando de conexão; testar conexão externa e UDP; jogar uma partida completa com amigos.

**Fase 4 — Qualidade de vida:** balanceamento por habilidade; draft por capitães; ELO e rankings opcionais; estatísticas por mapa e jogador; perfis e cartões de jogador; integração com Discord; ferramentas de moderação.

**Fase 5 — Expansão:** comunidades públicas; temporadas e torneios; mais jogos; integrações adicionais; provedores externos de servidores sob demanda; painel de consumo e limites, se houver infraestrutura paga.

## 10. Definição de pronto para o primeiro teste
O MVP será considerado funcional quando:
- Um administrador conseguir criar uma comunidade.
- Os amigos conseguirem entrar por convite usando navegador.
- Dez participantes conseguirem entrar em um lobby.
- O grupo conseguir organizar os times.
- O sistema conseguir iniciar/configurar uma partida CS2.
- Jogadores em redes diferentes conseguirem conectar ao servidor.
- Uma partida puder ser concluída.
- O resultado puder ser registrado no histórico.

Não é necessário ter ELO, cosméticos completos, torneios, múltiplos jogos, automação cloud ou design final para alcançar esse objetivo.

## 11. Estimativa de prazo
Estimativa de planejamento, não garantia:

| Entrega | Trabalho focado estimado |
|---|---|
| Lobby web básico e comunidades | 1–2 dias |
| Times, prontidão e configuração | 1–2 dias |
| Servidor CS2, integração e testes de rede | 1–3 dias |
| Primeira versão jogável | 3–7 dias |

Em ritmo tranquilo, reservar aproximadamente uma a duas semanas. O maior fator de incerteza é a instalação/configuração do servidor CS2 e a conectividade UDP entre redes diferentes. A estimativa pressupõe escopo controlado, uso do Claude Code e ausência de bloqueios inesperados no provedor de internet ou na rede da LAN house.

A plataforma completa é um projeto contínuo e não está incluída nessa estimativa.

*(Nota de 2026-12-21: a estimativa assume que o login já existe. O login depende do arven, ainda sem backend; ver P-01 em `PENDING.md`.)*

## 12. Decisões em aberto
Não travar o desenvolvimento por causa de decisões cosméticas. Definir conforme o MVP evoluir:
- Nome definitivo e identidade visual.
- Comunidades privadas apenas ou opção pública desde o começo.
- *(Editado em 2026-12-21:)* Login por e-mail ou outro provedor: identidades de login do arven (ADR 0003 do arven). Steam, se entrar, é dado do perfil e não login.
- Fonte de estatísticas: servidor, Steam ou combinação.
- Servidor único inicialmente; pool de servidores apenas no futuro.
- Política de retenção de demos e logs.
- Quais jogos serão avaliados depois do CS2.

## 13. Resumo das decisões atuais
- Começar pelo CS2, mas criar um núcleo genérico de comunidades.
- Produto simples, familiar, acessível e family-friendly.
- Uma VM no Proxmox no início.
- Sem compra de hardware, VPS ou cloud pay-as-you-go neste momento.
- Jogadores usam navegador e CS2; sem VPN ou agente nos PCs da LAN house.
- Usar componentes conhecidos e arquitetura organizada, sem microsserviços/Kubernetes no MVP.
- Usar Claude Code para implementar, mas planejar e validar cada fase.
- Prioridade máxima: conseguir organizar e jogar uma partida completa com os amigos.
- Deixar a possibilidade de provedores de servidores sob demanda prevista na arquitetura, mas não implementar agora.

Próximo marco: validar uma partida completa de CS2 com dez jogadores em redes diferentes. Todo o restante vem depois.

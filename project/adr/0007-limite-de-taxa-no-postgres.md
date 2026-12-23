# 0007: Limite de taxa no Postgres, com janela deslizante

**Data:** 2026-12-23. **Status:** decisão do dono (plano do P-15, confirmado em 2026-12-23, com a migração do §4 e este ADR).

## Contexto
O throttle padrão do DRF (P-15) guarda o histórico de cada escopo no cache do processo (`LocMemCache` por omissão do Django) e faz `get` e `set` sem trava. Com duas réplicas o teto dobra, e uma rajada simultânea passa. O alvo medido no ADR 0002 são duas réplicas do Django contra um Postgres.

## Decisão
1. App `apps/throttling`, com o modelo `ThrottleHistory` (`key` texto como chave primária e `hits` JSON com os instantes aceitos na janela) e um `ScopedRateThrottle` que herda do DRF; `config/api.py` e as views de escrita (`communities`, `lobbies`, `matches`) importam esse throttle no lugar do do DRF.
2. A janela continua deslizante, como no DRF: N tentativas em qualquer janela de `duration` segundos. Em `transaction.atomic()`, `select_for_update().get_or_create(key)` tranca a linha do par escopo+conta; o relógio é lido depois da trava; o filtro descarta `<= now - duration`; se sobram N ou mais, recusa sem gravar; senão acrescenta `now` e salva. `wait()` devolve os segundos até a próxima vaga abrir (na recusa normal, o instante mais antigo sair da janela; com `len(hits) > limit`, o hit que abre a vaga), e o DRF transforma esse valor no `Retry-After` do 429. Ele só é válido depois de `allow_request` devolver `False`.
3. Chave e taxas continuam as do DRF (`DEFAULT_THROTTLE_RATES`), sem mudar valores nem o erro (`429 {"code": "throttled"}`). A **chave persistida** é montada em `get_cache_key` própria, com o formato `throttle_<escopo>_<conta>` (ou IP sem sessão), e não pelo `cache_format` interno do DRF: ela é schema. Mudar esse formato faz os contadores existentes ficarem inalcançáveis e cada limite zerar em silêncio até a próxima ocorrência do par; mudar exige migração ou limpeza.
4. O `atomic` do throttle fecha antes da view: a trava não se sobrepõe à da comunidade. Se o P-14 ligar `ATOMIC_REQUESTS`, a linha fica travada até o fim do request (pela leitura do fluxo, o mesmo par escopo+conta serializa; sem ciclo; não medido).
5. Uma linha por (escopo, conta), sem FK para a conta e sem limpeza: o crescimento é limitado a contas **já criadas** × escopos, inclusive contas excluídas (linha órfã). Os instantes vencidos saem da contagem em toda checagem e do JSON só no próximo pedido aceito daquela chave; a lista nunca passa de `limit`.
6. O `cache.clear()` autouse do `tests/conftest.py` sai; o isolamento vira o rollback do pytest-django e o flush dos testes `transaction=True`.
7. Premissas de banco: isolamento `READ COMMITTED` (padrão do Postgres). O `select_for_update().get_or_create()` mantém a trava também no `get()` de retry após `IntegrityError`, e esse retry depende de o `SELECT` enxergar a linha commitada pelo vencedor; sob `REPEATABLE READ`/`SERIALIZABLE` o primeiro pedido concorrente de uma chave nova pode dar `IntegrityError`/500 — revisar no P-14 se o `isolation_level` mudar. `ATOMIC_REQUESTS` fica desligado (ver item 4).
8. O adaptador herda do `ScopedRateThrottle` do DRF (`scope_attr`, `get_rate`, `parse_rate`, `get_ident` e `timer`) e fixa a própria chave; o restante do fluxo de `allow_request` é reescrito na subclasse. É o contrato observado na versão pinada (`djangorestframework==3.18.3`), com o teste de janela e `Retry-After` como âncora.
9. `config/api.py` importa `apps.throttling.throttle`: `apps.throttling` é infraestrutura compartilhada, não módulo de jogo; a regra do ADR 0004 (núcleo não importa módulo de jogo) segue valendo. O `PostThrottledView` continua em `config/api.py`.

## Alternativas descartadas
- **Janela fixa no Postgres (upsert atômico em um statement):** mais simples, mas aceita até 2N na virada da janela (N no fim de uma e N no início da seguinte), piorando a rajada que o P-15 quer fechar.
- **Redis/Memcached com operação atômica:** novo serviço, dependência, credencial e operação; contra o ADR 0002 e o P-10.
- **`DatabaseCache` do Django como cache compartilhado:** o `get`+`set` do DRF continuaria sem trava, e `clear`/`cull` do cache apagariam limites.
- **Herdeiro de `BaseThrottle` com chave e parsing próprios:** duplicaria o parsing de taxa e o fallback de ident do DRF; a herança com chave própria resolve o risco do formato.

## Consequências e o que não se recupera
- Reverter é barato: apagar o app, a migração (que só cria `throttling_throttlehistory`) e voltar os quatro imports; perde-se só o histórico transitório das janelas abertas. Trocar o formato da chave depois de haver linhas exige migração/limpeza.
- Custo por tentativa limitada: 2–3 statements e uma linha travada (só o mesmo escopo+conta serializa).
- Banco fora do ar: a rota limitada responde 500; o limite não é burlado.
- `Retry-After` na recusa normal é o mesmo valor que o DRF dava; com `len(hits) > limit` (teto reduzido entre requisições), o nosso devolve o tempo até abrir a vaga em vez de omitir o cabeçalho.
- Não medido: latência do lock sob carga; comportamento com `ATOMIC_REQUESTS`; outro `isolation_level`; linhas de contas inativas/excluídas não são apagadas.

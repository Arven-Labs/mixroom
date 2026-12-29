# Dependências

Versões e licenças lidas no PyPI em 2026-12-21, sem vulnerabilidade listada no registro nessa data; `psycopg-pool` 3.3.4 relido em 2026-12-23 (OSV sem aviso, repo `psycopg/psycopg` ativo, atualizado em 2026-12-23, LGPL-3.0-only). O lock com hashes (`backend/requirements*.txt`) sai dos arquivos `.in`, em Python 3.13, dentro de `backend/`:

```sh
pip-compile --generate-hashes --strip-extras --no-header -o requirements.txt requirements.in
pip-compile --generate-hashes --strip-extras --allow-unsafe --no-header -o requirements-dev.txt requirements-dev.in
```

O `django-stubs` 6.1.4 declara mypy abaixo de 2.6 (lido pelo `security-auditor` em 2026-12-28), então o mypy 2.5.0 está na faixa; o suporte ao Django 5.2 segue parcial. O lock gerado pelo Dependabot traz os extras (`psycopg[binary]`), que o comando acima tiraria; os pacotes instalados são os mesmos.

| Pacote | Versão | Uso | Licença | Por quê | Alternativa descartada |
|---|---|---|---|---|---|
| Django | 5.2.20 | runtime | BSD-3-Clause | ADR 0002; linha LTS, a mesma do bahazar | 6.1; NestJS |
| djangorestframework | 3.18.3 | runtime | BSD-3-Clause | API JSON | views à mão |
| psycopg[binary] | 3.3.11 | runtime | LGPL-3.0 (compatível com AGPL-3.0) | driver do PostgreSQL | psycopg2 |
| psycopg-pool | 3.3.4 | runtime | LGPL-3.0-only (compatível com AGPL-3.0) | pool de conexões do tempo real (ADR 0002, P-37); só puxa `typing-extensions` | PgBouncer (infra nova) ou pool próprio |
| pytest, pytest-django | 9.2.0, 4.14.0 | dev | MIT, BSD | testes | `unittest` |
| ruff | 0.17.8 | dev | MIT | lint e formatação | flake8 e black |
| mypy, django-stubs, djangorestframework-stubs | 2.5.0, 6.1.4, 3.18.2 | dev | MIT | tipos | sem checagem |
| pip-audit | 2.10.1 | dev | Apache-2.0 | auditoria no CI | só o Dependabot |

`pip-tools` 7.7.0 (BSD-3-Clause) é usado só para gerar o lock e não é dependência do projeto.

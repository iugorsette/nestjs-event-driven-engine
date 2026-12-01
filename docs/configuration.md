# Configuração

As variáveis abaixo controlam a API e o worker. Use o [arquivo de exemplo](../.env.example) como ponto de partida para a execução local.

| Variável | Descrição | Padrão |
| --- | --- | --- |
| `NODE_ENV` | `development`, `test` ou `production` | `development` |
| `PORT` | Porta HTTP (inteiro de 1 a 65535) | `3000` |
| `CORS_ORIGINS` | Origens HTTP(S) exatas, separadas por vírgula e sem caminho | vazio |
| `TRUSTED_PROXY_CIDRS` | IPs/CIDRs dos proxies reversos confiáveis | vazio (não confia em proxy) |
| `REDIS_URL` | URL `redis://` local ou `rediss://` com TLS em produção | `redis://localhost:6379/0` |
| `POSTGRES_HOST_PORT` | Porta do Postgres do Compose no host | `15432` |
| `DATABASE_URL` | URL Postgres. Em produção, configure a credencial e `sslmode=verify-full` | `postgresql://hteda:hteda@127.0.0.1:15432/hteda` |
| `INGEST_RATE_LIMIT_PER_MINUTE` | Cota por IP para `POST /events` | `30` |
| `WORKER_CONCURRENCY` | Limite de jobs simultâneos por processo worker (1 a 100) | `5` |
| `INGEST_API_KEY` | Segredo do produtor, obrigatório para a API em produção e com 32 a 256 caracteres imprimíveis | não definido |
| `INGEST_API_KEY_PREVIOUS` | Chave anterior aceita durante uma rotação gradual | não definido |
| `METRICS_BEARER_TOKEN` | Protege `GET /metrics`; sem token a rota fica desabilitada | não definido |
| `WORKER_METRICS_PORT` | Habilita o listener Prometheus do worker e requer `METRICS_BEARER_TOKEN` | desabilitado |
| `WORKER_METRICS_HOST` | IP de bind do listener Prometheus do worker | `127.0.0.1` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | URL completa do coletor OTLP/HTTP para traces da API e do worker | desabilitado |

Se `CORS_ORIGINS` estiver vazio, CORS fica desativado. Sem `TRUSTED_PROXY_CIDRS`, o rate limiter usa o endereço do socket e ignora cabeçalhos encaminhados. Configure apenas os CIDRs reais dos proxies que sanitizam `X-Forwarded-For`; não use `0.0.0.0/0` ou `::/0`. Valores inválidos interrompem a inicialização.

O Postgres do Compose usa a porta `15432` no host e `5432` dentro do contêiner. Se uma `DATABASE_URL` local já apontava para a porta antiga do Compose, atualize-a para `15432` ou deixe-a sem definir para usar `POSTGRES_HOST_PORT`.

## Redis local

O Redis do Compose usa AOF (`appendfsync everysec`) e a política `noeviction`. Em uma falha abrupta, essa configuração pode perder cerca de um segundo de gravações. Para os critérios de persistência e recuperação em produção, consulte o [roadmap](roadmap.md#pendências-para-produção).

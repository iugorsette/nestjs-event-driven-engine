# High-Throughput Event-Driven Engine

Motor de processamento assíncrono de eventos em NestJS e TypeScript, com execução local, benchmark e ensaio de recuperação reproduzíveis.

## Estado atual

A API recebe eventos autenticados em `POST /events` e os publica no BullMQ/Redis, com limitação de tráfego, deduplicação e retenção. Um worker separado processa `order.created` e grava a projeção e o registro de idempotência na mesma transação em Postgres. A projeção fica disponível em `GET /orders/:orderId`. A operação inclui redrive de jobs falhos, probes de saúde, logs correlacionados, métricas e alertas Prometheus e tracing opcional com OpenTelemetry.

## Requisitos

- Node.js 20.19+, 22.12+ ou 24+
- npm 10 ou superior

## Executar localmente

```bash
test -f .env || cp .env.example .env
npm ci
docker compose up -d --wait
npm run build
npm run db:migrate
```

Configure `INGEST_API_KEY` no arquivo `.env` com uma chave gerada, por exemplo `openssl rand -hex 32`, e inicie a API:

```bash
npm run start:dev
```

Verifique `http://localhost:3000/health/live` para liveness e `/health/ready` para confirmar acesso ao Redis; ambas respondem `{"status":"ok"}` quando saudáveis. Configure a mesma chave no shell para enviar uma amostra: `export INGEST_API_KEY='<valor configurado no .env>'`.

Em outro terminal, inicie o consumidor com `npm run start:worker:dev`. Envie eventos com `POST /events` e `Authorization: Bearer <INGEST_API_KEY>`; a API responde `202` depois de confirmar a publicação no Redis.

Envie um pedido e consulte a projeção assim que o worker processar o evento. Enquanto estiver na fila, a consulta pode responder `404`.

```bash
ORDER_ID="ord-$(node -p "crypto.randomUUID()")"
EVENT_ID="$(node -p "crypto.randomUUID()")"
curl -i http://localhost:3000/events \
  -H "Authorization: Bearer $INGEST_API_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"eventId\":\"$EVENT_ID\",\"eventType\":\"order.created\",\"schemaVersion\":1,\"occurredAt\":\"$(date -u +%FT%TZ)\",\"payload\":{\"orderId\":\"$ORDER_ID\",\"totalCents\":4200}}"
curl -i -H "Authorization: Bearer $INGEST_API_KEY" "http://localhost:3000/orders/$ORDER_ID"
```

Use `npm test` para a suíte padrão, `npm run test:redis` para a integração com Redis e `npm run test:e2e` para o fluxo API → Redis → worker → Postgres, incluindo reentrega após commit e redrive.

Após o build, `npm run drill:recovery` executa uma queda abrupta do worker, a recuperação dos jobs e a restauração do Postgres em um ambiente Docker descartável. O ensaio usa portas efêmeras e é independente do Compose local.

O Redis local é iniciado com AOF (`appendfsync everysec`) e política `noeviction`. Essa configuração é para desenvolvimento e pode perder até cerca de um segundo de gravações em uma falha abrupta; ajuste persistência, memória e replicação para o RPO/RTO do ambiente de produção.

## Configuração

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

## Documentação

- [Visão geral e mapa da documentação](docs/README.md)
- [Arquitetura e decisões técnicas](docs/architecture.md)
- [Modelo de segurança e estado das proteções](docs/security.md)
- [Como executar e interpretar os testes](docs/testing.md)
- [Roadmap de implementação](docs/roadmap.md)
- [Catálogo de features atuais e planejadas](docs/features/README.md)
- [Observabilidade operacional e métricas](docs/features/observability.md)
- [Benchmark reproduzível e resultados locais](docs/benchmark.md)
- [Ensaio de recuperação e resultados](docs/recovery.md)


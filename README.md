# High-Throughput Event-Driven Engine

API de ingestão assíncrona de eventos de pedidos, construída com NestJS e TypeScript. A API confirma a publicação no BullMQ/Redis e um worker processa o evento em segundo plano. O pedido fica disponível para consulta no PostgreSQL após o processamento.

**Benchmark local.** Um processo de API e um worker com concorrência 5 concluíram **12.000 de 12.000 eventos** em cerca de 60 segundos. O **p95 foi de 9,04 ms** entre o envio HTTP e a conclusão observada no BullMQ. [Resultados e metodologia](docs/benchmark.md#ensaio-com-taxa-fixa)

## Fluxo de um pedido

```mermaid
flowchart LR
    Client["Produtor HTTP"] -->|POST /events| API["API NestJS"]
    API --> Queue["BullMQ / Redis"]
    Queue --> Worker["Worker NestJS"]
    Worker --> DB["PostgreSQL"]
    Reader["Cliente HTTP"] -->|"GET /orders/{orderId}"| API
    API -->|Consulta| DB
```

- **Aceitação assíncrona.** `POST /events` retorna `202 Accepted` após a confirmação da fila. A gravação do pedido acontece no worker.
- **Processamento idempotente.** O worker grava o pedido e o recibo do evento na mesma transação. Se o mesmo evento for reentregue após o commit, o recibo permite reconhecer o processamento anterior sem duplicar o efeito.
- **Transactional Outbox.** A mesma transação registra `order.projected`. O publicador envia o evento à fila `order-events` após o commit e repete o envio em caso de falha. [Persistência](docs/features/persistence.md#transactional-outbox)

A API usa autenticação Bearer e rate limiting distribuído. A operação inclui reenvio de jobs falhos, logs correlacionados, métricas e alertas Prometheus e tracing opcional com OpenTelemetry. [Arquitetura e decisões técnicas](docs/architecture.md) · [Observabilidade](docs/features/observability.md)

## Executar localmente

**Pré-requisitos** — Node.js 20.19+, 22.12+ ou 24+, npm 10 ou superior, Docker com Compose, Git, `curl` e OpenSSL.

```bash
git clone https://github.com/iugorsette/nestjs-event-driven-engine.git
cd nestjs-event-driven-engine
test -f .env || cp .env.example .env
npm ci
docker compose up -d --wait
npm run build
npm run db:migrate
```

Gere uma chave com `openssl rand -hex 32`, preencha `INGEST_API_KEY` no `.env` e inicie a API.

```bash
npm run start:dev
```

Em outro terminal, na raiz do projeto, inicie o worker.

```bash
npm run start:worker:dev
```

As rotas `/health/live` e `/health/ready` respondem com `{"status":"ok"}` quando saudáveis. A primeira verifica o processo da API e a segunda verifica o Redis. Para alterar portas ou configurar métricas, consulte o [guia de configuração](docs/configuration.md).

Para rodar a API e o worker também em contêineres, use o perfil local `app` depois de configurar `INGEST_API_KEY` no `.env`. O Compose aguarda a migração do Postgres antes de iniciar os dois processos.

```bash
docker compose --profile app up -d --build --wait
```

### Enviar e consultar um pedido

Em um terceiro terminal, configure a chave do `.env` e envie um evento `order.created`.

```bash
export INGEST_API_KEY='<valor configurado no .env>'
ORDER_ID="ord-$(node -p 'crypto.randomUUID()')"
EVENT_ID="$(node -p 'crypto.randomUUID()')"
OCCURRED_AT="$(date -u +%FT%TZ)"

curl -i http://localhost:3000/events \
  -H "Authorization: Bearer $INGEST_API_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"eventId\":\"$EVENT_ID\",\"eventType\":\"order.created\",\"schemaVersion\":1,\"occurredAt\":\"$OCCURRED_AT\",\"payload\":{\"orderId\":\"$ORDER_ID\",\"totalCents\":4200}}"
```

A resposta é `202 Accepted` com o `eventId` enviado e `"status":"accepted"`. Consulte o pedido no mesmo terminal.

```bash
curl -i -H "Authorization: Bearer $INGEST_API_KEY" \
  "http://localhost:3000/orders/$ORDER_ID"
```

Após o processamento, a resposta é `200 OK` com `orderId`, `eventId`, `totalCents` e `occurredAt`. Se receber `404` enquanto o evento aguarda processamento, tente a consulta novamente.

## Acompanhar a aplicação

O Prometheus mostra quantos pedidos estão na fila de entrada e quantos já foram gravados pelo worker. O guia local inclui as consultas e uma captura do teste em que **25 pedidos se acumularam e a fila voltou a zero**. [Como acompanhar no Prometheus](docs/features/observability.md#como-acompanhar-a-aplicação)

As demonstrações de terminal mostram o que acontece na Outbox, como a idempotência protege um pedido, como reenviar um job falho e o que é preservado após restaurar o Postgres. [Demonstrações locais](docs/demonstracoes.md)

## Testes e recuperação

- `npm test` executa a suíte padrão. `npm run test:redis` testa a integração com Redis.
- Com a infraestrutura local e a migração prontas, `npm run test:e2e` valida o fluxo completo, incluindo reentrega após o commit e reenvio de jobs falhos. [Guia de testes](docs/testing.md)
- Após o build, `npm run drill:recovery` exercita a queda abrupta do worker, a recuperação dos jobs e a restauração do PostgreSQL em contêineres descartáveis. [Procedimento do ensaio](docs/recovery.md)

## Documentação

- [Visão geral e mapa da documentação](docs/README.md)
- [Arquitetura e decisões técnicas](docs/architecture.md)
- [Modelo de segurança e estado das proteções](docs/security.md)
- [Como executar e interpretar os testes](docs/testing.md)
- [Roadmap de implementação](docs/roadmap.md)
- [Catálogo de features atuais e planejadas](docs/features/README.md)
- [Observabilidade operacional e métricas](docs/features/observability.md)
- [Benchmark reproduzível e resultados locais](docs/benchmark.md)
- [Ensaio de recuperação](docs/recovery.md)


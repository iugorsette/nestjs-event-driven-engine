# Catálogo de features

## Implementado

- [Bootstrap e configuração segura](#bootstrap-e-configuração-segura)
- [Health endpoint](#health-endpoint)
- [Logging HTTP correlacionado](#logging-http-correlacionado)
- [Contrato de ingestão de eventos](event-ingestion.md) (`POST /events`, deduplicação em Redis e integração HTTP)
- [Rate limiting distribuído](rate-limiting.md) (cota configurável, proxy confiável por CIDR e rotação gradual)
- [Fila e workers](queue-and-workers.md) (retenção, retry, recuperação de falhas e operação)
- [Persistência](persistence.md) (projeção de pedidos e idempotência durável)
- [Observabilidade operacional](observability.md) (métricas, alertas Prometheus e tracing OpenTelemetry)
- [Ensaio de recuperação](../recovery.md) (queda de worker, restauração e replay)

## Bootstrap e configuração segura

**Estado: implementado.** Helmet e HPP são aplicados no bootstrap; a `ValidationPipe` global transforma DTOs e rejeita propriedades não permitidas. As origens CORS vêm de `CORS_ORIGINS`. `NODE_ENV`, `PORT`, as origens e a URL Redis são validados antes de o servidor abrir a porta.

Detalhes e limites: [segurança](../security.md) e [arquitetura](../architecture.md).

## Health endpoint

**Estado: implementado.** `GET /health` e `GET /health/live` indicam que o processo HTTP está respondendo. `GET /health/ready` verifica o Redis da fila e do rate limiter e responde `503` se a checagem falhar. A rota de consulta a pedidos responde `503` quando o Postgres está indisponível.

## Logging HTTP correlacionado

**Estado: implementado.** Cada requisição ganha um UUID gerado pelo servidor, devolvido no header `x-request-id`. Os logs de início e conclusão são JSON e contêm método, status e duração. URL, query string, headers e corpo não são registrados por esse middleware.

O worker reutiliza o `requestId` original nos retries. Com tracing habilitado, os logs da ingestão e do processamento incluem o mesmo `traceId`. [Observabilidade](observability.md)

# Catálogo de features

## Implementado

- [Bootstrap e configuração segura](#bootstrap-e-configuração-segura)
- [Health endpoint](#health-endpoint)
- [Logging HTTP correlacionado](#logging-http-correlacionado)

## Em implementação

- [Contrato de ingestão de eventos](event-ingestion.md) (`POST /events`, cobertura HTTP e integração básica com Redis implementados; retenção durável pendente)
- [Fila e workers](queue-and-workers.md) (adapter e consumidor implementados; DLQ/idempotência de negócio pendentes)
- [Rate limiting distribuído](rate-limiting.md) (limites, proxy configurável por CIDR e rotação global gradual implementados; parâmetros de produção dependem da topologia)

## Em implementação

- [Observabilidade operacional](observability.md) (métricas iniciais da API implementadas; instrumentação de workers e tracing pendentes)

## Planejado

- [Persistência](persistence.md)

## Bootstrap e configuração segura

**Estado: implementado.** Helmet e HPP são aplicados no bootstrap; a `ValidationPipe` global transforma DTOs e rejeita propriedades não permitidas. As origens CORS vêm de `CORS_ORIGINS`. `NODE_ENV`, `PORT`, as origens e a URL Redis são validados antes de o servidor abrir a porta.

Detalhes e limites: [segurança](../security.md) e [arquitetura](../architecture.md).

## Health endpoint

**Estado: implementado.** `GET /health` e `GET /health/live` indicam que o processo HTTP está respondendo. `GET /health/ready` verifica acesso ao Redis da fila e do rate limiter e responde `503` se uma dessas dependências não estiver disponível. Readiness não afirma que há workers ativos ou persistência de domínio.

## Logging HTTP correlacionado

**Estado: implementado.** Cada requisição ganha um UUID gerado pelo servidor, devolvido no header `x-request-id`. Os logs de início e conclusão são JSON e contêm método, status e duração. URL, query string, headers e corpo não são registrados por esse middleware.

O logger complementa as métricas iniciais descritas em [observabilidade operacional](observability.md); tracing distribuído permanece planejado.

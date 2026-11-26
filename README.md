# High-Throughput Event-Driven Engine

Um motor de processamento de eventos em construção com NestJS e TypeScript. O projeto documenta as decisões e limites de cada etapa para demonstrar engenharia voltada a resiliência, segurança, observabilidade e processamento assíncrono.

## Estado atual

A base atual inclui o bootstrap NestJS, probes `/health/live` e `/health/ready` (com `/health` mantido como alias de liveness), `POST /events`, autenticação de produtor, rate limiting compartilhado via Redis, validação defensiva de HTTP, logs JSON com correlação por requisição, adapter de admissão BullMQ/Redis e um worker consumidor em processo separado. A persistência de domínio ainda será implementada; o handler atual é demonstrativo e não grava efeitos de negócio.

## Requisitos

- Node.js 20.19+, 22.12+ ou 24+
- npm 10 ou superior

## Executar localmente

```bash
cp .env.example .env
npm install
docker compose up -d redis
```

Configure `INGEST_API_KEY` no arquivo `.env` com uma chave gerada, por exemplo `openssl rand -hex 32`, e inicie a API:

```bash
npm run start:dev
```

Verifique `http://localhost:3000/health/live` para liveness e `/health/ready` para confirmar acesso ao Redis; ambas respondem `{"status":"ok"}` quando saudáveis. Configure a mesma chave no shell para enviar uma amostra: `export INGEST_API_KEY='<valor configurado no .env>'`.

Em outro terminal, inicie o consumidor com `npm run start:worker:dev`. Envie eventos com `POST /events` e `Authorization: Bearer <INGEST_API_KEY>`; a API responde `202` depois de confirmar a publicação no Redis.

Para executar a suíte automatizada, use `npm test`. Ela compila o TypeScript dos testes em uma pasta temporária ignorada pelo Git e usa o test runner nativo do Node.

Para validar a integração com Redis real, use `npm run test:redis` depois de subir o serviço local.

O Redis local é iniciado com AOF (`appendfsync everysec`) e política `noeviction`. Essa configuração é para desenvolvimento e pode perder até cerca de um segundo de gravações em uma falha abrupta; ajuste persistência, memória e replicação para o RPO/RTO do ambiente de produção.

## Configuração

| Variável | Descrição | Padrão |
| --- | --- | --- |
| `NODE_ENV` | `development`, `test` ou `production` | `development` |
| `PORT` | Porta HTTP (inteiro de 1 a 65535) | `3000` |
| `CORS_ORIGINS` | Origens HTTP(S) exatas, separadas por vírgula e sem caminho | vazio |
| `TRUSTED_PROXY_CIDRS` | IPs/CIDRs dos proxies reversos confiáveis | vazio (não confia em proxy) |
| `REDIS_URL` | URL `redis://` local ou `rediss://` com TLS em produção | `redis://localhost:6379/0` |
| `WORKER_CONCURRENCY` | Limite de jobs simultâneos por processo worker (1 a 100) | `5` |
| `INGEST_API_KEY` | Segredo do produtor, obrigatório para a API em produção e com 32 a 256 caracteres imprimíveis | não definido |
| `INGEST_API_KEY_PREVIOUS` | Chave anterior aceita durante uma rotação gradual | não definido |
| `METRICS_BEARER_TOKEN` | Protege `GET /metrics`; sem token a rota fica desabilitada | não definido |

Se `CORS_ORIGINS` estiver vazio, CORS fica desativado. Sem `TRUSTED_PROXY_CIDRS`, o rate limiter usa o endereço do socket e ignora cabeçalhos encaminhados. Configure apenas os CIDRs reais dos proxies que sanitizam `X-Forwarded-For`; não use `0.0.0.0/0` ou `::/0`. Valores inválidos interrompem a inicialização.

## Documentação

- [Visão geral e mapa da documentação](docs/README.md)
- [Arquitetura e decisões técnicas](docs/architecture.md)
- [Modelo de segurança e estado das proteções](docs/security.md)
- [Como executar e interpretar os testes](docs/testing.md)
- [Roadmap de implementação](docs/roadmap.md)
- [Catálogo de features atuais e planejadas](docs/features/README.md)
- [Observabilidade operacional e métricas](docs/features/observability.md)


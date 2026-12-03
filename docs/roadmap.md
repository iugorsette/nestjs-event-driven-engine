# Roadmap

O Docker local é o ambiente permanente do projeto. Os desenhos de AWS e GCP documentam possibilidades de escala para fins de estudo. [Arquitetura](architecture.md#estratégia-de-deploy-e-escala-proposta)

## Implementação validada

| Área | Disponível |
| --- | --- |
| Base HTTP | NestJS, validação de ambiente e DTO, limite de corpo de 256 KiB, Helmet, HPP, CORS configurável e probes separados |
| Ingestão e proteção | `POST /events` versionado, autenticação Bearer com rotação, rate limiting distribuído em Redis, CIDRs de proxy configuráveis, deduplicação e resposta `202` após confirmação da fila |
| Fila e workers | Processos separados, concorrência configurável, retries com jitter, encerramento gracioso, retenção de concluídos por 7 dias e falhos por 30 dias, expurgo e redrive auditável |
| Persistência | Projeção de `order.created` v1, recibo de idempotência e outbox na mesma transação Postgres. Publicação de `order.projected` v1 e leitura autenticada |
| Observabilidade | Logs com `requestId` e `traceId` quando há contexto, métricas da API, fila e workers, latência até o commit, alertas Prometheus e exportação OpenTelemetry opcional |
| Validação | CI com auditoria de dependências, lint, build, suítes HTTP, Redis e Postgres e validação de regras Prometheus |

Veja a documentação de cada recurso e os resultados locais no catálogo, no benchmark e no ensaio de recuperação. [Catálogo](features/README.md) · [Benchmark](benchmark.md) · [Recuperação](recovery.md)

## Validação no Docker local

- **Recuperação e replay.** O Redis recuperou os 150 jobs recém-aceitos após um reinício abrupto. O Postgres foi restaurado em outro contêiner com 24.150 registros em cada uma das três tabelas verificadas. O ensaio separado verificou o replay idempotente e a publicação de um evento pendente da outbox após o restore. [Ensaio de recuperação](recovery.md#resultados-em-docker-local)
- **Capacidade.** O benchmark local aceitou e concluiu 24.000 eventos sintéticos a 200 envios/s, com dez segundos de pausa do worker. [Teste de carga](benchmark.md#carga-em-docker-com-pausa-do-worker)
- **Empacotamento e segurança.** O perfil `app` usa uma imagem para a API e o worker, executa a migração antes de iniciar os processos e expõe a API apenas no loopback. A CI tem uma etapa de auditoria de dependências. [Como executar](../README.md#executar-localmente) · [Segurança](security.md)

## Melhorias opcionais no ambiente local

- Definir frequência e retenção de backups se os dados locais precisarem ser preservados entre ensaios.
- Repetir o teste de interrupção do Redis e ampliar a carga com durações, picos e payloads variados se o objetivo for medir os limites do ambiente local.
- Ajustar limiares e configurar a entrega de alertas se a stack local for monitorada continuamente.

## Extensões condicionais

- Avaliar identidade e quotas por produtor se a API precisar isolar clientes.
- Avaliar cancelamento cooperativo quando houver handlers com efeitos externos.
- Avaliar NestJS Observe se houver necessidade de um backend adicional para o tracing já exportado por OpenTelemetry.
- Traduzir a documentação principal para inglês e manter a versão em português brasileiro se a publicação exigir os dois idiomas.

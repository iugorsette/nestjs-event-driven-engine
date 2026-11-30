# Roadmap

## Implementação validada

| Área | Disponível |
| --- | --- |
| Base HTTP | NestJS, validação de ambiente e DTO, limite de corpo de 256 KiB, Helmet, HPP, CORS configurável e probes separados |
| Ingestão e proteção | `POST /events` versionado, autenticação Bearer com rotação, rate limiting distribuído em Redis, CIDRs de proxy configuráveis, deduplicação e resposta `202` após confirmação da fila |
| Fila e workers | Processos separados, concorrência configurável, retries com jitter, encerramento gracioso, retenção de concluídos por 7 dias e falhos por 30 dias, expurgo e redrive auditável |
| Persistência | Projeção `order.created` v1 e recibo de idempotência na mesma transação Postgres, migração e leitura autenticada |
| Observabilidade | Logs com `requestId` e `traceId` quando há contexto, métricas da API, fila e workers, latência até o commit, alertas Prometheus e exportação OpenTelemetry opcional |
| Validação | CI com lint, build, suítes HTTP, Redis e Postgres e validação de regras Prometheus. Benchmark e ensaio de recuperação reproduzíveis localmente |

Veja a documentação de cada recurso e os resultados locais no catálogo, no benchmark e no ensaio de recuperação. [Catálogo](features/README.md) · [Benchmark](benchmark.md) · [Recuperação](recovery.md)

## Pendências para produção

1. **Recuperação e retenção.** Medir perda e tempo de recuperação em caso de queda ou failover do Redis. Definir frequência e retenção dos backups, testar restore do Postgres em outra instância com volume representativo e reconciliar o ponto recuperado com a janela de replay e o ciclo de vida dos recibos.
2. **Capacidade e objetivos de serviço.** Executar carga prolongada com payloads e perfis de pico representativos. Medir o desfecho de todos os eventos aceitos, incluindo falhas terminais e efeitos aplicados durante interrupções. Calibrar os objetivos e limiares dos alertas a partir desses resultados.
3. **Deploy e segurança operacional.** Empacotar API e worker para a topologia escolhida. Definir CIDRs de proxy e validar sanitização de headers, gestão de segredos, acessos de banco, limites e timeouts. Automatizar verificações de segurança e configurar destinos de notificação dos alertas.

A estratégia de AWS e GCP já está documentada como proposta. As decisões de capacidade, orçamento e infraestrutura dependem de um ambiente concreto. [Arquitetura](architecture.md#estratégia-de-deploy-e-escala-proposta)

## Extensões condicionais

- Avaliar identidade e quotas por produtor se a API precisar isolar clientes.
- Avaliar outbox quando uma transação do worker precisar publicar outro evento e cancelamento cooperativo quando houver handlers com efeitos externos.
- Avaliar NestJS Observe se houver necessidade de um backend adicional para o tracing já exportado por OpenTelemetry.
- Traduzir a documentação principal para inglês e manter a versão em português brasileiro se a publicação exigir os dois idiomas.

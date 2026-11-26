# Observabilidade operacional

**Estado: primeira fatia de métricas implementada.** A API exporta métricas Prometheus locais; logs JSON e probes continuam disponíveis. Métricas de execução dos workers, tracing distribuído, dashboards e alertas seguem no roadmap.

## O que está disponível

- Logs JSON por linha em stdout.
- UUID de correlação gerado pelo servidor e retornado em `x-request-id`.
- Eventos HTTP com método, status e duração; sem query string ou corpo.
- Probes separados: `GET /health/live` avalia somente o processo; `GET /health/ready` verifica Redis usado pela fila BullMQ e pelo rate limiter.
- `GET /health` permanece como alias de liveness para compatibilidade.
- `GET /metrics` exporta métricas Prometheus da API e do processo Node.js.

O endpoint de métricas fica desabilitado por padrão. Defina `METRICS_BEARER_TOKEN` com pelo menos 32 caracteres para habilitá-lo. Gere um token com `openssl rand -hex 32` e envie-o como `Authorization: Bearer <token>`. A rota retorna `404` quando não está configurada e `401` para credenciais ausentes ou inválidas. Em produção, guarde o token em um gerenciador de segredos e restrinja o acesso de rede ao scraper.

Exemplo de consulta local:

```bash
curl -H "Authorization: Bearer $METRICS_BEARER_TOKEN" http://localhost:3000/metrics
```

## Métricas e cardinalidade

| Métrica | Tipo | Labels | Interpretação |
| --- | --- | --- | --- |
| `hteda_http_requests_total` | Counter | método, rota conhecida, classe de status | Volume de requests atendidos pela API |
| `hteda_http_request_duration_seconds` | Histogram | método, rota conhecida, classe de status | Distribuição da latência HTTP |
| `hteda_event_admissions_total` | Counter | aceito, duplicado, conflito, indisponível | Resultado da decisão de admissão |
| `hteda_queue_jobs` | Gauge | waiting, active, delayed, failed | Contagem atual de jobs por estado, coletada no scrape |
| `hteda_queue_jobs{state="collection_error"}` | Gauge | estado fixo | Valor 1 indica que a consulta da fila falhou no último scrape |
| métricas `hteda_*` do Node | vários | sem dados da aplicação | Recursos e runtime do processo Node.js |

Métodos, rotas, classes de status, decisões e estados são normalizados para conjuntos pequenos e fixos. Rotas desconhecidas viram `unmatched`. IDs de evento, produtores, payloads e mensagens de erro não são labels. O endpoint `/metrics` não é contado nas métricas HTTP para evitar que o próprio scraper distorça volume e latência.

A coleta da fila é feita no momento do scrape. Se Redis estiver indisponível, a exposição de métricas do processo ainda responde e `collection_error` sinaliza a falha; use readiness para determinar se a API deve receber tráfego. Isso não representa a saúde dos workers: a fila pode acumular mesmo com a API pronta.

## Decisões e limites

Usamos o cliente Prometheus diretamente para manter a exposição local em formato padrão e controlar explicitamente os nomes, labels e dados coletados. O scrape protegido por token atende à demonstração local e permite conectar um Prometheus em ambiente próprio sem enviar telemetria a um serviço externo. A configuração de rede do scraper continua sendo responsabilidade do ambiente.

As métricas atuais medem o lado da API e uma fotografia da fila; não medem tentativas, duração, falhas ou throughput efetivo dos handlers no worker separado. Essa próxima etapa exige escolher como coletar métricas de cada processo worker e como agregá-las sem depender de um único worker. O tracing também fica para depois de definir propagação de contexto confiável entre HTTP, job e execução.

O SDK NestJS Observe permanece no radar para visualização em desenvolvimento. Antes de habilitá-lo, revisar o source context enviado, redaction, retenção e credenciais separadas. Esta etapa não ativa telemetria externa.

## Próximos passos

- Instrumentar execução do worker: tentativas, duração, falhas, retries e saturação.
- Definir agregação e descoberta dos scrapes dos processos API e worker.
- Propagar contexto até o worker e adicionar tracing distribuído após decidir o contrato de metadados.
- Definir SLOs, dashboards, alertas e runbooks de saturação e falhas.
- Avaliar o SDK NestJS Observe para desenvolvimento depois da revisão de privacidade.

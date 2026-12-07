# Observabilidade operacional

A API e os workers podem ser coletados separadamente pelo Prometheus. Logs JSON usam o `requestId` gerado na entrada para correlacionar o primeiro aceite com as tentativas de processamento.

As alternativas de retenção centralizada e coleta regional estão registradas nas [decisões de arquitetura](../architecture.md#observabilidade-em-um-único-ambiente).

## Como acompanhar a aplicação

1. Inicie a aplicação e [habilite a coleta local](#alertas-locais). Abra [Targets](http://127.0.0.1:9090/targets) e confira se `hteda-api` e `hteda-worker` estão **UP**.
2. Em [Query](http://127.0.0.1:9090/query), cole uma das consultas abaixo e clique em **Execute**. Use **Table** para ver um valor em um instante e **Graph** para ver o que mudou ao longo do tempo. Para uma demonstração recente, comece com os últimos **15 minutos**. Se o horário estiver fixado, use o **×** ao lado da data para voltar ao presente.
3. [Envie um pedido de teste](../../README.md#enviar-e-consultar-um-pedido) e aguarde a próxima coleta, que ocorre a cada 15 segundos. Compare o total de pedidos gravados com o estado da fila.

| Quero ver | Consulta PromQL | Como ler |
| --- | --- | --- |
| Pedidos esperando na fila de entrada | `hteda_queue_jobs{state="waiting"}` | Se o valor sobe e permanece alto, os jobs estão se acumulando. |
| Pedidos gravados desde que o worker iniciou | `sum(hteda_order_enqueue_to_commit_seconds_count)` | O contador sobe a cada nova projeção e volta a zero quando o worker reinicia. |
| Estados da fila de entrada | `hteda_queue_jobs{state=~"waiting\|active\|failed"}` | `waiting` está em espera, `active` está em processamento e `failed` ficou retido após falha final. |

### Um pico real na fila

No teste local, a API aceitou **25 pedidos fictícios** enquanto o worker ficou pausado por 32 segundos. O primeiro gráfico mostra os jobs esperando subirem de **0 para 25** e voltarem a **0**. O segundo mostra o total gravado subir de **12 para 37** quando o worker retoma. A interrupção na linha do segundo gráfico corresponde ao período em que o Prometheus ficou sem amostras do worker pausado.

![Captura do Prometheus com dois gráficos. A fila sobe de zero para 25 e volta a zero. O total gravado sobe de 12 para 37 após a pausa.](../images/prometheus-pico-fila.png)

A fila é medida no instante da coleta. Se um pedido entra e sai entre duas coletas, `waiting` pode continuar em zero enquanto o total gravado sobe. Para reproduzir o acúmulo em uma stack de teste, inicie a API e o Prometheus, deixe o worker parado e rode `BENCH_EVENTS=25 BENCH_DRAIN_TIMEOUT_MS=120000 npm run benchmark`. Assim que aparecer o pico, inicie o worker em outro terminal para drenar a fila. [Configuração do benchmark](../benchmark.md#reproduzir)

## O que está disponível

- Logs JSON por linha em stdout.
- UUID de correlação gerado pelo servidor e retornado em `x-request-id`.
- Eventos HTTP com método, status e duração; sem query string ou corpo.
- Probes separados: `GET /health/live` avalia somente o processo; `GET /health/ready` verifica Redis usado pela fila BullMQ e pelo rate limiter.
- `GET /health` permanece como alias de liveness para compatibilidade.
- `GET /metrics` exporta métricas Prometheus da API e do processo Node.js.
- Cada worker pode expor `GET /metrics` em uma porta própria. A configuração padrão mantém o listener desligado.

O endpoint de métricas fica desabilitado por padrão. Defina `METRICS_BEARER_TOKEN` com pelo menos 32 caracteres para habilitá-lo. Gere um token com `openssl rand -hex 32` e envie-o como `Authorization: Bearer <token>`. A rota retorna `404` quando não está configurada e `401` para credenciais ausentes ou inválidas. Em produção, guarde o token em um gerenciador de segredos e restrinja o acesso de rede ao scraper.

Exemplo de consulta local:

```bash
curl -H "Authorization: Bearer $METRICS_BEARER_TOKEN" http://localhost:3000/metrics
```

Para habilitar a coleta do worker, configure `WORKER_METRICS_PORT=9464` e o mesmo `METRICS_BEARER_TOKEN` no ambiente do processo:

```bash
curl -H "Authorization: Bearer $METRICS_BEARER_TOKEN" http://127.0.0.1:9464/metrics
```

Cada processo no mesmo host precisa de uma porta própria. O bind padrão é `127.0.0.1`. Use `WORKER_METRICS_HOST` com um IP acessível ao coletor se ele estiver em outro namespace de rede. Mantenha o acesso em rede privada e proteja o canal com TLS no proxy ou na infraestrutura.

## Métricas e cardinalidade

| Métrica | Tipo | Labels | Interpretação |
| --- | --- | --- | --- |
| `hteda_http_requests_total` | Counter | método, rota conhecida, classe de status | Volume de requests atendidos pela API |
| `hteda_http_request_duration_seconds` | Histogram | método, rota conhecida, classe de status | Distribuição da latência HTTP |
| `hteda_event_admissions_total` | Counter | aceito, duplicado, conflito, indisponível | Resultado da decisão de admissão |
| `hteda_queue_jobs` | Gauge | waiting, active, delayed, failed | Contagem atual de jobs por estado, coletada no scrape |
| `hteda_queue_jobs{state="collection_error"}` | Gauge | estado fixo | Valor 1 indica que a consulta da fila falhou no último scrape |
| `hteda_queue_oldest_waiting_age_seconds` | Gauge | sem labels de aplicação | Idade do primeiro job em espera. Vale 0 quando vazio e fica sem amostra quando a consulta falha |
| métricas `hteda_*` do Node | vários | sem dados da aplicação | Recursos e runtime do processo Node.js |

Métodos, rotas, classes de status, decisões e estados são normalizados para conjuntos pequenos e fixos. Rotas desconhecidas viram `unmatched`. IDs de evento, produtores, payloads e mensagens de erro não são labels. O endpoint `/metrics` não é contado nas métricas HTTP para evitar que o próprio scraper distorça volume e latência.

A coleta da fila é feita no momento do scrape. Se Redis estiver indisponível, a exposição de métricas do processo ainda responde e `collection_error` sinaliza a falha; use readiness para determinar se a API deve receber tráfego. Isso não representa a saúde dos workers: a fila pode acumular mesmo com a API pronta.

## Métricas do worker

| Métrica | Interpretação |
| --- | --- |
| `hteda_worker_attempts_total{outcome=…}` | Tentativas encerradas por resultado `completed`, `retryable_error` ou `permanent_error`. Um erro transitório pode esgotar o limite do BullMQ |
| `hteda_worker_attempt_duration_seconds` | Histograma do tempo de validação e execução, por resultado |
| `hteda_worker_retry_attempts_total` | Tentativas adicionais iniciadas. O redrive zera os contadores do job e inicia um novo ciclo |
| `hteda_worker_stalled_jobs_total` | Notificações de jobs stalled emitidas pelos workers |
| `hteda_worker_active_attempts`, `hteda_worker_concurrency` | Ocupação e capacidade configurada de cada processo |
| `hteda_order_enqueue_to_commit_seconds` | Histograma do tempo entre o timestamp original do job e a confirmação do commit de uma nova projeção de pedido |
| `hteda_order_enqueue_to_commit_invalid_timestamp_total` | Projeções omitidas do histograma por timestamp inválido ou no futuro |

Colete cada instância com um rótulo `instance` distinto. Some a taxa dos contadores dos workers. Para a profundidade e a idade da mesma fila Redis, use o máximo entre as réplicas da API, já que todas leem o mesmo estado. Filtre as consultas pelo ambiente ou pelo cluster antes de agregar.

Exemplos de consultas PromQL:

```promql
sum(rate(hteda_worker_attempts_total{outcome="completed"}[5m]))
histogram_quantile(0.95, sum by (le) (rate(hteda_worker_attempt_duration_seconds_bucket{outcome="completed"}[5m])))
sum(hteda_worker_active_attempts) / sum(hteda_worker_concurrency)
max(hteda_queue_oldest_waiting_age_seconds)
```

## Alertas locais

O arquivo de configuração coleta a API em `127.0.0.1:3000` e o worker em `127.0.0.1:9464`. Suba Redis e Postgres com `docker compose up -d --wait redis postgres`, faça o build e aplique as migrações conforme o README. Neste modo, inicie a API e o worker no host. Use o mesmo token nos dois processos e no arquivo local de credenciais ignorado pelo Git. [prometheus.yml](../../ops/prometheus/prometheus.yml) · [Como executar localmente](../../README.md#executar-localmente)

```bash
export METRICS_BEARER_TOKEN="$(openssl rand -hex 32)"
export WORKER_METRICS_PORT=9464
(umask 077; printf '%s' "$METRICS_BEARER_TOKEN" > ops/prometheus/.metrics-token)

npm run start:dev &
npm run start:worker:dev &
```

No Linux, suba o coletor com Docker:

```bash
docker run --rm --network host --user "$(id -u):$(id -g)" \
  -v "$PWD/ops/prometheus:/etc/prometheus:ro" \
  prom/prometheus:v3.16.0 \
  --config.file=/etc/prometheus/prometheus.yml \
  --storage.tsdb.path=/tmp/prometheus \
  --web.listen-address=127.0.0.1:9090
```

Se já tiver o binário `prometheus` instalado, execute-o no mesmo host:

```bash
prometheus --config.file=ops/prometheus/prometheus.yml \
  --storage.tsdb.path="$(mktemp -d)" --web.listen-address=127.0.0.1:9090
```

Consulte `http://127.0.0.1:9090/targets` para verificar o scrape e `/alerts` para verificar as regras. A configuração local avalia os alertas para inspeção nessa interface. Para entregar notificações externas, configure Alertmanager e seus destinos.

| Alerta | Limiar inicial | Resposta |
| --- | --- | --- |
| `HTEDAScrapeFailed` | Target configurado com `up=0` por 2 min | Confira se o processo está ativo, a porta, o token e o acesso de rede. Verifique a descoberta separadamente em ambientes dinâmicos |
| `HTEDAQueueCollectionFailed` | A API responde ao scrape, mas a coleta Redis falha por 2 min | Confira `/health/ready`, conectividade, logs e memória do Redis |
| `HTEDAQueueBacklogAging` | Job mais antigo acima de 30 s por 5 min | Compare ocupação, retries e capacidade do Postgres. Reduza a admissão ou ajuste o consumo conforme a causa |
| `HTEDAWorkerErrorsHigh` | Mais de 5% de erros, pelo menos 20 tentativas estimadas na janela de 5 min e condição mantida por 2 min | Separe falhas permanentes de transitórias. Confira os logs correlacionados e investigue antes de executar redrive |

Os alertas de idade da fila e taxa de erros agregam réplicas por `environment` e `queue`. Use valores distintos para filas Redis independentes. O runbook descreve como investigar falhas terminais e executar redrive. A CI usa `promtool` para validar o YAML e simular falha, recuperação, réplicas e baixo volume. [Runbook da fila](queue-and-workers.md) · [Testes de regras do Prometheus](https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/)

```bash
promtool check config --syntax-only ops/prometheus/prometheus.yml
promtool test rules ops/prometheus/alerts.test.yml
```

### Objetivos a validar

- **Disponibilidade de ingestão:** candidato de 99,9% em 30 dias, medido por respostas `2xx` sobre `2xx + 5xx` em `POST /events`, por ambiente e fila. Acompanhe `429` nos logs estruturados para detectar saturação da cota.
- **Tempo até gravar o pedido:** candidato inicial de 99% dos commits observados em até 5 segundos. Use a proporção abaixo, a idade da fila e a taxa de falhas para acompanhar o fluxo.

```promql
sum by (environment, queue) (
  increase(hteda_order_enqueue_to_commit_seconds_bucket{job="hteda-worker",le="5"}[1h])
)
/
sum by (environment, queue) (
  increase(hteda_order_enqueue_to_commit_seconds_count{job="hteda-worker"}[1h])
)
```

O relógio começa no timestamp que o BullMQ atribui ao job na publicação, pouco antes da confirmação no Redis. O relógio termina quando o worker recebe a confirmação do commit do Postgres. A medida inclui espera e retries anteriores a um commit bem-sucedido. Uma reentrega de um pedido já persistido mantém a contagem original.

Sincronize os relógios da API e dos workers. Monitore o contador de timestamps inválidos para detectar amostras descartadas. Se o processo cair depois do commit e antes de registrar a amostra, a métrica pode perder aquele pedido. A proporção acompanha commits observados. Para um compromisso sobre todos os eventos aceitos, ainda é preciso medir falhas terminais e observar resultados de forma durável.

## Correlação e atualização

O job guarda o `requestId` da publicação original. Retries, duplicatas HTTP e redrive preservam essa referência. Jobs criados antes dessa mudança continuam processáveis. Em atualização gradual, atualize todos os workers antes da API, pois versões anteriores do consumidor rejeitam campos novos no envelope do job.

O ID fica nos logs e nos metadados do job. Os labels Prometheus usam apenas valores de cardinalidade limitada.

## Tracing distribuído

Configure `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` na API e no worker para enviar traces em lotes a um coletor OTLP/HTTP. Informe a URL completa do receptor, incluindo o caminho, por exemplo `http://127.0.0.1:4318/v1/traces`. Com a variável omitida, os dois processos funcionam sem exportar telemetria. Os spans aparecem nos serviços `hteda-api` e `hteda-worker`. [Exportadores OpenTelemetry para JavaScript](https://opentelemetry.io/docs/languages/js/exporters/)

Depois de subir os processos e enviar um pedido, procure pelo `traceId` nos logs JSON. O trace abre com `POST /events`, passa por `event-ingestion publish` e contém um span `event-ingestion process` para cada tentativa. Tentativas do BullMQ compartilham o span pai da publicação. Um job anterior à instrumentação pode iniciar seu próprio trace no worker.

A API cria um trace próprio para cada requisição de ingestão. O job transporta só o `traceparent` gerado internamente, em `job.opts.telemetry`. Os spans usam atributos de rota, status HTTP e operação da fila. O corpo, as credenciais, o baggage e o conteúdo de exceções ficam fora da exportação. O envio em lotes é encerrado no shutdown do Nest. [Propagação de contexto OpenTelemetry](https://opentelemetry.io/docs/languages/js/propagation/) · [Telemetria do BullMQ](https://docs.bullmq.io/guide/telemetry/)

Para reduzir o volume, use `OTEL_TRACES_SAMPLER=parentbased_traceidratio` e, por exemplo, `OTEL_TRACES_SAMPLER_ARG=0.1` nos dois processos. Configure credenciais do coletor no ambiente e use HTTPS para um coletor remoto. [Configuração do SDK OpenTelemetry](https://opentelemetry.io/docs/languages/sdk-configuration/general/)

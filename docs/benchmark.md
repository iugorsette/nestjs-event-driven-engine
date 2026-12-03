# Benchmark de ingestão e processamento

O benchmark envia eventos `order.created` únicos via HTTP e observa os estados terminais no BullMQ. Cada conclusão passa pela transação da projeção e pelo recibo no Postgres. A coleta separa a latência de admissão da latência até o cliente do benchmark observar o job concluído.

## Reproduzir

Use Redis e Postgres locais dedicados ao teste. As execuções acumulam jobs retidos e projeções no ambiente.

```bash
docker compose up -d --wait
npm run build
npm run db:migrate
export INGEST_API_KEY="$(openssl rand -hex 32)"
export INGEST_RATE_LIMIT_PER_MINUTE=10000
node dist/main.js > /tmp/hteda-bench-api.log 2>&1 &
API_PID=$!
WORKER_CONCURRENCY=5 node dist/worker.js > /tmp/hteda-bench-worker.log 2>&1 &
WORKER_PID=$!
```

Depois que `/health/ready` retornar `200` e o log do worker registrar `worker.started`, execute:

```bash
BENCH_EVENTS=1000 BENCH_CONCURRENCY=25 npm run benchmark
kill "$WORKER_PID" "$API_PID"
```

`BENCH_BASE_URL` aponta para outra porta, se necessário. `BENCH_DRAIN_TIMEOUT_MS` controla o prazo de conclusão após o envio, com padrão de 30 segundos. O comando retorna código diferente de zero se algum evento não concluir. O limite de admissão é por IP e por minuto. Execuções sucessivas compartilham a cota da janela Redis.

Para enviar a uma taxa planejada, use `BENCH_TARGET_RPS`. Por exemplo, configure a API com `INGEST_RATE_LIMIT_PER_MINUTE=20000` e execute `BENCH_EVENTS=12000 BENCH_TARGET_RPS=200 BENCH_CONCURRENCY=25 npm run benchmark` para cerca de 60 segundos. A concorrência limita o número de envios em andamento. Se o gerador ficar atrás da taxa alvo, os envios atrasados são feitos quando houver capacidade e o atraso p95 aparece em `p95DispatchLagMs`.

## Resultados locais

Medição em 30 de novembro de 2026 em um host Linux x86-64 com 32 CPUs lógicas visíveis. Node.js 24.16.0, Redis 7.4.12 com AOF `everysec`, PostgreSQL 17.11, um processo de API e um de worker. Foram 1.000 eventos por cenário, 25 requisições concorrentes e cota de 10.000 requisições por minuto.

| Concorrência do worker | Aceitos/s | Concluídos/s | HTTP p95 | Ponta a ponta p95 | Backlog máximo | Job em espera mais antigo | Redis base → pico |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 2.016 | 604 | 18,1 ms | 1.124,3 ms | 756 | 1.154 ms | 2,52 → 4,43 MiB |
| 5 | 2.182 | 1.758 | 20,4 ms | 108,7 ms | 231 | 104 ms | 4,42 → 6,34 MiB |

Os dois cenários concluíram todos os eventos. A segunda execução começou com os jobs terminais da primeira ainda retidos no Redis. O delta final de memória foi de cerca de 1,9 MiB por lote de 1.000 eventos nesse teste. Esse delta inclui custos do Redis além do payload e serve como referência inicial de capacidade.

O throughput de conclusão conta o período do primeiro envio até a última conclusão observada. Backlog e idade são amostrados a cada 100 ms, então picos entre amostras podem passar despercebidos. Os números refletem uma execução curta por cenário. Capacidade sustentada, saturação de memória e comportamento durante failover exigem medições específicas.

## Ensaio com taxa fixa

No mesmo ambiente local, um worker com concorrência 5 concluiu **12.000 de 12.000 pedidos** em aproximadamente 60 segundos, à taxa medida de **199,99 conclusões/s**. O gerador enviou 200 eventos/s com até 25 solicitações em andamento. A fila chegou a três jobs pendentes ou ativos na maior amostra.

| Indicador | Resultado |
| --- | ---: |
| Atraso p95 no gerador | 1,11 ms |
| Admissão HTTP p95 | 5,17 ms |
| Do envio HTTP à conclusão observada no BullMQ, p95 | 9,04 ms |
| Da publicação do job ao commit, em até 10 ms | 11.983 de 12.000 |
| Da publicação do job ao commit, em até 25 ms | 12.000 de 12.000 |
| Memória Redis, base → pico | 2,56 → 21,77 MiB |

As duas linhas de commit vêm dos buckets do histograma no worker. O p95 ponta a ponta do gerador começa no envio HTTP e termina quando ele recebe o evento de conclusão do BullMQ. Este ensaio caracteriza a carga de 200 eventos/s por um minuto. Para medir capacidade sustentada, aumente a duração e repita com payloads representativos e variações de carga.

## Carga em Docker com pausa do worker

Em 3 de dezembro de 2026, o perfil `app` processou 24.000 eventos sintéticos em cerca de 120 segundos, com 200 envios/s, até 25 requisições simultâneas e concorrência 5 no worker. O worker ficou pausado por dez segundos durante o envio e a API continuou aceitando eventos.

| Indicador | Resultado |
| --- | ---: |
| Eventos aceitos e concluídos | 24.000 de 24.000 |
| Falhas terminais e jobs pendentes ao final | 0 |
| Admissão HTTP p95 | 4,17 ms |
| Do envio à conclusão observada no BullMQ, p95 | 5.526,48 ms |
| Backlog máximo na fila de entrada | 2.020 |
| Idade máxima amostrada do job em espera mais antigo | 10.094 ms |

Para reproduzir em um projeto Compose isolado, configure `INGEST_RATE_LIMIT_PER_MINUTE=50000`, suba o perfil `app` e rode `BENCH_EVENTS=24000 BENCH_TARGET_RPS=200 BENCH_CONCURRENCY=25 npm run benchmark`. Durante o envio, pause o serviço `worker` com `docker compose --profile app pause worker` e retome com `docker compose --profile app unpause worker` após dez segundos. A fila `order-events` acumulou os eventos de saída neste ensaio, que usa pedidos sintéticos.

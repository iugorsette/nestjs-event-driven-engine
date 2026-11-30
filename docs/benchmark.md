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

`BENCH_BASE_URL` aponta para outra porta, se necessário. `BENCH_DRAIN_TIMEOUT_MS` controla o prazo de conclusão após o envio, com padrão de 30 segundos. O comando retorna código diferente de zero se algum evento não concluir. O limite de admissão é por IP e por minuto; execuções sucessivas compartilham a cota da janela Redis.

## Resultados locais

Medição em 30 de novembro de 2026 em um host Linux x86-64 com 32 CPUs lógicas visíveis. Node.js 24.16.0, Redis 7.4.12 com AOF `everysec`, PostgreSQL 17.11, um processo de API e um de worker. Foram 1.000 eventos por cenário, 25 requisições concorrentes e cota de 10.000 requisições por minuto.

| Concorrência do worker | Aceitos/s | Concluídos/s | HTTP p95 | Ponta a ponta p95 | Backlog máximo | Job em espera mais antigo | Redis base → pico |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 2.016 | 604 | 18,1 ms | 1.124,3 ms | 756 | 1.154 ms | 2,52 → 4,43 MiB |
| 5 | 2.182 | 1.758 | 20,4 ms | 108,7 ms | 231 | 104 ms | 4,42 → 6,34 MiB |

Os dois cenários concluíram todos os eventos. A segunda execução começou com os jobs terminais da primeira ainda retidos no Redis. O delta final de memória foi de cerca de 1,9 MiB por lote de 1.000 eventos nesse teste. Esse delta inclui custos do Redis além do payload e serve como referência inicial de capacidade.

O throughput de conclusão conta o período do primeiro envio até a última conclusão observada. Backlog e idade são amostrados a cada 100 ms, então picos entre amostras podem passar despercebidos. Os números refletem uma execução curta por cenário. Capacidade sustentada, saturação de memória e comportamento durante failover exigem medições específicas.

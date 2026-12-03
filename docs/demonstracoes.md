# Demonstrações locais

Quatro exemplos para acompanhar um pedido da entrada HTTP até a publicação de saída e a recuperação após uma falha. As saídas de terminal foram resumidas a partir de execuções em ambientes descartáveis. Para acompanhar fila, processamento e alertas em tempo real, use o [guia do Prometheus](features/observability.md#como-acompanhar-a-aplicação).

A suíte `npm run test:e2e` cobre Outbox, idempotência e redrive com Redis e Postgres reais. Para repetir os testes, use bancos isolados dos que a aplicação estiver usando. [Pré-requisitos e comandos dos testes](testing.md)

## Transactional Outbox

Envie um `order.created` e guarde o `eventId` retornado pela API. Ele identifica o evento de entrada. O worker grava o pedido, o recibo e um novo evento `order.projected` na mesma transação. A Outbox usa `source_event_id` para ligar o evento de saída ao original. [Como enviar um pedido](../README.md#enviar-e-consultar-um-pedido) · [Persistência](features/persistence.md#transactional-outbox)

Com o Postgres do Compose ativo, abra `docker compose exec postgres psql -U hteda -d hteda`. Substitua o UUID do exemplo pelo seu e execute:

```sql
\set source_id '09e952ec-1ce8-46b1-843d-715a3014fd6c'
select source_event_id, event_id, event->>'eventType' as event_type, published_at
from event_outbox
where source_event_id = :'source_id';
```

No início, o registro pode aparecer com `published_at` nulo. Na captura abaixo, a primeira leitura foi feita entre o commit e a publicação. Na segunda, o Redis já havia confirmado o envio.

```text
Postgres antes da publicação
  source_event_id  09e952ec-1ce8-46b1-843d-715a3014fd6c
  event_id         2b8df2a7-9458-4a69-bad9-815fb4c5203b
  event_type       order.projected
  published_at     null

Postgres depois da publicação
  event_id         2b8df2a7-9458-4a69-bad9-815fb4c5203b
  published_at     2026-12-03T17:21:48.569Z

BullMQ
  queue            order-events
  jobId            2b8df2a7-9458-4a69-bad9-815fb4c5203b
  name             order.projected
```

O `event_id` permaneceu igual nas duas leituras e virou o `jobId` na fila de saída. Para conferir o job no Compose local, use o `event_id` que apareceu na sua consulta. O prefixo padrão do BullMQ é `bull`.

```bash
OUTGOING_EVENT_ID='2b8df2a7-9458-4a69-bad9-815fb4c5203b'
docker compose exec -T redis redis-cli HMGET \
  "bull:order-events:$OUTGOING_EVENT_ID" name data
```

## Idempotência e conflito de conteúdo

Reenvie o mesmo JSON de `order.created`, com o mesmo `eventId`. Em seguida, mude `totalCents` e reenvie com o mesmo ID. Enquanto o job original estiver retido no BullMQ, os dois primeiros envios recebem `202` e o terceiro recebe `409`.

```text
POST /events    primeiro envio                       202
POST /events    mesmo ID e mesmo conteúdo             202
POST /events    mesmo ID e totalCents diferente       409
POST /events    replay original após remover o job    202

Postgres        projeções do pedido                    1
                recibos do evento                      1
                registros na Outbox                    1
```

A última linha HTTP foi registrada em um teste que removeu o job original do Redis para exercitar a proteção durável. Mesmo com o replay aceito e enfileirado de novo, o worker encontrou o recibo no Postgres e preservou a projeção e o evento de saída originais. [Chave de idempotência e retenção](features/queue-and-workers.md#adapter-atual) · [Teste ponta a ponta](../test/integration/order-pipeline.integration.spec.ts)

## Falha e redrive

Na demonstração, o processador recebeu uma falha simulada e o job chegou a `failed`. Em um incidente local, use o comando abaixo para localizar o ID e a causa. Ele precisa do build e da `REDIS_URL` do ambiente que você está inspecionando.

```bash
npm run queue:ops -- failed
```

```json
[
  {
    "jobId": "6367e318-d79c-4bee-ba88-946cbae4c274",
    "attempts": 1,
    "reason": "Falha simulada para o redrive."
  }
]
```

Corrija a causa e peça o redrive com uma justificativa. Use o ID encontrado na sua fila.

```bash
EVENT_ID='6367e318-d79c-4bee-ba88-946cbae4c274'
npm run queue:ops -- redrive "$EVENT_ID" "Falha simulada resolvida"
```

```text
CLI     queue.redrive.accepted      6367e318-d79c-4bee-ba88-946cbae4c274
Worker  event.processing.completed 6367e318-d79c-4bee-ba88-946cbae4c274
```

O primeiro registro confirma que o reenvio foi solicitado. O segundo confirma que aquele mesmo job terminou. A justificativa fica no log do job como `queue.redrive.requested`. Quando a causa for um payload inválido, envie um evento corrigido com um novo `eventId`. [Operação da fila](features/queue-and-workers.md#operação-local)

## Recuperação após a queda do worker

O ensaio derruba um worker com três jobs ativos. Um pedido adicional entra enquanto o worker está fora. O novo worker recupera os três jobs, termina o processamento e, depois do restore do Postgres, publica um evento que estava pendente na Outbox. [Passos e escopo do ensaio](recovery.md)

```bash
npm run build
npm run drill:recovery
```

O resumo abaixo destaca os jobs recuperados e o que aconteceu após a restauração.

```json
{
  "acceptedBeforeAndDuringOutage": 5,
  "activeJobsRecovered": 3,
  "acceptedWhileWorkerOffline": 1,
  "persistedOrders": 6,
  "restoredOutboxRecords": 6,
  "pendingOutboxPublishedAfterRestore": true,
  "workerRecoveryMs": 60392,
  "restoredReplayPreservedAllRows": true
}
```

Os cinco eventos aceitos via HTTP incluem o pedido de referência, os três interrompidos e o que chegou durante a parada. O sexto foi gravado pelo processador com o publicador desligado para incluir um registro pendente no backup. Depois do restore, esse registro foi publicado com o ID original e o replay preservou as linhas restauradas. Os cerca de 60 segundos incluem a espera até o BullMQ reconhecer os jobs interrompidos.

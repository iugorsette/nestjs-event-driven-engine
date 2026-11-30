# Fila e workers

O adapter recebe eventos via API, publica no BullMQ/Redis e um worker separado grava os efeitos no Postgres.

## Objetivo

Separar aceitação HTTP do processamento demorado e absorver picos de volume com concorrência limitada, retries e recuperação após reinício.

## Adapter atual

- Fila: `event-ingestion`; nome do job: `process-event`.
- O adapter salva envelope e fingerprint em Redis via `Queue.add` e usa `eventId` como `jobId`.
- Uma leitura posterior ao `add` compara o fingerprint persistido, cobrindo corridas em que o mesmo ID chega com conteúdo diferente.
- Erros do Redis não são convertidos em aceitação; o port lança `EventAdmissionUnavailableError`.
- A API e o worker são processos independentes: `npm run start:dev` sobe a API e `npm run start:worker:dev` sobe o consumidor. A separação permite escalar cada papel de forma independente.
- O consumidor `EventIngestionWorker` aceita apenas o nome de job esperado, revalida envelope e fingerprint e rejeita payloads inválidos como falhas permanentes, sem gastar tentativas de retry.
- `WORKER_CONCURRENCY` configura o limite por processo (padrão 5; faixa aceita de 1 a 100). O padrão é uma hipótese didática, não um resultado de benchmark. Concorrência total cresce com o número de processos.
- Jobs são adicionados com até 5 tentativas e backoff exponencial com jitter. Falhas do handler são relançadas para o BullMQ controlar retry; o log inclui metadados técnicos, sem payload ou mensagem da exceção.
- O Nest recebe sinais de encerramento e fecha o contexto do worker para permitir que jobs ativos terminem antes da saída. Em encerramento abrupto, o BullMQ pode recuperar jobs stalled, então o processamento continua exigindo idempotência.
- O handler persiste recibos e a projeção de pedidos na mesma transação para `order.created` versão 1. Uma reentrega confirma o recibo original antes de concluir.
- `POST /events` publica eventos autenticados após validação, rate limit e confirmação do adapter; o worker os consome assincronamente.
- `npm run test:redis` verifica o adapter contra Redis real; a suíte padrão usa um fake.
- A imagem local habilita AOF com `appendfsync everysec`; Redis pode perder cerca de um segundo de gravações após falha abrupta. A configuração não prova durabilidade sem perda.
- Jobs concluídos são elegíveis para expurgo após 7 dias. Jobs falhos ficam disponíveis para investigação e redrive por 30 dias a partir da última falha terminal. O BullMQ expurga de forma preguiçosa quando outros jobs chegam ao mesmo estado terminal. O comando `prune` cobre filas ociosas e jobs antigos.
- BullMQ ignora um `jobId` repetido enquanto o job existe. Após o expurgo, um reenvio pode receber `202` e entrar novamente na fila. O recibo no Postgres impede reaplicar o efeito e detecta divergência de conteúdo durante o processamento. [Documentação de job IDs](https://docs.bullmq.io/guide/jobs/job-ids)

## Direção técnica

BullMQ com Redis foi escolhido. A API publicará envelopes validados; workers consumirão assincronamente. A semântica assume entrega pelo menos uma vez: falha, perda de confirmação ou encerramento abrupto pode levar ao reprocessamento.

O worker usa `@Processor`/`WorkerHost` do Nest e executa em um application context sem servidor HTTP. A concorrência local melhora o aproveitamento em tarefas com I/O; aumentar réplicas oferece paralelismo e disponibilidade, mas eleva a concorrência agregada e a pressão sobre Redis e dependências. O valor precisa ser medido com a carga real. [NestJS queues](https://docs.nestjs.com/techniques/queues), [BullMQ concurrency](https://docs.bullmq.io/guide/workers/concurrency)

O retry atual tem cinco tentativas totais, backoff exponencial iniciado em um segundo e jitter de 50%. Entradas e conflitos permanentes usam `UnrecoverableError`. O conjunto `failed` do BullMQ mantém os jobs terminais para investigação e redrive. A operação reutiliza o job e seu identificador original. [BullMQ retries](https://docs.bullmq.io/guide/retrying-failing-jobs)

O encerramento gracioso fecha o consumidor antes do pool Postgres e aguarda os jobs ativos. A configuração do pool limita a abertura da conexão a 3 segundos e define timeout de 5 segundos por statement. [BullMQ graceful shutdown](https://docs.bullmq.io/guide/workers/graceful-shutdown)

## Capacidade e recuperação

- O Compose limita a memória dos dados do Redis a 512 MiB com `noeviction`. Monitore memória, profundidade e idade da fila. Comece a investigar com 70% do limite e dimensione com o payload real, incluindo jobs concluídos e falhos, stream de eventos e chaves do limitador. A margem é para operação local. O benchmark documenta o custo observado apenas com seu payload de teste.
- Se o backlog crescer continuamente, reduza o ritmo dos produtores ou aumente o consumo conforme a capacidade do Postgres. Preserve os jobs dentro da janela de retenção durante investigação de incidentes.
- AOF `everysec` pode perder cerca de um segundo de gravações numa falha abrupta típica. Para produção, defina o RPO/RTO com testes de restauração e failover. Se o produtor perder a resposta ou precisar reenviar após uma interrupção, preserve o `eventId` e o envelope originais. [Redis persistence](https://redis.io/docs/latest/management/persistence/)

## Operação local

Com Redis ativo e o build gerado, `npm run queue:ops -- failed` lista os 50 jobs falhos mais recentes. Corrija a causa antes de usar `npm run queue:ops -- redrive <eventId> "referência do incidente"`. A operação registra a solicitação no log do job, reinicia os contadores de tentativas e emite o resultado em JSON. Guarde essa saída no sistema operacional de auditoria se precisar de um histórico além da retenção do job. Para um envelope inválido, envie uma correção com um novo `eventId`.

Execute `npm run queue:ops -- prune` periodicamente se a fila puder ficar ociosa. Cada execução remove até 1.000 concluídos vencidos e 1.000 falhos vencidos. Programe a frequência pelo volume e acompanhe a saída para detectar quando os lotes precisam rodar mais vezes.

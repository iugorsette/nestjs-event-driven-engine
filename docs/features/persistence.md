# Persistência

O worker grava um recibo para cada evento processado em `processed_events`. Para `order.created` versão 1, a mesma transação grava uma linha em `order_projection` e registra `order.projected` em `event_outbox`. A API consulta a projeção por chave primária em `GET /orders/:orderId` com a credencial de produtor.

O payload de `order.created` exige `orderId` com 1 a 128 letras ASCII, dígitos, hífens ou underscores, e `totalCents` como inteiro seguro não negativo. A projeção expõe `orderId`, `eventId`, `totalCents` e `occurredAt`. Outros tipos continuam aceitos e geram somente um recibo de processamento. Um `order.created` inválido ou um segundo evento tentando criar o mesmo pedido gera falha permanente, com rollback do recibo.

Em uma reentrega, a restrição única de `event_id` serializa a disputa entre workers. O fingerprint permite confirmar que o conteúdo corresponde ao original antes de concluir sem reaplicar o efeito. Um fingerprint divergente gera falha permanente. Se o worker morrer entre o commit e a confirmação do job, a próxima tentativa encontra o recibo e preserva a projeção original.

## Executar e operar

- Rode `npm run build` e `npm run db:migrate` antes de iniciar o worker. A migração base usa DDL transacional e lock para serializar execuções concorrentes. Para evoluir o schema, acrescente uma migração versionada e teste a atualização com dados existentes.
- A API mantém readiness de ingestão baseada em Redis. A leitura de pedidos responde `503` quando o Postgres falha. Falhas transitórias de escrita usam os retries do BullMQ.
- O Postgres guarda o fingerprint e os campos projetados. Os recibos permanecem enquanto o efeito precisar de proteção contra replay. Dimensione a tabela pelo volume acumulado e planeje backup e restauração do Postgres junto à política de replay do Redis antes de operar com dados reais.
- Em produção, use `DATABASE_URL` com `sslmode=verify-full`, rede restrita, credenciais separadas para migração, leitura e escrita e criptografia do armazenamento no ambiente.

## Transactional Outbox

O publicador roda no processo do worker e lê os registros confirmados pelo Postgres. Ele envia `order.projected` v1 para a fila BullMQ `order-events` e registra `published_at` depois que o Redis confirma o envio. O envelope inclui um `eventId` próprio, `occurredAt` e um `payload` com `orderId`, `totalCents` e `sourceEventId`. Pedidos já projetados antes da migração continuam consultáveis e só novas projeções geram eventos.

Réplicas reservam registros pendentes com `FOR UPDATE SKIP LOCKED`. A reserva expira em 30 segundos e a chamada ao Redis fica fora da transação. Em caso de erro, o publicador registra `outbox.publish.retry` e agenda nova tentativa após cinco segundos. Se o Redis receber o evento antes de uma queda do publicador, a próxima tentativa usa o mesmo `eventId` como `jobId`. O BullMQ deduplica enquanto o job existir. Consumidores devem usar o `eventId` para idempotência e tolerar reentregas e mudanças de ordem.

Réplicas que compartilham o mesmo banco Postgres devem publicar no mesmo Redis e banco lógico. Para testar outro destino Redis, isole também o banco Postgres para que o publicador da aplicação não reserve os registros da outbox do teste.

Para conferir um envio, consulte `event_outbox` pelo `source_event_id` retornado no `POST /events`. `published_at` registra a confirmação do Redis. A fila `order-events` fica disponível para consumidores downstream e acumula jobs pendentes até que sejam consumidos. Em produção, monitore a idade dos registros pendentes, a profundidade da fila e o volume de registros publicados no Postgres. A confirmação tem os limites de durabilidade do Redis descritos na documentação da fila. [Fila e workers](queue-and-workers.md)

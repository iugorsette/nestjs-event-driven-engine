# Persistência

O worker grava um recibo para cada evento processado em `processed_events`. Para `order.created` versão 1, a mesma transação grava uma linha em `order_projection`. A API consulta essa projeção por chave primária em `GET /orders/:orderId` com a credencial de produtor.

O payload de `order.created` exige `orderId` com 1 a 128 letras ASCII, dígitos, hífens ou underscores, e `totalCents` como inteiro seguro não negativo. A projeção expõe `orderId`, `eventId`, `totalCents` e `occurredAt`. Outros tipos continuam aceitos e geram somente um recibo de processamento. Um `order.created` inválido ou um segundo evento tentando criar o mesmo pedido gera falha permanente, com rollback do recibo.

Em uma reentrega, a restrição única de `event_id` serializa a disputa entre workers. O fingerprint permite confirmar que o conteúdo corresponde ao original antes de concluir sem reaplicar o efeito. Um fingerprint divergente gera falha permanente. Se o worker morrer entre o commit e a confirmação do job, a próxima tentativa encontra o recibo e preserva a projeção original.

## Executar e operar

- Rode `npm run build` e `npm run db:migrate` antes de iniciar o worker. A migração base usa DDL transacional e lock para serializar execuções concorrentes. Para evoluir o schema, acrescente uma migração versionada e teste a atualização com dados existentes.
- A API mantém readiness de ingestão baseada em Redis. A leitura de pedidos responde `503` quando o Postgres falha. Falhas transitórias de escrita usam os retries do BullMQ.
- O Postgres guarda o fingerprint e os campos projetados. Os recibos permanecem enquanto o efeito precisar de proteção contra replay. Dimensione a tabela pelo volume acumulado e planeje backup e restauração do Postgres junto à política de replay do Redis antes de operar com dados reais.
- Em produção, use `DATABASE_URL` com `sslmode=verify-full`, rede restrita, credenciais separadas para migração, leitura e escrita e criptografia do armazenamento no ambiente.

O produtor publica no Redis e o worker grava no Postgres depois. A atomicidade cobre o recibo e a projeção na transação do worker. Uma futura publicação derivada dessa transação deve avaliar outbox.

# Ensaio de recuperação

O ensaio verifica a recuperação de eventos aceitos quando um worker é encerrado abruptamente. Depois que a fila volta a concluir os jobs, ele cria um backup lógico do Postgres, restaura em outro banco e verifica se a cópia mantém a idempotência em um replay.

## Executar

Com Docker local e as dependências instaladas, execute:

```bash
npm run build
npm run drill:recovery
```

O processo inicia sua própria API, seus workers e contêineres descartáveis de Redis 7.4 e Postgres 17. Os endereços publicados usam portas efêmeras em loopback. O script usa credenciais de teste e encerra os processos e contêineres que criou. O backup permanece no contêiner descartável durante o ensaio.

## Verificações

1. Publicar e concluir um pedido de referência.
2. Bloquear temporariamente a tabela de projeção e publicar três novos pedidos. Verificar três respostas `202`, três jobs ativos e três sessões esperando a escrita no Postgres. Encerrar o worker com `SIGKILL`.
3. Publicar outro pedido com o worker fora do ar. Verificar que ele recebeu `202` e entrou em espera. Consultar o Postgres e confirmar que só o pedido de referência foi persistido até esse ponto.
4. Iniciar um novo worker. Medir o tempo desde o encerramento até os cinco jobs estarem concluídos. Confirmar que os três jobs ativos foram iniciados uma segunda vez e que cada evento gerou um pedido e um recibo.
5. Aguardar a publicação dos cinco eventos de saída, encerrar o worker e gravar um novo pedido pelo processador para incluir no backup um evento da outbox ainda pendente.
6. Gerar o arquivo com `pg_dump -Fc`. Criar outro banco no Postgres descartável e aplicar o arquivo com `pg_restore --single-transaction --no-owner --no-acl`. Comparar as linhas da projeção, dos recibos e da outbox com a origem. [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) · [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)
7. Apontar um worker para o banco restaurado. Remover da fila apenas o job de referência do ensaio e reenviar seu envelope original. Verificar que a projeção e o timestamp original do recibo permanecem iguais e que o evento pendente chega à fila `order-events` com o ID e o conteúdo originais.

O BullMQ recupera jobs ativos após expirar o lock do worker e passar pela checagem de jobs stalled. O tempo depende da configuração do lock, da cadência da checagem e do momento em que outro worker fica disponível. [Recuperação de jobs stalled](https://docs.bullmq.io/guide/workers/stalled-jobs)

## Escopo da evidência

O cenário combina queda do processo consumidor com restauração lógica de um conjunto pequeno de dados. O Redis permanece ativo durante a queda. O tempo de restauração inclui criar o banco de destino, aplicar o dump e comparar as tabelas. A suíte ponta a ponta cobre separadamente uma falha simulada após o commit e antes da confirmação do job.

Para definir objetivos de perda e recuperação em produção, valide queda ou failover do Redis, restauração do Postgres em outra instância e recuperação com o volume esperado. O replay depende de preservar os envelopes e IDs originais e de manter os recibos compatíveis com o ponto restaurado.

## Resultados em Docker local

Em 3 de dezembro de 2026, o ensaio retomou três jobs ativos após o encerramento abrupto do worker em 60,4 segundos. O restore preservou seis projeções, seis recibos e seis registros da outbox. Após o restore, o publicador enviou o registro pendente para `order-events` com o mesmo ID.

Em um segundo cenário, após o teste de carga com 24.000 pedidos, o worker ficou pausado enquanto a API aceitou mais 150 eventos. O Redis recebeu `SIGKILL` e voltou com o mesmo volume AOF. A readiness retornou `503` durante a interrupção e voltou a `200` em 2,13 segundos, incluindo o tempo dos comandos do Compose. Os 150 jobs ainda estavam na fila após o reinício. Essa medição cobre um reinício local e uma única janela de gravação.

Depois que os 24.150 pedidos concluíram, um dump de 4,30 MB foi restaurado em outro contêiner PostgreSQL. As contagens e os checksums das linhas ordenadas coincidiram para `order_projection`, `processed_events` e `event_outbox`. O dump levou 1,40 segundo e a aplicação do arquivo levou 0,46 segundo, após o contêiner de destino estar pronto. [Teste de carga](benchmark.md#carga-em-docker-com-pausa-do-worker)

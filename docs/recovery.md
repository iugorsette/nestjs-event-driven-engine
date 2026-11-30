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
5. Gerar o arquivo com `pg_dump -Fc`. Criar outro banco no Postgres descartável e aplicar o arquivo com `pg_restore --single-transaction --no-owner --no-acl`. Comparar as linhas da projeção e dos recibos com a origem. [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) · [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)
6. Apontar um worker para o banco restaurado. Remover da fila apenas o job de referência do ensaio e reenviar seu envelope original. Verificar que a projeção e o timestamp original do recibo permanecem iguais.

O BullMQ recupera jobs ativos após expirar o lock do worker e passar pela checagem de jobs stalled. O tempo depende da configuração do lock, da cadência da checagem e do momento em que outro worker fica disponível. [Recuperação de jobs stalled](https://docs.bullmq.io/guide/workers/stalled-jobs)

## Escopo da evidência

O cenário combina queda do processo consumidor com restauração lógica de um conjunto pequeno de dados. O Redis permanece ativo durante a queda. O tempo de restauração inclui criar o banco de destino, aplicar o dump e comparar as tabelas. A suíte ponta a ponta cobre separadamente uma falha simulada após o commit e antes da confirmação do job.

Para definir objetivos de perda e recuperação em produção, valide queda ou failover do Redis, restauração do Postgres em outra instância e recuperação com o volume esperado. O replay depende de preservar os envelopes e IDs originais e de manter os recibos compatíveis com o ponto restaurado.

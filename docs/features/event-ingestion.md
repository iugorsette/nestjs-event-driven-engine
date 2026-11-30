# Ingestão de eventos

**Estado: contrato, adapter BullMQ, worker e `POST /events` implementados.** A rota exige chave de produtor, aplica limite distribuído por IP e só responde `202` depois da confirmação do job no Redis. O worker projeta `order.created` versão 1 em Postgres.

## Objetivo

Receber eventos de produtores autenticados, validar o envelope e encaminhá-los à fila para processamento assíncrono.

## Envelope inicial

O envelope aceito pelo DTO contém:

| Campo | Regra |
| --- | --- |
| `eventId` | UUID v4 estável para identificar o evento. |
| `eventType` | Nome de até 128 caracteres, em minúsculas, como `order.created`. |
| `schemaVersion` | Inteiro a partir de 1. |
| `occurredAt` | Timestamp ISO 8601 estrito com timezone explícito. |
| `payload` | Objeto JSON definido pelo schema do tipo de evento. |

Exemplo válido:

```json
{
  "eventId": "5fd55d2a-4506-4cd5-9314-2f0a00a43167",
  "eventType": "order.created",
  "schemaVersion": 1,
  "occurredAt": "2026-11-17T12:30:00Z",
  "payload": {
    "orderId": "ord-123",
    "totalCents": 4200
  }
}
```

Campos desconhecidos são rejeitados pela `ValidationPipe` global. A rota autentica o produtor pelo header `Authorization: Bearer <INGEST_API_KEY>`; a identidade do produtor/tenant não é aceita no payload. A chave deve ter de 32 a 256 caracteres imprimíveis; em produção ela é obrigatória e deve vir de um secret manager. `INGEST_API_KEY_PREVIOUS` permite aceitar a chave anterior durante uma rotação gradual.

Gere uma chave de desenvolvimento com `openssl rand -hex 32` e configure `INGEST_API_KEY` no `.env` local. Para o exemplo `curl`, exporte a mesma chave no terminal como `INGEST_API_KEY`. Nunca use uma chave real no `.env.example`, README, logs ou Git.

Para rotacionar sem interromper produtores: publique a nova chave em `INGEST_API_KEY` e mantenha a chave atual em `INGEST_API_KEY_PREVIOUS`; atualize os produtores para a nova chave; após confirmar a migração, remova `INGEST_API_KEY_PREVIOUS` e atualize todas as réplicas. O guard compara todas as chaves configuradas em tempo constante. A sobreposição é global e temporária; ainda não há identidade ou revogação individual por produtor.

## Semântica de aceitação

- `202 Accepted` só depois de a fila confirmar a publicação.
- Erro de validação deve identificar o campo sem ecoar segredos ou payloads sensíveis.
- `eventId` é a identidade estável de idempotência; não será necessário um segundo header `Idempotency-Key` no contrato inicial.
- Reenvio do mesmo `eventId` com o mesmo envelope é duplicata e deve devolver a confirmação original sem publicar de novo.
- Reenvio do mesmo `eventId` com conteúdo diferente é conflito HTTP `409` e não deve publicar.
- Indisponibilidade da fila deverá retornar erro retryable (`503`) e nunca confirmação de aceitação.
- O limite padrão é de 30 requisições por IP em 60 segundos, seguido de bloqueio de 60 segundos (`429`). Configure `INGEST_RATE_LIMIT_PER_MINUTE` para ajustar a cota. Falha do Redis de rate limit retorna `503`.
- O storage usa janela fixa atômica em Lua e armazena no Redis apenas um hash do tracker, sem o IP em texto claro. A janela fixa pode permitir rajadas na borda entre janelas; revisar a estratégia com tráfego medido.
- Requisições repetidas idênticas devolvem `202` sem criar outro job; `eventId` repetido com conteúdo diferente devolve `409`.

## Decisões em aberto

- O limite atual é 256 KiB para o corpo JSON completo; o teste confirma o limite exato e uma requisição maior.
- Identidade e quotas individuais por produtor, ou rotação independente por produtor além da sobreposição global de duas chaves.
- Retenção e compatibilidade de versões do schema.

O caso de uso chama a porta de admissão com o evento e seu fingerprint. O adapter BullMQ usa `eventId` como `jobId` e confere o fingerprint do job persistido após a publicação para tratar IDs repetidos e concorrentes. O controlador mapeia indisponibilidade da fila para `503` e conflito de identidade para `409`.

O `202` confirma a publicação no Redis. A configuração local usa AOF `everysec`, com perda de até aproximadamente um segundo em uma falha abrupta típica. A deduplicação HTTP dura enquanto o job existir. Jobs concluídos podem ser removidos após 7 dias e falhos após 30 dias. O Postgres continua protegendo efeitos já processados após o expurgo do job.

## Critérios de conclusão

- [x] DTO estrito e limite inicial de corpo publicados e cobertos por testes.
- [x] Semântica de idempotência definida; fingerprint SHA-256 canônico implementado como primitiva pura.
- [x] Caso de uso e porta de admissão desacoplados do broker.
- [x] Adapter BullMQ com job ID determinístico e comparação de fingerprint.
- [x] Resposta HTTP vinculada à confirmação da fila.
- [x] Autenticação Bearer de produtor e rate limit Redis compartilhado.
- [x] Cobertura HTTP de autenticação, limite `429`, duplicatas, conflito e indisponibilidade da fila.
- [x] Integração com Redis real para confirmar publicação, deduplicação, conflito e resposta `429`.
- [x] Logs HTTP e de processamento sem conteúdo do evento ou credencial.

## Exemplo local

Configure `INGEST_API_KEY`, aplique a migração e inicie Redis, Postgres, API e worker. Em seguida, envie um evento com IDs inéditos:

```bash
curl -i http://localhost:3000/events \
  -H "Authorization: Bearer $INGEST_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"eventId":"5fd55d2a-4506-4cd5-9314-2f0a00a43167","eventType":"order.created","schemaVersion":1,"occurredAt":"2026-11-17T12:30:00Z","payload":{"orderId":"ord-123","totalCents":4200}}'
```

Uma publicação confirmada responde `202` com `{"eventId":"…","status":"accepted"}`. Consulte `GET /orders/ord-123` com a mesma credencial depois que o worker concluir a projeção.

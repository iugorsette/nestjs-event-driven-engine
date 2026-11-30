# Testes e validação local

## Executar

```bash
npm test
npm run build
npm run lint
```

`npm test` usa o test runner que já vem com Node.js e compila os arquivos TypeScript de teste para `dist-test/`, pasta ignorada pelo Git. Não é necessário instalar um framework de testes separado.

## Cobertura atual

- Configuração: valores padrão, ambiente inválido, limites da porta e origens CORS fora do formato permitido.
- Validação de DTO: transformação para a classe, rejeição de campos não permitidos e tipos inválidos.
- Contrato de eventos: envelope válido, campos desconhecidos, versão e timestamp inválidos, fingerprint, duplicatas/conflitos e resultado do caso de uso.
- Adapter BullMQ: job ID determinístico, colisão concorrente, fingerprint conflitante e falha de Redis.
- Rota `POST /events` com storage fake: aceitação, duplicata, conflito `409`, chave ausente/inválida, campo extra, fila indisponível (`503`), storage do limitador indisponível (`503`) e limite excedido (`429`).
- Autenticação sobreposta com chave atual/anterior, tracking de IPs distintos encaminhados por proxy explicitamente confiável e rejeição de `X-Forwarded-For` sem proxy confiável; configuração rejeita CIDRs inválidos ou universais.
- Aplicação HTTP real: resposta de `/health`, UUID de requisição e cabeçalhos Helmet.
- Health probes: liveness permanece `200` quando o fake de dependência falha; readiness retorna `503`; a integração com Redis real valida readiness `200`.
- Métricas: labels HTTP normalizadas, decisões de admissão, profundidade da fila, falha de coleta sem vazar detalhes internos e proteção do endpoint com Bearer token.
- Limite de corpo JSON: exatamente 256 KiB é parseado; corpos maiores recebem `413 Payload Too Large`.

Os testes HTTP sobem a aplicação em uma porta efêmera local. Em ambientes isolados, a execução precisa permitir bind de loopback.

O adapter usa um fake na suíte padrão para manter `npm test` independente de infraestrutura. A suíte de integração usa Redis real para confirmar uma requisição HTTP na fila, duplicata, conflito e `429` com `Retry-After`, além de testar incrementos concorrentes, expiração de janela e fail-closed do storage quando Redis cai depois do startup.

Para executá-la, suba o Redis local e rode `npm run test:redis`.

```bash
docker compose up -d redis
npm run test:redis
docker compose down
```

A suíte ponta a ponta sobe o `AppModule` e o módulo real do worker e usa Postgres e Redis. Ela exercita a leitura autenticada da projeção, falhas antes e depois do commit, os scrapes autenticados, correlação em retries, jobs antigos, rollback, redrive e reenvio após remoção do job. Os testes de latência verificam o timestamp original, a contagem única em replay e o descarte de timestamps no futuro. Use serviços locais dedicados ao teste.

```bash
docker compose up -d --wait
npm run build
npm run db:migrate
npm run test:e2e
```

O GitHub Actions roda lint, build e as três suítes em pushes e pull requests.

O teste ponta a ponta usa um exportador OpenTelemetry em memória para conferir os pais dos spans no fluxo HTTP → BullMQ → worker, incluindo retries. Ele verifica que um `traceparent` recebido do cliente fica fora da cadeia interna.

## Limites conhecidos

Os testes HTTP abrem a aplicação em uma porta efêmera de loopback; em ambientes isolados, a execução precisa permitir bind local. A suíte de integração requer também o Redis do Compose. A falha do storage do limitador é coberta em HTTP por um fake determinístico; ainda falta reproduzir indisponibilidade real do Redis nesse cenário.

Os testes simulam um proxy local confiável. A topologia de produção ainda precisa definir os CIDRs e a sanitização de headers. O [benchmark](benchmark.md) mede throughput com um processo de API e um de worker.

O script Lua é copiado para `dist` pelo Nest CLI. A integração valida limite `429`, `Retry-After`, incremento concorrente, expiração da janela e fail-closed após perda do Redis. Build e lint sozinhos não validam a semântica do script.

# Roadmap

As etapas são incrementais. Cada uma deve resultar em código, documentação, validação adequada e um commit pequeno. Itens futuros são propostas com requisitos a fechar; não descrevem funcionalidades já disponíveis.

## 1. Base HTTP — concluída

- NestJS e TypeScript com build, lint e estrutura mínima.
- `GET /health`, Helmet, HPP, validação global estrita e CORS configurável.

## 2. Configuração e qualidade — concluída

- Validação de ambiente e carregamento de `.env` — implementado.
- Logs JSON e correlação por requisição — implementado.
- Testes de configuração, DTO validation, bootstrap, endpoint de health, request ID e headers — implementado.
- [x] Separar liveness e readiness depois que Redis se tornou dependência obrigatória da API.

## 3. Contrato de ingestão — em andamento

- [x] Definir envelope versionado, DTO estrito e limite inicial de corpo.
- [x] Validar o limite no ponto exato de 256 KiB e acima dele.
- [x] Definir `eventId` como identidade de idempotência e conflito para envelope diferente.
- [x] Criar caso de uso e porta de admissão sem dependência do broker.
- [x] Reter jobs concluídos por 7 dias e falhos por 30 dias, com expurgo manual para filas ociosas.
- [ ] Revisar o RPO Redis antes de prometer a aceitação como sem perda.
- [x] Publicar somente após confirmação da fila; retornar `202`, `409` para conflito e `503` quando fila indisponível.
- [x] Expor `POST /events` com DTO estrito e autenticação Bearer.
- [x] Cobrir respostas HTTP de validação, duplicata, conflito, autenticação e indisponibilidade da fila.

## 4. Proteção de tráfego — em andamento

- [x] Exigir uma chave de produtor com comparação em tempo constante; torná-la obrigatória na inicialização da API em produção.
- [x] Aplicar limite por IP à rota de ingestão (30 chamadas/60s e bloqueio por 60s) usando storage Redis compartilhado e resposta `429`.
- [x] Falhar fechado com `503` se o storage Redis do rate limit estiver indisponível.
- [x] Cobrir o `429` HTTP, o fail-closed do limiter e o fluxo Redis real de ingestão em integração.
- [x] Testar expiração da janela, concorrência e fail-closed do script Lua contra Redis real.
- [x] Configurar confiança em IP/CIDRs explícitos de proxy e cobrir `X-Forwarded-For` no teste HTTP.
- [x] Aceitar chave anterior e atual em paralelo para rotação gradual, com comparação em tempo constante.
- [ ] Definir CIDRs exatos e confirmar a política de cabeçalhos na topologia de produção antes de publicar um deploy.

## 5. Fila e workers — em andamento

- [x] Adicionar adapter BullMQ, fila Redis local com AOF e ID de job determinístico.
- [x] Implementar consumidor NestJS em processo separado, validar novamente os jobs, configurar concorrência por processo, retries com backoff/jitter e shutdown gracioso.
- [x] Processar `order.created` com projeção Postgres, recibo idempotente e leitura HTTP autenticada.
- [x] Implementar redrive auditável pelo conjunto `failed`, com distinção entre falhas permanentes e transitórias.
- [x] Documentar retenção, capacidade e RPO do Redis local. Medir duas configurações do worker com o processamento persistente.
- [x] Manter Redis e Postgres no Compose e instruções para executar API e worker localmente.
- [ ] Definir capacidade, RPO/RTO e limites de recuperação para a topologia real de produção.
- [ ] Projetar cancelamento cooperativo para futuros handlers com integrações externas.
- Após concluir workers e idempotência, documentar estratégia de deploy e escala em AWS (ECS) e GCP, incluindo serviços separados para API/consumidores, Redis gerenciado, autoscaling, observabilidade e trade-offs. Manter implantação cloud fora do escopo do portfólio enquanto houver custo recorrente sem necessidade demonstrativa.

## 6. Persistência — em andamento

- [x] Adotar Postgres para a projeção inicial, com migração e efeito idempotente na mesma transação.
- [ ] Definir backup, restauração e ciclo de retenção dos recibos conforme o domínio e os requisitos de replay.
- [ ] Avaliar outbox quando houver publicação derivada da transação do worker.

## 7. Observabilidade operacional — em andamento

- [x] Expor probes separados: liveness do processo e readiness da fila/Redis.
- [x] Expor métricas Prometheus protegidas por token para HTTP, decisões de admissão, profundidade atual da fila e runtime Node.js, com labels de cardinalidade controlada.
- [x] Expor métricas dos workers para tentativas, duração, retries, falhas e saturação. Documentar coleta por processo e profundidade e idade da fila compartilhada.
- [x] Propagar `requestId` da API aos logs do worker.
- [x] Correlacionar spans de ingestão, publicação BullMQ e tentativas do worker com OpenTelemetry e exportação OTLP opcional.
- [x] Entregar configuração local do Prometheus, alertas testados em CI e procedimentos iniciais de resposta.
- [x] Medir o tempo da publicação do job até o commit da projeção `order.created` e documentar o indicador no Prometheus.
- Calibrar objetivos de serviço com ensaios mais longos e medir o resultado de todos os eventos aceitos.
- Integrar o SDK NestJS Observe: chave de desenvolvimento separada, módulo e hook de instrumentação, shutdown hooks, verificação de telemetria local e decisões registradas de privacidade/redaction.

## 8. Endurecimento e publicação — planejado

- Rever limites HTTP, timeouts, CORS, proxy, dependências e gestão de segredos.
- [x] Automatizar lint, build e testes com Redis e Postgres no GitHub Actions.
- [ ] Automatizar verificações de segurança.
- Documentar implantação, operação, recuperação e limites conhecidos.
- Completar o desenho de produção em nuvem após fechar requisitos de RPO/RTO, retenção, capacidade, segurança e orçamento; não provisionar recursos pagos como requisito para concluir o portfólio.

## 9. Localização da documentação — última etapa

- Migrar a documentação principal para inglês, incluindo README, arquitetura, segurança, testes e guias de features.
- Manter a versão em português brasileiro em `docs/pt-BR/`, com links entre os idiomas.
- Atualizar as duas versões juntas quando decisões ou funcionalidades mudarem; manter essa etapa para depois da implementação e revisão das etapas anteriores.

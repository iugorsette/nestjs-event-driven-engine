# Segurança

Este documento distingue controles já configurados de controles planejados. Configurar uma biblioteca não prova, por si só, que o serviço está pronto para produção; as proteções precisam ser verificadas com os endpoints, proxies e infraestrutura reais.

## Controles implementados

| Controle | Estado | O que faz hoje | Limite atual |
| --- | --- | --- | --- |
| Helmet | Implementado | Aplica cabeçalhos HTTP de segurança padrão do Helmet. | A política deve ser revisada quando houver frontend, CSP ou uso de recursos externos. |
| HPP | Implementado | Normaliza parâmetros HTTP duplicados conforme o middleware `hpp`. | O comportamento de parâmetros repetidos deve ser coberto quando filtros de eventos existirem. |
| ValidationPipe | Implementado globalmente | Transforma DTOs e rejeita propriedades desconhecidas; o `POST /events` e seus testes exercitam esse fluxo. | Novos endpoints precisam declarar DTOs e manter allowlists estritas. |
| CORS | Implementado por allowlist | Aceita somente as origens configuradas em `CORS_ORIGINS`; lista vazia desativa CORS. | CORS é uma política de navegador, não autenticação nem proteção contra chamadas diretas à API. |
| Configuração | Implementado | Valida ambiente, porta, CORS, CIDRs, conexões e chaves. Em produção exige Redis via `rediss://`, Postgres com `sslmode=verify-full` e chave atual na API. | Armazene segredos fora do Git. |
| Limite de corpo | Implementado | O parser JSON rejeita corpos maiores que 256 KiB com `413`. | O limite ainda é constante de código; revisar com payloads reais antes de produção. |
| Redis | Implementado localmente | Compose usa volume, AOF, `appendfsync everysec` e `noeviction`. | O perfil local admite cerca de 1 s de perda abrupta e tem teto de memória de 512 MiB. |
| Logs | Implementado | Gera ID no servidor e evita registrar URL, query, headers e corpo nos eventos HTTP. | Logs de aplicação futuros devem continuar removendo tokens, payloads sensíveis e dados pessoais. |
| Autenticação de produtor | Implementado | `POST /events` e `GET /orders/:orderId` exigem chave Bearer comparada em tempo constante, com suporte à chave anterior para rotação gradual. | A credencial é compartilhada. Acesso e revogação individuais dependem de uma política por produtor. |
| Rate limiting | Implementado | O limite de ingestão é configurável e tem padrão de 30 chamadas por minuto por IP. Uma falha no storage Redis produz `503`. O Express usa IP encaminhado apenas de proxies confiáveis. | Configure `TRUSTED_PROXY_CIDRS` com os proxies reais e valide o caminho de rede até a API. |
| Health probes | Implementado | Liveness verifica o processo. Readiness da ingestão consulta Redis pela fila e pelo rate limiter. | A capacidade do worker e do Postgres deve ser monitorada separadamente. |
| Persistência | Implementado | A projeção em Postgres usa consultas parametrizadas e grava o efeito junto com o recibo de idempotência. | Separe credenciais de leitura, escrita e migração na implantação. |
| Recuperação de jobs | Implementado | Jobs terminais ficam disponíveis para investigação e redrive com justificativa registrada. A deduplicação por fila segue a retenção e os recibos persistidos protegem o replay. | Guarde o registro operacional se a auditoria precisar superar a retenção do job. |
| Observabilidade | Implementado | Scrapes Prometheus exigem Bearer, há regras de alerta testadas e o tracing OTLP é opcional. | Restrinja a coleta a rede privada e configure entrega de alertas e destino OTLP na topologia escolhida. |
| Dependências | Implementado | A CI executa `npm audit` e falha com alertas de severidade alta ou crítica. | A auditoria usa os avisos conhecidos pelo registro npm. |

## Pendências de produção

- Autorização multi-tenant, credenciais individuais e rotação independente por produtor.
- Política de retenção e backup dos recibos dimensionada ao volume e à janela de replay.
- Revisão dos limites, timeouts e cabeçalhos na borda escolhida.

## Regras para as próximas etapas

1. Validar dados na borda com DTOs allowlist e limites explícitos de tamanho e formato.
2. Não concatenar entrada do usuário em SQL, filtros NoSQL, comandos ou nomes de filas; usar APIs parametrizadas e mapeamentos permitidos.
3. Definir os CIDRs reais em `TRUSTED_PROXY_CIDRS` e confirmar que a borda remove `X-Forwarded-For` fornecido pelo cliente. O padrão sem CIDRs confiáveis usa o IP do socket.
4. Para rotação gradual, publicar a chave nova como `INGEST_API_KEY` e a atual como `INGEST_API_KEY_PREVIOUS`; atualizar produtores e, após a migração, remover a chave anterior e reiniciar/atualizar todas as réplicas.
5. O rate limit da ingestão falha fechado e devolve `503` se Redis estiver indisponível; validar esse trade-off com requisitos operacionais e alertas.
6. Não registrar conteúdo de evento por padrão. Redação de campos deve ocorrer antes de logs e traces.
7. Usar TLS na borda, segredos fora do Git e permissões mínimas para Redis e banco.
8. Tratar retries como redelivery possível e desenhar operações dos workers como idempotentes.

## Revisão de produção

Antes de chamar o serviço de pronto para produção, documentar limites, timeouts, proxy confiável, política de autenticação, configuração de Redis/banco, atualização de dependências, alertas e resposta a incidentes. Nenhum desses itens deve ser presumido como coberto pelos middlewares atuais.

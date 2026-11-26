# Segurança

Este documento distingue controles já configurados de controles planejados. Configurar uma biblioteca não prova, por si só, que o serviço está pronto para produção; as proteções precisam ser verificadas com os endpoints, proxies e infraestrutura reais.

## Controles implementados

| Controle | Estado | O que faz hoje | Limite atual |
| --- | --- | --- | --- |
| Helmet | Implementado | Aplica cabeçalhos HTTP de segurança padrão do Helmet. | A política deve ser revisada quando houver frontend, CSP ou uso de recursos externos. |
| HPP | Implementado | Normaliza parâmetros HTTP duplicados conforme o middleware `hpp`. | O comportamento de parâmetros repetidos deve ser coberto quando filtros de eventos existirem. |
| ValidationPipe | Implementado globalmente | Transforma DTOs e rejeita propriedades desconhecidas; o `POST /events` e seus testes exercitam esse fluxo. | Novos endpoints precisam declarar DTOs e manter allowlists estritas. |
| CORS | Implementado por allowlist | Aceita somente as origens configuradas em `CORS_ORIGINS`; lista vazia desativa CORS. | CORS é uma política de navegador, não autenticação nem proteção contra chamadas diretas à API. |
| Configuração | Implementado | Rejeita ambiente, porta, origens CORS, CIDRs de proxy, URL Redis e formato das chaves de ingestão inválidos; exige `rediss://` para Redis em produção e chave atual para a API em produção. | Senhas Redis e chaves de produtor devem ficar em secret manager; não colocar credenciais em `.env` versionado. |
| Limite de corpo | Implementado | O parser JSON rejeita corpos maiores que 256 KiB com `413`. | O limite ainda é constante de código; revisar com payloads reais antes de produção. |
| Redis | Implementado localmente | Compose usa volume, AOF, `appendfsync everysec` e `noeviction`. | O perfil local admite cerca de 1 s de perda abrupta e tem teto de memória de 512 MiB. |
| Logs | Implementado | Gera ID no servidor e evita registrar URL, query, headers e corpo nos eventos HTTP. | Logs de aplicação futuros devem continuar removendo tokens, payloads sensíveis e dados pessoais. |
| Autenticação de ingestão | Implementado | `POST /events` exige chave Bearer comparada em tempo constante; aceita a chave atual e, opcionalmente, a anterior para rotação gradual. | Chave compartilhada não oferece identidade por produtor ou revogação individual; guarde ambas em secret manager durante a rotação. |
| Rate limiting | Implementado | `@nestjs/throttler` usa storage Redis compartilhado, com 30 chamadas por minuto por IP e fail-closed (`503`) se o Redis falhar. Express usa IP encaminhado somente quando o proxy de origem pertence a `TRUSTED_PROXY_CIDRS`. | Configure apenas os proxies reais e impeça acesso que contorne o proxy de borda; o limite usa janela fixa. |
| Health probes | Implementado | Liveness não consulta dependências; readiness verifica Redis pela fila e pelo storage de rate limit. | Readiness não confirma worker ativo ou persistência de efeitos de negócio. |

## Ainda não implementado

- Autorização multi-tenant, credenciais individuais e rotação independente por produtor.
- Política operacional completa de redelivery/DLQ e retenção de idempotência.
- Persistência ou consultas SQL/NoSQL. Não há sanitização de consulta a implementar até a escolha de um armazenamento.
- Métricas dos workers, tracing distribuído e alertas operacionais. O endpoint Prometheus da API é protegido por token opcional e fica desabilitado quando o token não está configurado.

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

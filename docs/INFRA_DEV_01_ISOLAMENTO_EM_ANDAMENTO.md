# INFRA-DEV-01 — Isolamento: evidências preliminares e bloqueios

**Este é o diagnóstico histórico.** A implementação posterior, testes concretos e procedimento consolidado estão em [INFRA_DEV_01_MANUTENCAO.md](INFRA_DEV_01_MANUTENCAO.md). As listas de itens não implementados abaixo representam o estágio anterior, não o estado atual.

## Controle implementado localmente em 06/12/2026

`core/security/maintenance.ts` adiciona manutenção central desativada por padrão. Em modo ativo exige DEV/sandbox e as onze flags de workers/checkout explicitamente false; a validação ocorre no bootstrap antes de criar módulos e novamente na configuração HTTP. Rotas são negadas por padrão com 503 e Retry-After, incluindo GETs de OAuth e webhooks; somente GET health/live/ready passa. Não reconhece evento descartado como recebido. Build API, 463 testes offline (incluindo três novos cenários de manutenção) e check-env-docs aprovados. Código apenas no worktree: sem commit, push, CI nova ou instalação remota. Não ativar oficialmente: receptor durável, rede, drenagem, barreira Cloud e simulação completa ainda não implementados. SSH reconfirmado em 06/12/2026 04:03 UTC.

Estado: **NO-GO para janela**. Documento de trabalho, sem proteção implantada ou comprovação de replay. Revisão pontual em 06/12/2026; não repetir o ensaio de restauração. PR #63 continua Draft no HEAD `79f97ea69390bcde2fede5ebf1e94e29dd0c2ed7`.

## Caminhos e limitações identificados

| Caminho | Evidência no código | Consequência na janela |
| --- | --- | --- |
| Mercado Pago webhook | `payment-webhooks.controller.ts` chama `ingestMercadoPagoWebhook`; `pix-payments.service.ts` registra observação no banco e, para cobrança identificada, obtém token e consulta o provedor. | Não usar o banco Cloud bloqueado como fila de contingência; capturar duravelmente antes de confirmar recebimento ou ter retry comprovado para o tópico específico. |
| 99Food webhook | `integrations-webhook.controller.ts` chama `processParsedWebhookEvent`; este pode buscar detalhes do pedido externamente antes de `processInboundEvent`. Callback de autorização também é processado separadamente. | Impedir processamento externo sem descartar o corpo e a identidade; replay precisa preservar assinatura, contexto e idempotência. Retry ainda não comprovado para este produto/contrato. |
| Operações manuais Pix | `pix-payments.controller.ts` expõe criação, estorno e sincronização; existem consultas e ações adicionais nas integrações de pagamento. | Flags de workers não bloqueiam requisições manuais ou OAuth; requer bloqueio central com testes positivos e negativos e proteção de saída separada. |
| Workers | `integrations-sync.worker.ts` respeita `INTEGRATIONS_WORKER_ENABLED=false`; `food99-financial-sync.worker.ts` consulta a política financeira; timer de `release-report.service.ts` inicia, mas `recover` retorna com `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=false`. | Aplicar matriz completa no processo de janela e comprovar drenagem; não presumir bloqueio de todos os caminhos por estas flags. |

O Mercado Pago documenta tentativas de reentrega para notificações normais, mas também identifica tópicos com regras diferentes, incluindo alerta de fraude que pode ser perdido. Isso impede tratar um `503` genérico como garantia universal. Fontes: [notificações](https://www.mercadopago.com.br/developers/en/docs/checkout-pro-preferences/payment-notifications), [exceções de alertas](https://www.mercadopago.com.br/developers/en/docs/checkout-api-orders/optional-notifications). A documentação de 99Entrega não comprova a política do contrato 99Food desta integração.

## Barreira de escrita

Consulta somente leitura ao Cloud confirmou `current_user=postgres`, proprietário do banco, e `default_transaction_read_only=off`. Em `pg_stat_activity` foram observados `authenticator`/PostgREST, `pgbouncer`, `postgres`/mgmt-api e serviços com `supabase_admin`, incluindo `pg_cron` e exporter. O domínio das roles e acesso administrativo **não prova** que `default_transaction_read_only` bloqueie sessões existentes, roles privilegiadas, Auth, Storage, jobs e conexões diretas; também não comprova que chamadas externas de provedores foram suspensas.

Preparação necessária: inventariar API oficial e previews, processos Cloud e clientes diretos; selecionar uma barreira reversível compatível com o serviço gerenciado, fechar ou bloquear todas as sessões e novas conexões que possam escrever, e testá-la por canal e identidade em ambiente descartável ou por mecanismo equivalente sem alterar o Cloud oficial. No início da janela, bloquear e drenar escritores, testar negativamente Auth/REST/Storage, jobs, conexões existentes e novas, e somente então exportar; falha em qualquer canal cancela a transferência. A implementação concreta e os testes ainda não foram concluídos.

## Pendências para GO

1. Proteção de aplicação que cubra chamadas manuais, OAuth, webhooks e workers sem comprometer consultas locais; drenar operações em andamento.
2. Política de rede exclusiva da API, persistente em deployments e testada inclusive para redirects, IPs alternativos e DNS, com conectividade necessária preservada. Nenhuma regra global foi aplicada.
3. Captura durável ou reentrega comprovada por fornecedor/tópico, testes de falha, reinício, replay idempotente e reconciliação; retenção suficiente para a janela.
4. Barreira Cloud reversível e validada para todos os escritores e credenciais privilegiadas.
5. Testes isolados demonstrando ausência de chamadas reais e ausência de perda/duplicação. A confirmação de health do incremento anterior não cobre esses requisitos.

SSH temporário funcionou em 06/12/2026 03:56 UTC com validação de host e expira em 07/12/2026 00:00 UTC. Cloud permanece oficial; nenhum merge, cutover ou deploy definitivo foi executado.

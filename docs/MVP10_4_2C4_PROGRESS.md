# MVP-10.4 / Fase 2C.4 — diagnóstico e trabalho em andamento

Registro do diagnóstico e da implementação parcial inicial, preservado como contexto. O estado final e os resultados da continuação estão em [MVP10_4_2C4_REPORT.md](MVP10_4_2C4_REPORT.md). Não representa autorização de migration, deploy ou ativação da Financial API.

## Diagnóstico confirmado

Consulta agregada, REPEATABLE READ READ ONLY, no Supabase Cloud DEV `zuysaglsyixtxszmrlex` em 17/11/2026 às 05:33:13 UTC: 32 migrations, uma sessão completed com resultado partially_reconciled, 32 pedidos conciliados, 67 identificadores pendentes, 303 entradas com logical_entry_key e 96 sem chave. Todas as 96 possuem correspondência exata de tenant, store, provider, external_order_id, statement_id, component_type e amount_cents com uma entrada com chave. Nenhum confirmed_payout_cents ou settled_at preenchido.

O runtime grava as três representações de componentes por linha através de upsert_marketplace_settlement_entry_revision. Depois chama reconcile_external_order_financials, cuja implementação da #32 preserva o INSERT herdado da #31 com outra idempotency_hash, sem logical_entry_key. Os 96 registros coincidem com três componentes para 32 pedidos. Isso demonstra duas representações persistidas do mesmo componente nesse documento; não autoriza exclusão automática de registros históricos de outras fontes.

A busca no código atual identifica leituras de marketplace_settlement_entries no serviço de demonstrativos. A DRE operacional não soma diretamente essa tabela. O detalhe atual retorna ambas as representações e não possui regra canônica suficiente para uma soma monetária segura. Também usa select('*') no documento e limite fixo sem paginação.

## Alterações locais até aqui

- Contador visual prefere reconciledOrdersCount, preservando fallback importedOrdersCount para documentos anteriores.
- Campos ausentes passam a mostrar “Não informado”, em vez de zero artificial.
- Lista mostra pedidos pendentes e contadores de entradas novas/revisadas/já conhecidas.
- Estado de conciliação traduzido e comprovação bancária apresentada separadamente.
- STATUS_DO_PROJETO.md e ROADMAP.md atualizados com o gate 32/32 confirmado.

Ainda faltam detalhamento paginado, contrato compartilhado, regra canônica de leitura/persistência, recuperação automática de pedidos tardios e seus testes de aceitação. Nenhuma dessas entregas deve ser considerada concluída por este documento.

## Referência main-copy consultada somente para leitura

Repositório Gestor-Delivery-SaaS-PRO, branch main-copy: serviços food99-financial-auto-sync, client, token, sync-lock, reconciliation e contrato docs/contracts/99food-financial-reconciliation.md.

| Aspecto | Referência legada | Direção para PedeHub, ainda não implementada |
| --- | --- | --- |
| Autenticação | Token financeiro de aplicação em cache, separado do operacional, signIn | Exigir autorização financeira comprovada por conexão; nunca reutilizar credenciais legadas |
| Bills/settlements | getShopBillDetail/getShopBillWeek; paginação 200; janelas até 31 dias | Tratar endpoints e limites como hipóteses do legado até obter contrato oficial vigente |
| Agendamento | BullMQ/Redis; atividade de pedido coalescida; varredura periódica | Reutilizar infraestrutura durável do Hub, com tenant/store/provider/connection na identidade |
| Concorrência | Lease Redis NX/PX e liberação condicional ao proprietário | Exigir fencing também na persistência, não apenas exclusão temporária |
| Retry | Três tentativas e backoff exponencial | Falhas técnicas recuperáveis; autorização/shape inválido jamais convertidos em coleção vazia |
| Identidade | Bill por pedido/tipo/businessTs; settlement por weekPaymentId | IDs lossless e identidade oficial por evento; correlação nunca por valor ou proximidade temporal |
| Contabilidade | Bill não altera saldo; settlement tem posting separado e confirmação manual | Demonstrado, processado e bancário continuam fatos separados |

O contrato legado informa correlação dayPaymentId → weekPaymentId, ausência de fallback de conta, tratamento de drift após posting e transação serializável. Isso não comprova disponibilidade ou autorização desses contratos para a aplicação atual.

## Arquitetura proposta, sem ativação

Um comando financeiro deve transportar tenantId, storeId, provider, connectionId, trigger (manual/order_activity/scheduled), janela, cursor e identificador de execução. Uma chave durável por conexão e janela coalesce atividade; um worker com lease/fencing, checkpoints e retry limitado processa páginas. A autorização financeira deve ter estado e diagnóstico próprios, além da conexão operacional. O adapter oficial precisa ser injetável para testes simulados e permanecer indisponível sem contrato e permissão comprovados.

Eventos de API devem manter identidade, origem e payload auditável distintos de XLSX. A deduplicação entre fontes exige uma identidade oficial comprovada; igualdade de valor não basta. Uma projeção canônica deve selecionar representações sem destruir histórico, respeitar trust level e revisões A→B→A e impedir que somas usem simultaneamente entrada documental e materialização de conciliação. A recuperação tardia precisa ser durável e repetível, disparada pela importação e coberta pelo worker após restart; não pode depender de memória nem novo upload.

## Gate de acesso oficial

A pesquisa pública encontrou guias oficiais de faturas para operadores, mas não comprovou contrato técnico e autorização financeira da aplicação PedeHub. Fonte consultada: https://99app.com/99food/restaurantes/guias/faturas-financeiras-como-visualizar-e-baixar/ . Não há autorização comprovada para chamadas financeiras reais nesta fase.

Antes de ativar: contrato oficial versionado, requisitos de WhiteList/permissão, credenciais próprias da aplicação atual, autorização por loja, exemplos sanitizados, limites e paginação confirmados, modelo monetário/identidades homologados, testes simulados e de falhas, migration corretiva local validada e autorização explícita de aplicação/deploy. Nenhum job real foi criado ou ativado.

## Pendências de validação

Build/testes iniciados localmente; seus resultados finais precisam ser registrados. A suíte específica PostgreSQL/UI 32 associados + 67 pendentes ainda não foi executada para esta fase. Nenhum commit ou push foi feito para este trabalho parcial.

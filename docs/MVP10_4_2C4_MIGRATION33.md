# Migration #33 — leitura canônica e recuperação de demonstrativos

Arquivo: `20261117055214_mvp10_4_canonical_statement_financials.sql`. **Aplicada no DEV mediante autorização em 17/11/2026; 33 migrations aplicadas.** SHA-256: `A0A49F79F3D045EC310937250C329D25DD7C969147B3EE312191A747CDBF7F41`. Encerramento funcional e homologação manual do proprietário: [MVP10_4_ENCERRAMENTO.md](MVP10_4_ENCERRAMENTO.md). As condições de promoção abaixo foram registradas antes da execução autorizada; não reaplicar esta migration.

Auditoria 2C.4.1: a identificação da materialização passou a exigir a identidade determinística da RPC e o mesmo nível de confiança/fonte; registros independentes não são excluídos apenas por igualdade de contexto ou valor. Limites SQL NULL são rejeitados. Hash e evidências atuais em [MVP10_4_2C4_1_AUDIT.md](MVP10_4_2C4_1_AUDIT.md), que substitui o parecer do SQL anterior.

## Impacto

A #32 permanece aplicada. A #33 é necessária antes da publicação do novo runtime e detalhe HTTP. Não é executado backfill, DELETE ou UPDATE de dados financeiros históricos na aplicação da migration.

`marketplace_effective_settlement_entries` seleciona apenas entradas efetivas/verificadas e exclui dos totais a materialização sem chave de um componente já documentado por chave lógica no mesmo tenant, loja, provider, documento e pedido oficial, exclusivamente em documentos de confiança `user_uploaded_validated_layout`. Isso não elimina API/order-api independentes por igualdade de valor. O histórico bruto continua disponível no detalhe com `included_in_totals=false`.

O trigger de persistência evita que `reconcile_external_order_financials` volte a gravar essa segunda representação. A assinatura, validações de evidência e histórico de auditoria da RPC financeira são preservados. A #33 ajusta quatro comparações de precedência por meio de substituições exatas e verificadas na definição instalada da #32: comparações legadas de source ficam restritas a fontes do mesmo trust_level, sem impedir promoção legítima de confiança. O SQL aborta se não encontrar os trechos esperados. Valores agregados da conciliação podem diferir de uma linha individual quando há múltiplos eventos; eles são uma projeção do documento e não um novo evento contábil.

## Recuperação automática

Triggers de novas importações de pedidos/lançamentos e de alterações de efetividade criam ou reabrem uma fila por `(tenant_id,store_id,provider,external_order_id)`. A importação operacional chama a recuperação após sua RPC transacional; o worker existente repete lotes de até 25 itens após restart. A fila não depende de memória nem de reenvio do XLSX.

`FOR UPDATE SKIP LOCKED` mantém exclusão e fencing transacional de cada item. Uma falha reverte associação, projeção e contadores do item; a fila persiste pendente com retry exponencial limitado a uma hora. O processamento explícito do documento permite nova tentativa imediata. Logs registram somente SQLSTATE. O pedido operacional não é perdido por falha financeira.

A recuperação agrega componentes das chaves efetivas, preserva devoluções e zeros explícitos, associa `order_id` sem reescrever valores/revisões e chama a RPC existente para respeitar a hierarquia de confiança. O estado visual do documento é atualizado; o `result_summary` de sessão concluída continua imutável no replay.

## Invariantes

- Match exato por tenant, loja, provider e identificador oficial; sem nomes, telefone, valores aproximados ou data próxima.
- Não há lançamento de `confirmed_payout`, escolha de conta bancária nem atualização de `settled_at` nesse fluxo.
- A → B → A mantém três revisões históricas e uma efetiva por chave. Componentes zerados também são persistidos, para que uma revisão possa remover uma taxa anterior.
- Relatórios de demonstrativo usam a projeção canônica; o detalhe identifica registros que não somam. A DRE operacional atual não agrega diretamente a tabela de settlement entries.
- Fila com RLS, view `security_invoker`, RPCs/dados somente para `service_role`; endpoints HTTP mantêm FINANCE_VIEW, guards e tenant/store explícitos. Respostas não incluem payload congelado, hashes, preview tokens ou credenciais.
- A #33 não agenda chamadas à Financial API nem altera credenciais/conexões da 99Food.

## Implantação e rollback

Aplicação da migration, publicação e eventual recuperação histórica no DEV exigem autorização separada. Publicar o runtime novo sem #33 provoca indisponibilidade explícita do detalhe e conciliação recuperável, não fallback inseguro.

Para rollback, interromper o worker/voltar a aplicação compatível antes de remover RPCs. Remover os triggers `queue_statement_order`, `queue_statement_entry`, `prevent_xlsx_reconciliation_materialization`, as funções correspondentes, `recover_marketplace_statement_orders`, `marketplace_statement_detail` e a view canônica. Preservar a fila privada para diagnóstico/retomada; não apagar automaticamente evidências. Restaurar também a definição completa de reconcile_external_order_financials da migration #32 caso seja necessário desfazer o ajuste de precedência; isso recupera o comportamento anterior, inclusive sua limitação de promoção de confiança. Preservar os REVOKE/GRANT originais. Não reverter automaticamente valores de pedidos ou associações que já foram conciliados: isso exige decisão financeira própria. Sem a projeção canônica, consumidores antigos precisam continuar evitando somar representações brutas redundantes.

## Validação local

`scripts/postgis/verify-mvp10-4-e2e-runtime.cjs` aplica as migrations em PostgreSQL descartável e verifica confirmação XLSX, persistência única, detalhe seguro/paginado, preservação de materialização histórica, associação tardia sem upload, falha/rollback/retry da recuperação, múltiplos eventos, A → B → A, fonte superior e bloqueio de liquidação fictícia. O teste histórico `verify-mvp10-4-migration32.cjs` fixa as primeiras 32 migrations para continuar verificando o baseline original; a #33 é exercitada pelo E2E atual.

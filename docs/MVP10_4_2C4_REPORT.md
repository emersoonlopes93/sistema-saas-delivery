# MVP-10.4 / Fase 2C.4 — implementação local

**Atualização de encerramento em 17/11/2026:** #33 promovida mediante autorização, DEV com 33 migrations, backend/frontend publicados em `8e6f906` e homologação manual concluída pelo proprietário. MVP-10.4 encerrado funcionalmente; PR #19 ainda Draft e sem merge. Este relatório preserva o histórico da implementação; o estado consolidado está em [MVP10_4_ENCERRAMENTO.md](MVP10_4_ENCERRAMENTO.md).

Registro da entrega no commit 5a86ddf. A #33 recebeu reforços posteriores de auditoria ainda antes de sua aplicação no DEV; para o SQL e SHA-256 atuais, consultar [auditoria 2C.4.1](MVP10_4_2C4_1_AUDIT.md).

## Estado anterior e preservação

Retomado o branch `feat/mvp10-99food-selfservice-ux` no commit `0ebb933`, preservando integralmente os ajustes não commitados de contadores/UI, STATUS, ROADMAP e estudo do legado. Não foram repetidas as implementações da Fase 2C.3.3.

Em 17/11/2026 às 06:02:57 UTC, consulta agregada somente-leitura no Supabase Cloud DEV `zuysaglsyixtxszmrlex` confirmou 32 migrations, uma sessão completed/partially_reconciled, 32 pedidos conciliados, 67 identificadores pendentes, 303 entradas com chave e 96 sem chave, todas com correspondência exata no mesmo documento/componente/pedido/valor. Nenhum pedido com confirmed_payout_cents ou settled_at preenchido.

## Correção de duplicidade e contabilização

O runtime da #32 persistia componentes por linha/chave e depois a RPC de conciliação herdada da #31 materializava os mesmos componentes com outra chave de idempotência e sem logical_entry_key. Os 96 registros correspondem aos três componentes de 32 pedidos. Eles são representações redundantes do fato documental, com história preservável; não se presume que toda repetição de valor em outras fontes seja descartável.

A nova migration #33 (`20261117055214_mvp10_4_canonical_statement_financials.sql`) cria uma view canônica por documento e bloqueia novas materializações redundantes de documentos XLSX. O detalhe identifica entradas históricas excluídas dos totais. Não há DELETE, UPDATE de limpeza ou backfill histórico na aplicação da migration. A DRE operacional não soma diretamente settlement entries; não foi criada uma segunda fonte de receita para a DRE.

O teste de promoção de confiança revelou que o source rank legado impedia a API operacional de substituir um valor de XLSX, mesmo tendo trust_level superior. A #33 restringe quatro comparações legadas ao mesmo nível de confiança, preservando assinatura, validação documental/bancária, revisão e auditoria da RPC. As substituições exigem correspondência exata com a função da #32, abortando em definição inesperada.

## Recuperação automática posterior

Novos eventos de pedido ou revisão enfileiram a recuperação na mesma transação da persistência. A importação 99Food chama a recuperação imediatamente após sua RPC; o worker existente retoma a fila após falha ou restart. O escopo inclui tenant, loja, provider e ID externo oficial exatos. Não há match por nome, telefone, valor ou aproximação de data.

A recuperação usa row locks/SKIP LOCKED, subtransação por item, backoff limitado e agregação de componentes efetivos. Associa order_id sem reescrever valores/revisões. Zeros explícitos são preservados para permitir remoção de taxas numa revisão. Múltiplos eventos e reembolsos são agregados, sem last-event-wins. Contadores do demonstrativo são atualizados; o resumo durável de sessão completed permanece imutável para replay.

Falhas financeiras não eliminam pedidos operacionais: a fila permanece recuperável. Eventos históricos anteriores à #33 que não geraram fila não são reprocessados por backfill automático; eventual recuperação histórica no DEV exige autorização própria.

## Interface e contratos

- Lista paginada com reconciledOrdersCount e fallback legado, pendências, entradas novas/revisadas/já conhecidas e rótulos comerciais. Campos ausentes não viram zero artificial.
- Detalhe paginado com resumo por componente, ganho demonstrado, taxas, logística, reembolsos/ajustes existentes, eventos efetivos, histórico, pedidos associados/pendentes, revisões, precedência e estado recuperável.
- Demonstrado, processado e bancário são separados. O XLSX não produz comprovação bancária; valores sem evidência aparecem como não informados/sem comprovação.
- FINANCE_VIEW e guards de tenant/store preservados. RPC/view/fila restritas a service_role; respostas whitelisted sem hashes, preview tokens, credenciais ou payload congelado. Paginação validada em HTTP e SQL.
- Contrato seguro MarketplaceStatementDetail compartilhado entre API e frontend. Respostas antigas de contexto não sobrescrevem o carregamento novo; falhas não são mascaradas como lista vazia.

## Comparação com main-copy e API financeira futura

Referência consultada exclusivamente por leitura: `Gestor-Delivery-SaaS-PRO`, branch main-copy, commit `952d52e36dee97235a58227d93aa6c32147c5aba`, nos seis arquivos prioritários. Nenhum banco, configuração, credencial ou deploy legado foi utilizado.

O legado implementa Bill Data/Settlements separados, token financeiro em cache separado do operacional, getShopBillDetail/getShopBillWeek, BullMQ/Redis, atividade coalescida, reconciliação periódica, paginação e janelas limitadas, lease por conexão e retries. Bills não alteram saldo; posting de settlement é separado e condicionado a conta/evidência. Esses contratos não comprovam autorização para a aplicação atual.

O PedeHub mantém sua arquitetura Supabase e worker durável. Foi adicionado somente um planejador puro para a futura Financial API, desativado por padrão e sem client, timers, dispatcher ou chamadas HTTP. Planos simulados exigem contrato, autorização de aplicação/loja e limites declarados; isolam tenant/store/connection e coalescem atividade. A arquitetura completa e a comparação estão em [registro de estudo](MVP10_4_2C4_PROGRESS.md).

Faltam para ativação: documentação técnica oficial vigente, credenciais próprias/autorização da aplicação atual, autorização financeira por loja/WhiteList quando exigida, exemplos sanitizados, identidades e correlação oficiais, limites/paginação confirmados e homologação autorizada. Deduplicação futura API↔XLSX não pode depender de igualdade de valores. Não há sincronização financeira oficial real concluída ou ativada nesta entrega.

## Validação

Resultados finais aprovados em 17/11/2026, após corrigir a ambiguidade SQL no refresh de contadores, a promoção de confiança e o mock afetado pelo novo hook de recuperação:

| Verificação | Resultado |
| --- | --- |
| Build completo do monorepo | Exit 0 |
| Testes do monorepo | Exit 0; API 203/203; demais pacotes e migration gate unitário aprovados |
| UI sintética 32/67 e valores ausentes | 2/2 |
| PostgreSQL, baseline histórico #32 | Exit 0; fencing, expiração, A → B → A, confiança e corrida |
| PostgreSQL E2E atual, migrations #1–#33 | Exit 0; todos os cenários descritos abaixo, incluindo documento somente de reembolso |
| Migration gate DEV somente-leitura | Exit 1 esperado; 33 locais/32 aplicadas, somente #33 pendente, zero não rastreadas |

Comandos utilizados:

- `pnpm.cmd build`
- `pnpm.cmd test`
- `node --test scripts/marketplace-statement-ui.test.cjs`
- `node scripts/postgis/verify-mvp10-4-migration32.cjs`
- `node scripts/postgis/verify-mvp10-4-e2e-runtime.cjs`
- `node scripts/migration-gate.cjs --target=dev --json`

O teste de componente usa fixture sintética de 32 associados/67 pendentes; não é uma alegação de teste de navegador contra DEV. O E2E XLSX usa serviço real e PostgreSQL descartável, incluindo falha/retry, ausência de linha no UPDATE, replay parcial, materialização histórica, associação tardia sem novo upload, privilégio, isolamento, múltiplos eventos/reembolso, A → B → A, precedência e ausência de repasse bancário fictício.

## Publicação, commits e restrições

A #32 continua aplicada no DEV. Gate após a criação local da #33: 33 locais, 32 aplicadas, somente #33 pendente, zero não rastreadas; exit code 1 esperado. Nenhuma migration remota foi executada. A nova UI/runtime depende da #33; não publicar sem sua autorização e aplicação controlada.

Commit local somente após validação. Nenhum push, deploy, merge, alteração de dados financeiros DEV, limpeza ou reprocessamento remoto. O workflow versionado de push encontrado está limitado ao branch histórico feature/03c-4-geographic-delivery-areas; isso não comprova ausência de integrações externas de deploy. Antes de qualquer push futuro, verificar explicitamente integrações/efeitos e obter autorização.

## Classificação final

- **CONCLUÍDO E TESTADO LOCALMENTE:** contadores e detalhe paginado, leitura canônica, prevenção de segunda materialização, recuperação sem novo upload, reembolso/múltiplos eventos, falhas/retries, isolamento e confiança. Build e testes aprovados.
- **IMPLEMENTADO, MAS NÃO ATIVADO:** planejador puro da futura Financial API, desativado por padrão e sem client/dispatcher/jobs reais.
- **PENDENTE DE ACESSO OFICIAL:** contrato técnico e autorizações da aplicação/lojas atuais, identidade/correlação e homologação financeira real.
- **PENDENTE DE MIGRATION OU DEPLOY:** revisão/autorização/aplicação da #33 e publicação do runtime/UI. Não reaplicar a #32. Recuperação histórica sem fila exige autorização própria; nenhum backfill foi executado.

SHA-256 da #33 validada: `4D8C19B7B8BF0BC296FCD6BD70320B9E1378BB708C0595C76DF22BE1B1362E3A`.

Impacto e rollback: [MVP10_4_2C4_MIGRATION33.md](MVP10_4_2C4_MIGRATION33.md). O rollback preserva evidências e não reverte automaticamente valores de pedidos já conciliados.

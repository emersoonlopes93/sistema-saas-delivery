# H6 — Conciliação e Release Report

> **30/11/2026 — Release Report real:** tarefa e arquivo correlacionados; CSV de reserva contém a cobrança #94, com MP_FEE_AMOUNT 24 centavos versus tarifa 4 comprovada pela Payments API. Correção encaminha reserva à quarentena; conciliação automática e semântica financeira ainda dependem de homologação. [Diagnóstico](H6_RELEASE_REPORT_RESERVA_REAL_20261130.md).

Implementação na branch `fix/mercadopago-production-payment-readiness`, sobre `e5843c0c`. Homologação real continua independente. Pedido #94 e pedido #171 não foram alterados por esta entrega.

## Fluxos e evidências

A consulta individual valida pagamento, moeda, ambiente, valor, pedido e recebedor originais antes de persistir dados financeiros. Somente campos financeiros permitidos são preservados; pagador, documentos, tokens e detalhes bancários não integram o snapshot. Taxa ausente permanece NULL. Zero explícito permanece zero. `fee_payer=collector` identifica a parcela da tarifa suportada pelo vendedor; quando o responsável não é conhecido, a conciliação não presume custo do vendedor.

O líquido disponível exige `money_release_status=released`, data válida não futura e valor líquido explícito. `net_received_amount` isolado não basta. A comissão contratual usa o snapshot da cobrança. `application_fee` e suas fee_details demonstram destinação da comissão, não disponibilidade na conta principal da plataforma. A liberação dessa conta exige evidência independente do seu titular; relatório do vendedor não serve como prova de saldo disponível da plataforma.

Referências oficiais consultadas em 28/11/2026:

- https://www.mercadopago.com.br/developers/pt/reference/reports/overview
- https://www.mercadopago.com.br/developers/en/reference/releases-report/create-report/post
- https://www.mercadopago.com.br/developers/en/reference/releases-report/search-task/get
- https://www.mercadopago.com.br/developers/pt/docs/reports/released-money/api

## Operação do relatório

No painel Financeiro → Conciliação → Mercado Pago → Demonstrativos, selecionar período passado de até 31 dias e solicitar relatório oficial. A tarefa é gravada antes de qualquer chamada externa. O worker da API acorda a cada 15 segundos; seu estado reside no PostgreSQL. O navegador apenas acompanha o progresso. Reiniciar a API preserva a tarefa.

Correção visual de 29/11/2026: o navegador revalida silenciosamente a cada dez segundos somente enquanto há tarefas ativas e a página está visível. Sem tarefas, atualiza após ações, retorno ao foco ou reconexão. Indicadores e formulários permanecem montados, com dados anteriores em falhas temporárias. [Comportamento e testes](H6_ATUALIZACAO_SILENCIOSA.md).

Rotas autenticadas em `/payments/online/pix/reconciliation/reports`:

- GET `/jobs`: tarefas e histórico, com FINANCE_VIEW.
- POST `/jobs`: `{fromDate,toDate}` (dias civis no fuso da loja), com FINANCE_MANAGE; `{from,to}` ISO permanece compatível.
- POST `/jobs/:id/retry`: retoma a consulta de tarefa conhecida ou busca um resultado desconhecido.
- GET `/:id`: resultado e primeiras 200 linhas sanitizadas desta loja.
- POST `/ingest`: importação manual existente, exclusivamente em quarentena.

Endpoints externos: POST `/v1/account/release_report`, GET `/v1/account/release_report/task/{id}`, GET `/v1/account/release_report/search` e GET `/v1/account/release_report/{file_name}`. O estado oficial `processed` é reconhecido. O acesso depende de token OAuth autorizado da conta, com permissões de leitura e disponibilidade da API de relatórios para essa conta. Eventuais negativas de acesso exigem verificação externa no Mercado Pago.

O POST de criação não possui idempotência documentada. A transição durável para `submitting` precede seu envio. Se houver interrupção sem task_id confirmado, a tarefa passa a `unknown`; a recuperação pesquisa o período e identidade exatos, aceita somente um resultado e nunca repete o POST automaticamente. Contas compartilhadas reutilizam a tarefa conhecida para o mesmo vendedor, ambiente e período. Resultado ambíguo exige confirmação no provedor.

Leases duram cinco minutos e possuem token exclusivo. Escritas de linhas financeiras verificam o token sob lock na mesma transação. Tentativas tardias são rejeitadas. O backoff cresce até uma hora, com no máximo 12 tentativas automáticas; o painel permite retomar consultas seguras. A trilha `payment_release_report_job_events` preserva mudanças e falhas. Desativar a flag preserva tarefas existentes.

Download é autenticado, sem redirecionamentos ou URLs fornecidas pelo cliente, apenas nome CSV restrito. Limites: 5 MB e 10.000 linhas. Campos pessoais extras do CSV não são persistidos. Linhas de outros estabelecimentos são redigidas e não vinculadas; identidade do pagamento e da conta original precedem qualquer conciliação. Ajustes e débitos sem semântica de liberação ficam em quarentena, sem inventar reembolso ou saldo.

## Regras financeiras e ledger

Base contratual do pedido #94: 399 − 20 = 379 centavos antes de tarifas. A divergência do vendedor compara o líquido comprovado à base contratual menos a tarifa comprovadamente suportada por ele. Tarifa ou responsável desconhecidos não viram zero. Respostas incompletas preservam valores anteriores. Datas de atualização e de liberação impedem regressão por evidências antigas.

A confirmação cria recebível projetado e tarefa durável. A liberação comprovada usa as contas históricas e transfere recebível para carteira sem reconhecer nova receita. As chaves econômicas usam cobrança e total financeiro; uma RPC serializa os deltas sob lock da cobrança, impedindo dupla tarifa ou liberação por API/relatório concorrentes. Ajustes posteriores enfileiram somente a diferença. A outbox e as políticas D0 do MVP-10.6 continuam sendo a arquitetura canônica.

`FINANCE_LEDGER_POSTING_ENABLED=false` mantém a contabilização definitiva desligada e conserva tarefas para recuperação. A ativação também exige política da loja, D0, saldos de abertura e roteamento. Conta atual não substitui automaticamente a conta histórica. Reembolsos consultados no provedor são persistidos com tarefas idempotentes pelo refund_id; não se infere um reembolso a partir de uma linha de débito do CSV.

Com posting autorizado, a API recupera tarefas financeiras e a outbox canônica em lotes finitos. Essa recuperação não depende de manter a flag de geração de relatórios ligada. A geração permanece exclusivamente controlada por `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED`; não se usa `INTEGRATIONS_WORKER_ENABLED` para promover o ledger implicitamente.

A RPC legada de estorno manual recusa pedidos com cobranças online, inclusive antes de replay local. Nenhum estorno real é executado pelo fluxo de relatório. A reversão contratual de comissão não comprova débito efetivo da plataforma. O caso histórico #171 depende de recibo externo antes de qualquer correção de dados. Troca de aplicação OAuth pode exigir nova autorização: não se substitui a identidade do vendedor original para contornar falhas de refresh.

## Migration, promoção e rollback

Migration aditiva: `20261128194924_h6_release_report_and_settlement.sql` (#49). Não altera arquivos históricos. Cria fila, trilha, funções restritas ao service_role e campos financeiros adicionais. RLS permanece ativo e RPCs novas não ficam acessíveis a anon/authenticated. **Aplicada exclusivamente no Cloud DEV sob autorização específica em 28/11/2026: gate 49/49, backup restaurado e dados preservados.** [Evidências da aplicação](H6_MIGRATION49_DEV_20261128.md). Deploy e ativação financeira permanecem separados.

SHA-256: `ff3ecba5ee68dd70590da49924169deb204d413ba384ec779892356fa3058c6c`.

A auditoria somente de leitura no Cloud DEV confirmou 48 migrations e ausência das tabelas H6. Os hashes dos corpos, normalizando CRLF, de `reconcile_online_pix_settlement`, `reconcile_online_pix_settlement_with_outbox` e `refund_order_payment` coincidem com a base local anterior à migration #49: `484a0c04e0370ccaef14186680d0733d`, `81d41f55585ce745e44337d86c7ceae0` e `5732a9da6e331ded2032acb3fee00f37`.

Ordem operacional:

1. Revisar CI e diff; autorizar migration separadamente, com backup lógico restaurado e pré-check `scripts/migration-gate.cjs` conforme o gate operacional.
2. Aplicar somente a migration #49 autorizada. Validar schema e grants.
3. Validar variáveis existentes no Dokploy; manter ledger false. Autorizar deploy da API e do merchant-web. Nenhum segredo novo é necessário.
4. Habilitar `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=true` apenas na publicação autorizada. Preservar ambiente OAuth e flags H1–H5 já homologadas.
5. Consultar o pagamento #94 e verificar tarifa, responsável financeiro, comissão destinada e estado de liberação. NULL continua indisponível.
6. Solicitar relatório pelo painel e conferir linhas, quarentenas, recibos e identidade. Repetir consulta para conferir idempotência.
7. Quando houver liberação real, comparar API, relatório e carteira com a mesma evidência. Não exigir comissão da plataforma liquidada no relatório do vendedor.
8. Autorizar o ledger separadamente após D0, saldos de abertura e roteamento. Recuperar tarefas preservadas e conferir recebível, carteira, DRE e caixa sem dupla receita.
9. Em outra cobrança autorizada para teste, homologar reversões parciais/integrais e obter recibos do vendedor e da plataforma. Preservar #94.
10. Registrar as evidências e somente então encerrar a homologação externa H6.

Rollback operacional: pausar a flag de relatórios e o posting do ledger; restaurar a versão anterior da aplicação sob autorização. Não excluir fila, evidências, recibos ou lançamentos. A migration é aditiva e deve permanecer para auditoria; qualquer reversão de schema ou compensação financeira exige migration revisada, backup e nova autorização. Não apagar lançamentos para ajustar saldo.

## Validação

`scripts/h6-db-audit.cjs`: PostgreSQL 17.11 descartável com todas as migrations, RLS/grants, fencing, recuperação de criação desconhecida, claims concorrentes, tarifa legítima, deduplicação econômica e bloqueio de estorno legado.

`scripts/mvp13bc-real-api-e2e.cjs`: PostgreSQL + PostgREST + API real + Mercado Pago simulado, relatório oficial, idempotência, modo sombra, reembolsos e interface em três larguras. O subprocesso `h6-ledger-runtime.cjs` ativa exclusivamente a política da fixture local: confirma cinco transações (venda, tarifa, liberação e dois estornos), recebível zerado, carteira em -50 centavos pela tarifa não revertida e replay sem duplicação. Testes offline incluem identidade da tarefa, SSRF, tamanho de arquivo, flag false e remoção de dados pessoais.

Validação local em 28/11/2026: 481 testes offline aprovados (359 API); auditoria H6 PostgreSQL 17.11 aprovada com 49 migrations, seis claims concorrentes e referências longas compatíveis com o ledger; auditoria consolidada com 10.200 cobranças aprovada; E2E integral aprovado (`H6_REAL_LEDGER_RUNTIME_PASS` e `MVP13BC_FULLSTACK_E2E_PASS`), incluindo a interface em 1280, 768 e 390 px, solicitação idempotente e consulta das linhas. Validação de variáveis e `git diff --check` aprovados. Publicação e CI são conferidas na PR #53. Teste simulado não representa homologação real ou liquidação externa.

## Revisão do contrato real em 29/11/2026

[Diagnóstico real, configuração assistida, IDs separados, datas e gates da migration #50](H6_RELEASE_REPORT_INTEGRACAO_REAL.md). A configuração atual e a ausência de tarefas foram comprovadas por GET; não há evidência para atribuir HTTP ao POST histórico. Nenhuma geração ou aplicação remota foi realizada.

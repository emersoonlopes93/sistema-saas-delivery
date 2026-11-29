# H6 — Contrato real do Release Report (29/11/2026)

> **H6 invalid_begin_date:** correção de datas e recuperação de rejeição implementadas e validadas localmente; migration #51 somente local, DEV permanece com 50 migrations. Aceitação real e deploy pendentes. [Detalhes](H6_INVALID_BEGIN_DATE_20261129.md).

> **Migration #50 aplicada no DEV em 29/11/2026:** backup novo restaurado em PostgreSQL 17.11, testes locais aprovados, aplicação exclusiva com exit 0 e gate final 50/50. Pedidos #94/#171 e job unknown preservados. [Relatório operacional](H6_MIGRATION50_DEV_20261129.md). Deploy não realizado. Esta atualização prevalece sobre os estados históricos abaixo.

## Diagnóstico real somente de leitura

O proprietário executou scripts/h6-release-report-diagnose.cjs no container da API. A primeira tentativa falhou por caminho de módulos; as versões corrigidas suportam /app achatado e monorepo. Não houve refresh de token, geração, configuração ou escrita no banco.

- Identidade OAuth corresponde ao recebedor original, ambiente production; scopes offline_access, payments, read, write. Isso comprova leitura atual, não geração autorizada pelo provedor.
- GET config: HTTP 200, 16 colunas incluindo dez essenciais, header_language=en, report_language=technical_en, GMT-03, separador ponto e vírgula; scheduled=false; sem notificações/integrações externas identificadas.
- A resposta real usa report_language/header_language; o exemplo oficial usa report_translation. Ambos são reconhecidos. file_config não expôs propriedades reconhecidas pelo diagnóstico; não se afirma validação independente da compactação. O titular informou CSV sem compressão.
- GET search: HTTP 200, paging total=0/limit=100/offset=0. GET list: HTTP 200, array vazio. Não existe tarefa ou relatório recuperável nessas respostas.
- Job 5ab644c0-5b4f-4cc2-a886-b5b869b6fb0d permanece unknown, creation_requires_provider_confirmation, sem Task ID; período original 28/11/2026 00:00:00Z–23:59:59Z preservado.

Configuração anterior sem colunas pode ter causado rejeição, mas HTTP/corpo do POST original não foram preservados. Não é possível provar retroativamente a causa. Lista vazia não equivale a rejeição definitiva e não autoriza reenviar unknown. Retomar apenas consulta. A Payments API do pedido #94 funciona e permanece conciliada.

## Correção

Task ID (/task, /list), Report ID (/search), arquivo e estados são separados. Pesquisa paginada até 10.000 registros valida páginas; identidade OAuth/ambiente, conta, moeda BRL, CSV, período e tipo release são obrigatórios. is_test é obrigatório em tarefas; no relatório pode faltar, com ambiente comprovado e sem contradição. Relatório enabled único permite download direto sem inventar Task ID. Ambiguidade bloqueia ingestão.

Dias civis usam stores.settings.timezone, padrão America/Sao_Paulo. Dia 28/11 corresponde a 03:00Z até 29/11 02:59:59.999Z; fim inclusivo, tolerância limitada de um segundo. Somente jobs legados sem period_timezone e com dias UTC completos aceitam normalização para os mesmos dias no fuso da loja. O período original nunca muda; o intervalo efetivo comprovado fica no diagnóstico e limita a ingestão.

GET /reports/config verifica compatibilidade. POST /reports/config/prepare exige FINANCE_MANAGE, confirmação e hash da configuração consultada. Preserva notificações, frequência, colunas e preferências; não ativa agendamento. Integrações externas/aliases personalizados bloqueiam escrita assistida para revisão manual. Nenhuma configuração real foi escrita nesta entrega.

CSV admite TRANSACTION_DATE, datas com offset ou GMT comprovado, split e sinais monetários. SELLER_AMOUNT representa o vendedor, não comissão liquidada da plataforma. Ausência de APPLICATION_FEE_AMOUNT não cria divergência artificial. Débitos, saldos e ajustes permanecem em quarentena. Linhas não correlacionadas com cobrança/recebedor/período são redigidas; evidência antiga conflitante com Payments API não substitui valores atuais.

Diagnóstico durável inclui etapa, HTTP, código oficial permitido, categoria, recuperação, data e resultado da criação. 400/401/403/422 de geração indicam rejected; timeout, 5xx ou resposta incerta mantêm unknown. Retry com geração exige autorização explícita e prova de not_submitted/rejected, sem IDs remotos. Lease, fencing, idempotência e auditoria são preservados. SWR mantém indicadores e formulários montados.

## Banco e registros reais

Migration #50: 20261129070433_h6_release_report_provider_contract.sql; SHA-256 7be64d7a1216168e232e49b0c1a7817d47718e49dbcb4286cc3d9511dbcd4044. Adição indispensável de IDs separados, fuso, resultado e diagnóstico durável; RPC v2 com fencing e retry restrito, preservando histórico/RPC original. Testada apenas em PostgreSQL 17.11 descartável.

DEV continua com 49 migrations: gate exit 1 esperado, somente #50 pendente, zero remotas não rastreadas. NÃO publicar API dependente do schema novo antes da aplicação autorizada #50 com backup/restauração e gate. [Relatório da aplicação #49 preservado](H6_MIGRATION49_DEV_20261128.md).

Leituras antes/depois confirmaram os mesmos hashes integrais das cobranças:

| Pedido | Bruto | Comissão contratual | Tarifa | Líquido | Conciliação | Hash antes = depois |
|---|---:|---:|---:|---:|---|---|
| #94 | 399 | 20 | 4 | 375 | reconciled | c9557fd496726091bf6d115032ea4055 |
| #171 | 500 | 0 | NULL | NULL | pending_settlement | 06ed0a92f4270944a07ec4a5eb07d3c3 |

Valores em centavos. Job histórico também preservado. Nenhuma alteração financeira manual, migration remota, merge, deploy, ativação, pagamento ou estorno.

## Retomar homologação externa

1. Revisar a PR #53 e CI; autorizar e executar separadamente o gate da migration #50, depois deploy autorizado.
2. Conferir configuração e loja em Demonstrativos. Retomar consulta do job antigo recupera somente resultado único comprovado; manter unknown sem confirmação autoritativa.
3. Se o provedor confirmar rejeição anterior, registrar a evidência e autorizar nova geração controlada. Lista vazia isolada não autoriza editar o job ou repetir POST.
4. Nova geração externa exige autorização específica do proprietário, ainda não concedida nesta entrega. Nenhum CSV real estava disponível: fixtures/E2E local não substituem homologação real.
5. Comparar bruto, tarifa efetiva e líquido com Payments API; não inferir disponibilidade da comissão na plataforma. Preservar #171 e ledger desligado.

## Validação local

- pnpm install --frozen-lockfile e build completo do monorepo: aprovados.
- pnpm test: 495 testes offline aprovados (373 API, 91 contratos, 12 permissões, 5 utilitários, 4 print-agent e 10 scripts).
- Contrato real: 14 cenários, incluindo identidade negada, timeout, paginação, configuração ausente/existente, recuperação sem is_test no relatório, split, normalização legada e limite exclusivo da meia-noite.
- Navegador: 9 cenários aprovados, incluindo indicadores montados durante resposta atrasada, contexto, configuração assistida e bloqueio de geração unknown. O primeiro ensaio do cenário novo detectou acentuação nos seletores do teste; corrigida e suíte repetida com sucesso.
- PostgreSQL 17.11 descartável: auditoria H6 das 50 migrations, lease/fencing, retry restrito, grants e regressões financeiras aprovada; auditoria consolidada com 10.200 cobranças aprovada (MVP13BC_DB_AUDIT_PASS_50).
- E2E completo: NestJS real + PostgREST + PostgreSQL 17.11 + simulador Mercado Pago + navegador em 1280/768/390px aprovados (MVP13BC_FULLSTACK_E2E_PASS e H6_REAL_LEDGER_RUNTIME_PASS). Ledger foi exercitado exclusivamente no banco local descartável.
- check-env-docs e git diff --check: aprovados.

## Fontes oficiais consultadas

- https://www.mercadopago.com.br/developers/pt/reference/releases-report/create-report/post
- https://www.mercadopago.com.br/developers/pt/reference/releases-report/search-task/get
- https://www.mercadopago.com.br/developers/pt/reference/releases-report/search-report/get
- https://www.mercadopago.com.br/developers/pt/reference/releases-report/consult-report/get
- https://www.mercadopago.com.br/developers/pt/reference/releases-report/consult-configurations/get
- https://www.mercadopago.com.br/developers/pt/reference/releases-report/create-new-configuration/post
- https://www.mercadopago.com.br/developers/pt/reference/releases-report/update-configurations/put
- https://www.mercadopago.com.br/developers/pt/docs/reports/released-money/report-fields

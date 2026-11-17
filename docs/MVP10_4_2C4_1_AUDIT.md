# MVP-10.4 / Fase 2C.4.1 — auditoria final e backup pré-#33

> Registro histórico anterior à promoção. Em 17/11/2026 a #33 foi aplicada mediante autorização e o proprietário encerrou a homologação funcional do MVP-10.4 após publicação de `8e6f906`. DEV com 33 migrations; PR #19 continua Draft, sem merge. Ver [encerramento consolidado](MVP10_4_ENCERRAMENTO.md). O parecer abaixo preserva a evidência pré-migration, não o estado corrente.

**APTO PARA AUTORIZAÇÃO. Nenhuma migration aplicada no DEV.**

Base auditada: branch `feat/mvp10-99food-selfservice-ux`, commit local `5a86ddf4342df1e1d6471c87746cfa6e888c098f`. PR #19 não alterado. Foram lidos o relatório 2C.4, a estratégia de impacto/rollback, a #33 integral, a RPC financeira da #32 e os caminhos alterados de confirmação, recuperação, worker e leitura protegida.

## 1. Artefato exato

Migration: `supabase/migrations/20261117055214_mvp10_4_canonical_statement_financials.sql`.

**SHA-256 final: `A0A49F79F3D045EC310937250C329D25DD7C969147B3EE312191A747CDBF7F41`.**

Este hash substitui o `4D8C19…` registrado na entrega 2C.4. A #33 ainda não havia sido aplicada remotamente e recebeu as correções locais descritas abaixo. Não utilizar o hash anterior como autorização para o novo SQL.

## 2. Achados e correções locais

1. A regra original reconhecia a segunda representação apenas pelo contexto documental/componente. Foi restringida à proveniência `official_statement_import` / `user_uploaded_validated_layout`, compatibilidade da fonte/chave documental e à identidade determinística efetivamente usada pela RPC da #31/#32: SHA-256 de tenant, loja, provider, ID externo, referência, revisão, componente e valor. Igualdade de valor ou existência de um componente documental não basta para descartar um evento independente. Trigger e view usam a mesma regra.
2. Parâmetros SQL NULL podiam escapar das comparações de limite e produzir operação sem limite. Recuperação e detalhe agora rejeitam limite/offset NULL explicitamente.
3. Acrescentados testes de identidades/proveniências independentes, dois workers concorrentes, limites NULL e rollback não destrutivo.

Os 96 registros reais satisfazem a identidade técnica comprovada. Nenhum deles foi apagado ou atualizado. Registros independentes, inclusive com mesmo valor, permanecem distintos. Os serviços continuam sem produzir saldo, conta, confirmação bancária ou alteração de valores comerciais com base no XLSX.

## 3. Segurança, idempotência e rollback

- RLS e acesso restrito a service_role na fila/view/RPCs; FINANCE_VIEW e guards de tenant/store preservados em HTTP. Match exato inclui provider e identificador externo oficial.
- Chaves efetivas e histórico A → B → A preservados. Recuperação agrega os componentes documentais, mantém a precedência por confiança e não publica `confirmed_payout` nem preenche `settled_at`.
- Fila transacional, SKIP LOCKED, subtransação por item, retry com backoff. Dois workers concorrentes consumiram o item uma única vez, sem novos componentes. Falha injetada reverteu o item e foi recuperada sem novo upload.
- A aplicação da #33 não executa backfill ou limpeza histórica. O worker externo da Financial API não existe/foi ativado nesta entrega; o planejador permanece desativado.
- Rollback testado no PostgreSQL sintético: remoção dos novos triggers/RPCs/view e restauração da função original da #32, preservando a fila privada. Fingerprints dos pedidos e do histórico financeiro antes/depois coincidiram. Não há reversão automática de valores já conciliados nem exclusão de evidências.
- A DRE operacional não soma settlement entries diretamente. Os totais do demonstrativo usam a view canônica; o detalhe marca os registros fora dos totais.

## 4. DEV somente-leitura

Projeto: **Supabase Cloud `zuysaglsyixtxszmrlex`**, PostgreSQL **17.11**, conexão por session pooler oficial com TLS 1.3 e CA `verify-full`. Transações de consulta somente-leitura.

Última conferência: **2026-11-17T06:56:14.007038Z**. Gate: **33 locais / 32 aplicadas**, exclusivamente `20261117055214` pendente, **zero migrations não rastreadas**. Exit code 1 esperado pela pendência; sem divergência de versões/nomes observada. Os quatro trechos exigidos pela alteração da RPC estão presentes na definição do DEV; as novas estruturas da #33 estão ausentes.

| Tabela | Contagem pré-migration |
| --- | ---: |
| tenants | 322 |
| stores | 572 |
| orders | 647 |
| payment_records | 239 |
| payment_events | 1 |
| integration_events | 652 |
| integration_external_orders | 48 |
| marketplace_settlement_statements | 1 |
| marketplace_settlement_entries | 399 |
| marketplace_payout_batches | 0 |
| marketplace_financial_reconciliation_audits | 96 |

Entradas: 303 com chave e 96 materializações comprovadas sem chave; zero entradas sem chave com identidade ambígua nessa amostra. Pedidos com confirmed_payout_cents ou settled_at: zero. Locks em espera, locks AccessExclusive nas relações financeiras relevantes e transações acima de 60s: zero na última conferência. O ambiente não foi congelado; atividade posterior do DEV pode alterar contagens.

## 5. Backup novo, privado e efetivamente restaurado

Diretório: `C:\Users\emers\Supabase-Backups\mvp10_4-pre-migration33`.

Snapshot: **2026-11-17T06:45:49.930Z**. ACL restrita ao usuário executor, SYSTEM e Administradores; backups anteriores intactos. Banco completo sob REPEATABLE READ READ ONLY + snapshot exportado; schema/data extraídos do mesmo custom archive. Auth completo incluído conforme autorização anterior. Roles em snapshot próprio, sem senhas. Credenciais de conexão não foram gravadas; scan de credenciais conhecidas não encontrou ocorrências nos arquivos examinados.

| Arquivo | Bytes | SHA-256 |
| --- | ---: | --- |
| database.dump | 2366239 | `ce7cdf5b80cfcf37117d585d08441fb23c88156e731919cde8501712b45c0492` |
| roles.sql | 6173 | `82e30708db711c89c899a474911259e3ffbc93f501ac57abfa44acfd9bf5a918` |
| schema.sql | 1051171 | `76986ae253d2724649e006761640d6fcf8cd646490a9a055188b9cbf89c736c8` |
| data.sql | 4619316 | `06636934d73b34574a8400e71faccd659d6759b4fe7cc064262bd18ddfdb07fd` |
| source-snapshot.json | 294 | `6a29b1a3450a8098e7e4ca41989a093bafd4b3bc48bb0324a484f345d79c1eb3` |
| checksums.sha256 | 1447 | `d6d8db04738d93da9093de3d120c22298ebfd24bebbb896d3bd1e8e012ebb605` |

Dump e roles: exit 0. `pg_restore --list`: exit 0, **2.228 entradas**. Extrações schema/data: exit 0. Restauração real com `--single-transaction --exit-on-error`: exit 0, em PostgreSQL 17.11 descartável com rede none, zero portas e zero mounts, dados em tmpfs. Todas as contagens do snapshot coincidiram: 749 constraints, 206 FKs, 92 tabelas RLS, 52 funções, 35 triggers e 28 policies; zero FKs não validadas. Logs de dump/snapshot/restore do banco vazios.

Após validar a restauração do baseline, a #33 foi testada **somente nessa cópia isolada**. Resultado: 399 entradas brutas preservadas, 96 sem chave preservadas, 303 canônicas, fila vazia, zero confirmação bancária e fingerprints de pedidos, demonstrativos, lançamentos e auditorias integralmente coincidentes antes/depois da DDL. Não houve execução da recuperação sobre os registros reais copiados.

Evidências privadas: `backup-manifest.json`, `validation-report.json`, `financial-snapshot.json`, `local-migration33-proof.json`, `materialization-proof.json`, logs e `checksums.sha256`, todos no diretório acima. Checksums verificados por releitura. O backup inclui o histórico `supabase_migrations` e schemas public/private/auth/storage. Não inclui binários do Storage nem configurações/chaves externas da plataforma; foi testada restauração lógica, não recuperação integral do Supabase.

## 6. Regressão final

| Verificação | Resultado |
| --- | --- |
| Build completo do monorepo | Exit 0 |
| Testes do monorepo | Exit 0; API 203/203, demais pacotes e gate unitário aprovados |
| Componente UI sintético 32/67 e campos desconhecidos | 2/2 |
| Migration #32 baseline, PostgreSQL descartável | Exit 0 |
| E2E XLSX/migration #33, PostgreSQL descartável | Exit 0 |
| Concorrência da fila, duplicidade, identidades/proveniências independentes, NULL | Aprovados no E2E |
| Pedido posterior, falha/rollback/retry, reembolso, múltiplos eventos e A → B → A | Aprovados no E2E |
| Tenant/store/provider e precedência financeira | Aprovados no E2E |
| confirmed_payout_cents e settled_at sem XLSX fictício | Permaneceram NULL no E2E |
| Rollback sem alterações financeiras | Aprovado no E2E |
| Archive e restauração real do snapshot DEV | Aprovados |
| #33 sobre a cópia restaurada, sem backfill | Aprovada; fingerprints preservados |

## 7. Decisão e limites da autorização

**APTO PARA AUTORIZAÇÃO**, para o SQL de SHA-256 acima, com os dois pontos de auditoria corrigidos e testados. Não há bloqueio técnico conhecido após a regressão. Este parecer não executa nem autoriza implicitamente aplicação, push, deploy, merge ou backfill.

Antes da execução remota autorizada, conferir novamente hash, projeto, gate e locks. A recuperação histórica sem fila e qualquer publicação continuam exigindo decisão separada. Nenhuma chamada real à Financial API, job financeiro externo, alteração de dados DEV, migration remota, deploy, merge ou push foi realizada nesta fase.

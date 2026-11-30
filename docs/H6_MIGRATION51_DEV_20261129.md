# H6 — Migration #51 aplicada no Cloud DEV

Operação em 29/11/2026 (America/Sao_Paulo), projeto Sistema-SaaS-PRO / zuysaglsyixtxszmrlex, PostgreSQL 17.11. Commit aprovado 8911da3bcef45a8745089c7a980c4ebd1780fd02; branch fix/mercadopago-production-payment-readiness; PR #53; CI 46281798932 SUCCESS. Working tree inicialmente limpa e branch remota conferida.

## Pré-checks

Migration exclusiva 20261129094313_h6_rejected_report_retry.sql, SHA-256 2706bf2ebcf20dad4ad64156408c57e8d637ed089637f4266c45337c6c25f7ad. Gate e dry-run: 50 aplicadas, somente #51 pendente, zero não rastreadas. RPC anterior MD5 7c5545d4bc3e8a0095186cd92790e5e4. O histórico do job rejeitado continha última submissão 60 e rejeição qualificada 61; o job histórico não tinha rejeição qualificada. Ambos sem lease ativo e IDs remotos, nos estados unknown/rejected e unknown/unknown respectivamente.

## Backup e restauração

Backup novo, diretório privado com ACL restrita: C:\Users\emers\Supabase-Backups\H6-51-20261129-operation. Snapshot REPEATABLE READ READ ONLY usando SUPABASE_DB_URL, TLS verify-full e projeto estritamente validado. Dump custom e roles sem senhas concluídos com exit 0; não foi reutilizado backup anterior. O arquivo custom começou a crescer após cerca de cinco minutos, padrão já observado, sem atribuição de causa definitiva.

| Arquivo | Bytes | SHA-256 |
|---|---:|---|
| database.dump | 4682301 | 5c699708c0350b74b6341c20752d94dcfb5ae953355ec612ebe1522790e35919 |
| roles.sql | 6173 | f1d0066db2ebe1ab69f6e2aacb63f93bd20735b488c7c66119123782e3bffc30 |
| source-snapshot.json | 297 | 0b13a25fdb8ea7233f5a8967bdcc9b37d8bf3ad283c4e0405087f3d88dad1a42 |
| database-contents.list | 334203 | e81aac537e7aa98ca26a2844f10735a76a6ee000c5eeb6a149cb1fc5a163c3ac |

Catálogo legível com 3.471 entradas. Restauração transacional exit 0 em h6-51-backup-restore, supabase/postgres:17.11.0.011, rede none, sem portas ou mounts, tmpfs. Snapshot e cópia: 322 tenants, 572 lojas, 873 pedidos, 318 usuários Auth, 50 migrations, 401 FKs, 1.477 constraints, 164 tabelas RLS, 361 funções, 83 triggers, 46 políticas e zero FKs não validadas. Inventário ampliado: 186 tabelas e 385 funções; definições, ACLs e RLS equivalentes antes da aplicação. Uma tabela marketplace_financial_bill_entries apresentou mesmo número de linhas e hash diferente entre snapshot e leitura remota posterior; alteração temporal observada antes da migration, causa específica não comprovada. Pedidos de referência coincidiram.

## Teste na cópia e aplicação

Migration aplicada na cópia restaurada. Testes transacionais com rollback: recuperação unknown/rejected com evento posterior à última submissão, bloqueio de unknown/unknown, evidência antiga, tenant/loja incorretos, lease ativo, IDs remotos, retry duplicado, fencing com lease nulo e grants restritos. Teste concorrente na cópia: seis chamadas, uma transição aceita, cinco recusadas. Não houve retry dos jobs reais no DEV.

Após novo gate, hash e dry-run, aplicação oficial npx.cmd supabase db push --remote=zuysaglsyixtxszmrlex --skip-vault --yes, exit 0, apenas #51, sem seeds, roles ou Vault. A CLI chama o ambiente principal do projeto de production; o projeto é o DEV autorizado. Gate final exit 0: **51/51**, zero pendentes e não rastreadas. As 50 entradas anteriores permanecem.

## Pós-validação

RPC retry_rejected_release_report_job MD5 0bacff95d9f8694c9bc767cd93677ed3; leitura confirmou lock, tenant/loja, IDs/relatório, lease e comparação da evidência posterior à última submissão. Corpos de todas as 385 funções iguais aos da cópia testada. RLS e ACLs preservados; execução da RPC negada a anon/authenticated e concedida ao service_role. Histórico H6 preservado na comparação por hash.

- Pedido #94: hash integral antes/depois c9557fd496726091bf6d115032ea4055; confirmed, pedido paid, 399 centavos.
- Pedido #171: hash integral antes/depois 06ed0a92f4270944a07ec4a5eb07d3c3; confirmed, pedido refunded, 500 centavos; divergência histórica preservada.
- Job e7e837db-8694-4a80-8d41-ce67c79a545b permanece unknown/rejected, sem IDs remotos.
- Job 5ab644c0-5b4f-4cc2-a886-b5b869b6fb0d permanece unknown/unknown, sem IDs remotos.

Entre inventários remotos antes/depois, mudanças observadas em integration_connections, marketplace_financial_bill_entries, marketplace_financial_settlements e marketplace_financial_sync_runs (432 para 437 linhas). Essas tabelas não são modificadas pela #51; alterações são concorrentes ao período da operação, sem atribuir causa específica. Os registros financeiros de referência e histórico H6 permaneceram idênticos.

Inventários, logs e manifesto permanecem no diretório privado. Nenhum deploy, merge, flag, ledger, retry real, geração de relatório, pagamento, estorno, limpeza ou modificação de migrations anteriores. Deploy permanece etapa separada.

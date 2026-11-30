# H6 — aplicação autorizada da migration #49 no DEV

Operação concluída em **28/11/2026, America/Sao_Paulo**, exclusivamente no projeto `Sistema-SaaS-PRO` / `zuysaglsyixtxszmrlex`, PostgreSQL `17.11.0.011`. Código aprovado: `95673184c2959bd86e0539a8809fe087b1194c07`, branch `fix/mercadopago-production-payment-readiness`, PR #53, [CI aprovada](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/46189589497).

## Pré-checks

- Branch, HEAD e working tree limpa conferidos; fetch sem divergência remota.
- Migration exclusiva: `20261128194924_h6_release_report_and_settlement.sql`.
- SHA-256 confirmado: `ff3ecba5ee68dd70590da49924169deb204d413ba384ec779892356fa3058c6c`.
- Gate inicial: 49 locais, 48 aplicadas, exclusivamente #49 pendente e zero migrations não rastreadas. Exit 1 esperado pela pendência autorizada.
- Estruturas H6 ausentes. Corpos das RPCs existentes compatíveis com a base aprovada: `reconcile_online_pix_settlement` = `484a0c04e0370ccaef14186680d0733d`; wrapper = `81d41f55585ce745e44337d86c7ceae0`; `refund_order_payment` = `5732a9da6e331ded2032acb3fee00f37` (MD5, CRLF normalizado).
- Inventário privado de dados, funções e permissões capturado antes do backup/aplicação. Nova leitura imediatamente anterior à aplicação permaneceu idêntica.

## Backup e restauração

Diretório privado fora do Git, com ACL restrita ao usuário atual:

`C:\Users\emers\Supabase-Backups\Sistema-SaaS-PRO-H6-49-20261128-223156`

Procedimento existente: `backup-dev-snapshot.cjs`, `restore-dev-backup-isolated.cjs` e `verify-dev-backup-isolated.cjs`. Dump completo em formato custom, TLS `verify-full`, snapshot REPEATABLE READ READ ONLY, roles sem senhas. Dump e roles: exit 0. Catálogo legível, 3.432 entradas.

| Arquivo | Bytes | SHA-256 |
| --- | ---: | --- |
| `database.dump` | 4.498.621 | `63f048f6df40125a54482ae5a0a88310289406aedf0f066486d84b5e5691d440` |
| `roles.sql` | 6.173 | `28dcc5237410a2e57fc842a80fbc53c498f4cb4681a1344a81490938068e0c12` |
| `source-snapshot.json` | 297 | `7b9f8314d19ba36be048f2a6cb5e228cde888912ee387f823b01b80658285da0` |
| `database-contents.list` | 330.268 | `75b779e7942387e5b2ec93a6bdc09ef953bc41d1fee37487c74effb4e7e48af9` |

Restauração transacional com exit 0 em `supabase/postgres:17.11.0.011`, container `saas-03c4-backup-restore`, banco `saas_03c4_restore`, rede `none`, zero portas, zero mounts e dados em tmpfs. Nenhuma restauração sobre o DEV ativo. O container permanece isolado para auditoria; tmpfs não é armazenamento durável.

Contagens do snapshot e da cópia iguais: 322 tenants, 572 lojas, 154 zonas, 870 pedidos, 318 usuários Auth, 48 migrations, 396 FKs, 1.463 constraints, 162 tabelas RLS, 352 funções e 82 triggers em public/private/auth. As 46 policies do catálogo coincidiram; zero FKs não validadas. Inventário ampliado: 184 tabelas e 376 funções em public/private/auth/storage/supabase_migrations. Dados e definições coincidiram; ACLs comparadas como conjuntos, preservando privilégios e grantors.

O dump lógico inclui dados e metadados do banco, Auth, Storage e histórico de migrations; não inclui binários do Storage nem configurações/segredos externos da plataforma.

## Teste na cópia restaurada

Migration com hash aprovado executada na cópia: exit 0. Testes transacionais com rollback aprovados para lease exclusivo, renovação, rejeição de fencing obsoleto, ingestão com lease inválido, RLS/grants e bloqueio do estorno legado sobre cobrança online. Nenhuma evidência financeira histórica preenchida automaticamente. Dados anteriores preservados, duas tabelas novas vazias, seis RPCs existentes alteradas e sete funções novas conforme o SQL aprovado.

## Aplicação e pós-validação

Dry-run confirmou somente #49. Aplicação oficial:

```text
supabase db push --remote=zuysaglsyixtxszmrlex --skip-vault --yes
```

Exit 0; somente a migration autorizada, sem seeds, roles ou atualização do Vault. A CLI denomina a branch principal do projeto como `production`; o alvo desta operação é o projeto DEV expressamente autorizado acima.

- **Gate final: exit 0, 49/49 sincronizadas, zero pendentes, zero não rastreadas.**
- As 48 entradas anteriores do histórico foram preservadas: fingerprint `51008c6a5a143ee70bb15dd88dfd7cf2`.
- Tabelas `payment_release_report_jobs` e `payment_release_report_job_events` criadas, vazias e com RLS ativo. `anon`/`authenticated` sem acesso; `service_role` com permissões esperadas.
- Sete funções H6 novas disponíveis, SECURITY DEFINER com search_path vazio, execução negada a `anon`/`authenticated`. Lease/fencing disponíveis; comportamento testado somente na cópia isolada.
- As 383 definições de funções pós-migration conferiram com a cópia testada. Objetos novos pertencem a `postgres` no Cloud e a `supabase_admin` na cópia; grants não administrativos equivalentes. ACLs anteriores preservadas.
- As **183 tabelas de dados anteriores**, excluindo o histórico que recebeu a entrada autorizada, mantiveram contagens e hashes. Na comparação de `payment_charges`, somente as três colunas aditivas foram excluídas do hash; todas permanecem NULL em todas as cobranças existentes.

| Registro financeiro | Antes | Depois |
| --- | --- | --- |
| Pedido #94 | Cobrança confirmada, pedido pago, bruto 399, comissão 20, reembolsado 0, líquido liquidado NULL | Idêntico |
| Pedido #171 | Cobrança confirmada, pedido marcado refunded, bruto 500, comissão 0, reembolsado na cobrança 0 | Idêntico; divergência histórica preservada |
| Cobranças / payment_records | 14 / 461 | 14 / 461, hashes iguais |
| Operações / recibos de estorno | 1 / 1 | 1 / 1, hashes iguais |
| Comissão / tarefas financeiras | 1 / 4 | 1 / 4, hashes iguais |
| Ledger: transações, entradas, outbox e políticas | 0 em cada tabela | 0 em cada tabela |

Manifesto completo, inventários e logs permanecem no diretório privado (`h6-operation-manifest.json`, `validation-report.json`, `restore-semantic-comparison.json`, `local-migration-comparison.json`, `remote-postvalidation.json`). Sem divergências relevantes ou bloqueios finais. Diferenças de ordenação das ACLs e de proprietário administrativo local/Cloud foram explicitamente verificadas, sem ampliar privilégios da aplicação.

Nenhum deploy, merge, alteração de variáveis Dokploy/Vercel, ativação de ledger, pagamento, estorno ou limpeza de fixtures. Migrations históricas intactas. Documentação atualizada localmente; sem push nesta operação. Publicação da aplicação e homologação financeira real permanecem gates separados.

# H6 — Migration #50 aplicada no Cloud DEV

Operação de 29/11/2026 (America/Sao_Paulo). Código aprovado: 9220a2b0bbfc02dbe84ee8648e5b9ea28ec8806b; branch fix/mercadopago-production-payment-readiness; PR #53; CI 46239563434 SUCCESS.

Projeto confirmado: Sistema-SaaS-PRO / zuysaglsyixtxszmrlex, PostgreSQL 17.11. Migration exclusiva: 20261129070433_h6_release_report_provider_contract.sql. SHA-256 7be64d7a1216168e232e49b0c1a7817d47718e49dbcb4286cc3d9511dbcd4044. Branch/SHA conferidos e working tree inicialmente limpa. Gate/dry-run: 49 aplicadas, somente #50 pendente, zero não rastreadas.

## Diagnóstico do backup

O dump anterior foi interrompido cedo demais; zero bytes não provava falha. A tentativa instrumentada percorreu o catálogo e demorou cerca de cinco minutos até iniciar a gravação do arquivo custom. Depois transferiu os dados e terminou com exit 0, assim como roles sem senhas. Não foi identificada causa exata da lentidão. Amostra independente pela mesma conexão TLS mostrou Supavisor, ClientRead e nenhum bloqueador; application_name foi configurado no cliente, mas o backend mostrou Supavisor. A conexão direta IPv6 não respondeu neste ambiente. Não foram alterados pooler, TLS ou configurações globais.

Script corrigido com verbose, conexão 30s, lock wait 60s, autenticação não interativa, stderr contínuo sanitizado, atividade a cada 15s, timeout global 15min (terceiro argumento opcional em milissegundos), limpeza de subprocessos e sessão de snapshot, preflight Docker/imagem/versão/disco. Partiais nunca são considerados backups válidos.

## Backup novo e restauração

Diretório privado com ACL restrita, fora do Git: C:\Users\emers\Supabase-Backups\H6-50-20261129-observed. Backup anterior não reutilizado; somente o CA existente foi copiado. Snapshot REPEATABLE READ READ ONLY, custom dump completo, TLS verify-full.

| Arquivo | Bytes | SHA-256 |
|---|---:|---|
| database.dump | 4651889 | 1cb254b163e762e313df0606789e378c497b672a1ad87f402be20ca3cc1600c9 |
| roles.sql | 6173 | 21ecee573ed53e98826f75159c71f758008267e84ce5b71c6f20e586e5e59fb4 |
| source-snapshot.json | 297 | 6371b0b8fe5c2a230197d0f165ef2cdf42960e8b847d701939fa38547c302d76 |
| database-contents.list | 333689 | a0275b362ad66b6f4e32eaca86950c784484935525db5f5a8ce8bc35d1787db0 |

Catálogo legível com 3.467 entradas. Restauração transacional exit 0 em h6-50-backup-restore, supabase/postgres:17.11.0.011, network none, sem portas ou mounts, tmpfs. Banco ativo não restaurado. Contagens iguais ao snapshot: 322 tenants, 572 lojas, 872 pedidos, 318 usuários Auth, 49 migrations, 401 FKs, 1.475 constraints, 164 tabelas RLS, 359 funções, 83 triggers; 46 policies e zero FKs não validadas. Inventário ampliado: 186 tabelas e 383 funções. Corpos de funções, RLS e ACLs equivalentes entre remoto e cópia antes da migration.

Seis tabelas operacionais apresentaram diferenças posteriores ao snapshot, já antes da migration: integration_connections, marketplace_financial_bill_entries, marketplace_financial_settlements, marketplace_financial_sync_runs (+4), order_financial_projection_revisions (+1), order_financial_projections. São atividade concorrente anterior à aplicação, não efeitos atribuíveis ao SQL da #50. Não houve intervenção nesses dados.

## Teste e aplicação

#50 aplicada primeiro na cópia restaurada, exit 0. Testes transacionais com rollback confirmaram grants restritos, fencing com lease nulo rejeitado, retry de unknown bloqueado e estado histórico preservado. Repetidos gate e hash imediatamente antes da aplicação remota.

Aplicação oficial: npx.cmd supabase db push --remote=zuysaglsyixtxszmrlex --skip-vault --yes. Exit 0, somente #50, sem seeds, roles ou Vault. A CLI chama o ambiente principal desse projeto de production; o projeto alvo é o DEV expressamente autorizado.

Gate final: exit 0, **50/50**, zero pendentes e zero não rastreadas. Colunas provider_report_id, provider_report_status, period_timezone, creation_outcome e diagnostic presentes; diagnostic no histórico. RPCs finish_release_report_job_v2 e retry_rejected_release_report_job SECURITY DEFINER/search_path vazio, EXECUTE somente postgres/service_role. RLS ativo; anon/authenticated sem SELECT nas tabelas H6.

## Integridade financeira

- #94: confirmado, bruto 399, tarifa 4, líquido 375 centavos; hash integral antes/depois c9557fd496726091bf6d115032ea4055.
- #171: confirmado, bruto 500, tarifa/líquido NULL; divergência histórica do pedido refunded preservada; hash integral antes/depois 06ed0a92f4270944a07ec4a5eb07d3c3.
- Job 5ab644c0-5b4f-4cc2-a886-b5b869b6fb0d: status unknown, creation_outcome unknown, IDs de tarefa/relatório NULL, creation_requires_provider_confirmation. Nenhuma promoção artificial.
- As 49 migrations anteriores permanecem registradas. Histórico H6 anterior preservado; 42 eventos na leitura pós-aplicação.

Sem deploy, merge, flags, ledger remoto, pagamentos, estornos, novos relatórios, limpeza de fixtures ou edição de migrations históricas. Documentação e correção do script permanecem locais nesta operação; backups e logs não foram publicados. Deploy continua gate separado.

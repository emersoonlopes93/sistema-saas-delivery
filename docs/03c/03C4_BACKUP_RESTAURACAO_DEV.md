# Evidências de backup e restauração — 03C.4

## Atualização pré-idempotência — 10/11/2026

Backup lógico novo, privado e fora do Git foi criado após o incidente de fixtures e antes de qualquer aplicação da migration `20261109234459`. O snapshot consistente registrou: tenants 321, lojas 571, zonas 154, pedidos 597, usuários Auth 316, migrations 18, FKs 69, constraints 302, tabelas com RLS 49, funções 19 e triggers 13. `pg_dump --format=custom --snapshot` e `pg_dumpall --roles-only --no-role-passwords` concluíram com código 0 via TLS `verify-full`; os logs privados não contêm senhas.

O dump foi restaurado com código 0 em `supabase/postgres:17.11.0.011`, PostgreSQL 17.11/PostGIS 3.3.7, no container descartável `saas-03c4-backup-restore`, rede `none`, zero portas e zero mounts. A validação pós-restore retornou código 0: todas as contagens acima e 22 policies coincidiram com o snapshot; não há FKs não validadas. Checksums SHA-256, manifesto, catálogo do archive e evidências de restore permanecem somente no diretório privado de backup. O dump inclui banco lógico, roles sem senhas e metadados PostgreSQL de `public`, `private`, `auth`, `storage` e migrations; não inclui objetos binários do Storage nem configurações externas de Auth/API/SMTP/JWT/Vault. A restauração do banco lógico é recuperável; a recuperação integral da plataforma não foi alegada.

O backup é um ponto de recuperação auditado, não autorização para restauração do DEV. Nenhuma fixture histórica foi removida, nenhum dado comercial foi alterado e a migration de idempotência ainda não foi aplicada.

### Resultado posterior da aplicação autorizada

Após pré-check repetido e dry-run exclusivo, a migration `20261109234459` foi aplicada uma vez no DEV autorizado com exit code 0. O backup acima não foi usado para restaurar nem sobrescrever o DEV. Pós-checks de leitura confirmaram 19 migrations, tabela de solicitações vazia, RLS e grants esperados, além da preservação das contagens comerciais e das fixtures históricas. Esse resultado não amplia a cobertura do backup para binários Storage ou configurações externas.

Registro de 09/11/2026. Ambiente autorizado: `Sistema-SaaS-PRO`, projeto `zuysaglsyixtxszmrlex`. **Backup lógico restaurado e comparado localmente. Recuperação integral da plataforma ainda não comprovada.** Em etapa posterior autorizada pelo proprietário, a migration `20261109055653` foi aplicada no DEV após verificação dos hashes do backup, histórico e dry-run; pré/pós-checks em `STATUS_DO_PROJETO.md`. Não houve reset, limpeza de dados nem alteração de checkout. O roteiro abaixo é registro histórico do preparo.

## Preparação e diagnóstico

- Docker Desktop/Engine 29.9.2, Compose 5.6.1, daemon Linux: 4 CPUs e 3.010.027.520 bytes de memória disponíveis; unidade C: tinha aproximadamente 299 GB livres. Cliente PostgreSQL 17.11 em imagem `postgres:17.11-bookworm`; imagem `supabase/postgres:17.11.0.011` baixada, digest `sha256:7bd84e6a1d5322c7b864b9751873a0ac50f48df3f20a776e88114eadb2948fc0`. Verificação sem rede confirmou PostgreSQL 17.11, controle PostGIS e scripts base de auth/storage. Ainda não foi iniciado container de restauração com dados.
- Conexão local configurada aponta ao Session Pooler de `zuysaglsyixtxszmrlex`, porta 5432 e banco `postgres`. Não expor URL, senha ou logs de dados. Foi criada pasta fora do Git `C:\Users\emers\Supabase-Backups\Sistema-SaaS-PRO-20261109-063019` com ACL NTFS restrita ao usuário atual.
- A primeira conexão com `sslmode=verify-full` falhou porque a CA privada Supabase não consta no repositório de confiança padrão da imagem. A CA foi obtida pelo proprietário no painel e a conexão posterior passou com verificação de identidade, conforme [documentação Supabase](https://supabase.com/docs/guides/platform/ssl-enforcement).
- Dump e contagens coletados no mesmo snapshot PostgreSQL em 09/11/2026 às **12:40:52 BRT** (15:40:52 UTC); `pg_dump --format=custom --snapshot` EXIT0, `pg_dumpall --roles-only --no-role-passwords` EXIT0, sem warnings. Roles têm snapshot independente. Dump inclui objetos/dados de public, private, auth, storage e supabase_migrations; arquivos binários do Storage e configurações externas não são incluídos.
- `.gitignore` protege arquivos `.dump`, `.backup`, `.pgpass`, `.sql.gz`, `*.backup.sql`, `*.dump.sql` e diretório `/backups/`; migrations `.sql` comuns continuam versionáveis. A proteção principal é manter dados fora do repositório, com ACL privada; nunca publicá-los como artifact ou commit.

## Método e limites a verificar

O [guia oficial](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) separa roles, schema e dados e observa que o dump padrão da CLI exclui schemas gerenciados; histórico `supabase_migrations` exige tratamento específico. Aqui foi executado [pg_dump PostgreSQL 17](https://www.postgresql.org/docs/17/app-pgdump.html) do banco inteiro em formato custom, com `--snapshot`, sem exclusões de schemas ou ACLs. O helper `scripts/backup-dev-snapshot.cjs` manteve transação REPEATABLE READ READ ONLY aberta e coletou contagens/metadados no mesmo snapshot. Roles foram exportadas separadamente por `pg_dumpall --roles-only --no-role-passwords`; não compartilham snapshot nem incluem senhas. O helper valida projeto/host, recebe senha por stdin, usa CA em `verify-full`, não sobrescreve backups e marca saídas incompletas `.partial`.

Uma restauração SQL de banco não recria objetos binários do Storage, configurações de autenticação, chaves JWT, secrets externos ou chaves de criptografia automaticamente. Metadados `storage`, dados `auth` e histórico de migrations devem ser inspecionados no dump e testados na restauração. O caminho de recuperação da infraestrutura Supabase deve ser validado separadamente; não confundir restauração lógica em PostgreSQL isolado com recuperação integral da plataforma.

O destino foi o container descartável `saas-03c4-backup-restore`, imagem `supabase/postgres:17.11.0.011`, PostgreSQL17.11, rede `none`, sem portas ou bind mounts; dados restaurados em tmpfs. A identidade do container, `current_database()` e socket Unix foram conferidos antes do restore. O arquivo de roles foi adaptado apenas para omitir `CREATE ROLE` de 14 roles preexistentes; 2 roles faltantes, todos os ALTER e GRANT foram executados localmente sob transação. `psql --single-transaction -v ON_ERROR_STOP=1` e `pg_restore --single-transaction --exit-on-error`: EXIT0 ambos. Logs sem ERROR/FATAL/WARNING. O container permanece isolado para auditoria; tmpfs não é armazenamento durável.

Comparação com o snapshot, via `scripts/verify-dev-backup-isolated.cjs`, EXIT0: tenants 319=319, lojas 568=568, zonas 154=154, pedidos 597=597, usuários Auth 312=312, migrations 17=17. Em public/private/auth: FKs 63=63, constraints 277=277, tabelas com RLS 46=46, funções 16=16 e triggers 11=11. Policies public/private/auth/storage: 22 no catálogo do dump e 22 restauradas. Zero FK não validada. Os counts e o sucesso transacional não comprovam conteúdo/semântica de cada objeto, login ou funcionamento integral dos serviços.

Uma segunda restauração transacional independente em `saas_03c4_restore_2` também concluiu com EXIT0 e a mesma comparação sem divergências. Antes dessa restauração foram conferidos explicitamente hostname `b261825632b3` (prefixo do ID do container), rede `none`, zero portas e mounts, nome do banco e conexão por socket Unix. O dump de roles já havia sido restaurado no mesmo cluster isolado. Não houve sobrescrita da primeira restauração.

| Arquivo privado | Bytes | SHA-256 |
| --- | ---: | --- |
| database.dump | 1290316 | `fc88f865c2e262e684dde52d72491b51a9f777be51875284898cc2df743f5cba` |
| roles.sql | 6173 | `1dbd7bb3b50212cba536ce5fd32dc6c6eca18d077620dad1248cab62086d6d04` |
| source-snapshot.json | 293 | `372fc3aa066dff5409bf0fad62fd0c9f285b9da39d9bca2e3f159678158ac0bd` |
| database-contents.list | 70631 | `0d52a17b30e20188922a4065acb957a50b74982838c6c873e8e1825982a8bfaa` |
| roles.restore-local.sql | 6859 | `f23488c9ac5dc27e428c1421c98a1afa18a045d53e4299e2a939b42875dabaeb` |
| restore-roles.log | 3033 | `b2f387ea06bc3ea3f8cc3d9285253495dc7f3fbb1845a63e2e2fb0bb3c8750fe` |
| restore-database.log | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| validation-report.json | 1784 | `0fc906562fae620e19fde12e0fca2636b8459b0bc19eb86dc8373dc395580fd3` |
| validation-report-second.json | 1784 | `eed4f0a4c270598d80bf524c117a0179178433ee8feea0addb715e57c47cf979` |
| restore-database-second.log | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |

Os três logs de dump/snapshot têm zero bytes e SHA-256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`. Certificado público e configuração temporária de senha do container não são arquivos de backup e não foram publicados. Senhas de roles do DEV não constam no dump global; binários do Storage, configurações Auth/API/JWT, segredos externos e chave raiz de criptografia/Vault requerem plano próprio. O backup restaura o banco lógico conforme os testes acima, mas **não comprova recuperação completa da plataforma Supabase**.

## Plano futuro — somente após backup restaurado e pré-checks

1. Confirmar explicitamente o projeto `zuysaglsyixtxszmrlex`, verificar versão PostgreSQL/PostGIS disponível e histórico remoto.
2. Conferir SHA-256 da proposta homologada `supabase/migrations/proposals/20261109055653_geographic_delivery_areas.sql` (`1455b160dea08c96853a3f488ad07ceeb3d525e515171c01c5465f5ed0b09a0d` em 09/11/2026) contra o arquivo exato a executar. O arquivo precisa de revisão independente e de promoção controlada ao diretório de migrations; não alterar migrations já aplicadas.
3. Preparar dry-run que liste apenas a migration aprovada; verificar ponto de recuperação recuperável, roles/extensões, privilégios, impacto e compatibilidade. Interromper se aparecer qualquer migration adicional ou diferença de hash/projeto.
4. Somente após cumprir condições e autorizações, executar transacionalmente a proposta; verificar extensão PostGIS 3.3.7 instalada em `extensions`, tabelas `delivery_areas`, `delivery_area_modes`, `delivery_area_audit`, RLS, grants e triggers.
5. Comparar contagens de tenants, lojas, zonas, pedidos e usuários com o pré-check, considerando escritas legítimas; confirmar `create_public_order` inalterada e checkout LEGACY. Validar guards e isolamento de ponta a ponta antes de integração comercial.
6. Em erro, interromper e avaliar rollback transacional e logs. Não executar reset ou DROP CASCADE. Recuperação de dados exige procedimento testado e autorização apropriada; não supor backup automático nem restauração de Storage/Auth/JWT por um dump parcial.

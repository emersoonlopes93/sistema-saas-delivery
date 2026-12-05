# INFRA-DEV-01 — Ensaio Cloud → Self-Hosted DEV

**Evidências coletadas em 05/12/2026. Estado: restauração de ensaio concluída; cutover não executado e ainda bloqueado.** O Supabase Cloud continua oficial. Este documento registra somente as ações deste incremento; não promove outros MVPs nem substitui suas homologações.

## 1. Escopo, conectividade e infraestrutura

O pedido INFRA-DEV-01 autorizou exportação e restauração exclusivamente no novo DEV, condicionadas à identificação e ausência de dados preexistentes. Esses requisitos foram confirmados antes da importação.

| Item | Origem | Destino do ensaio |
| --- | --- | --- |
| Identidade | `Sistema-SaaS-PRO`, `zuysaglsyixtxszmrlex` | Dokploy `Projeto SaaS Delivery DEV`, Compose `BgFiEeadHMmfz1wMVgQRi` |
| Endpoint | `https://zuysaglsyixtxszmrlex.supabase.co` | `https://supabase-dev.kigula.dpdns.org` |
| PostgreSQL efetivo | **17.11** | **17.6**, imagem `supabase/postgres:17.6.1.136` |
| Auth efetivo, consultado por health autenticado | `v2.199.0` | `v2.189.0` |
| Storage | Schema Cloud com versionamento/lifecycle mais recentes | `supabase/storage-api:v1.60.4` |
| Gateway | Cloud | Envoy `v1.39.0` |
| Host / arquitetura | Cloud `us-west-2` | `cp-net`, Ubuntu 24.04.4, `aarch64` |

O conector Dokploy confirmou projeto e Compose, mas não oferece execução de comandos ou consulta detalhada de Compose. O proprietário instalou uma chave SSH temporária no host; a conexão foi estabelecida com validação da impressão digital fornecida por ele, `StrictHostKeyChecking=yes` e arquivo dedicado de hosts conhecidos. A chave tem restrições de encaminhamento e expira em **07/12/2026 00:00 UTC**. A chave privada permanece fora do repositório.

O container foi identificado também pelo label de diretório Compose: `/etc/dokploy/compose/projeto-saas-delivery-dev-supabase-swbhsd/code`. Antes da escrita: **0 tabelas públicas, 0 usuários Auth, 0 buckets e 0 objetos**. PostgreSQL e Supavisor têm `PortBindings={}`; nenhuma porta de banco foi publicada. Firewall, autenticação e outros projetos não foram alterados.

`git fetch --prune origin`, status, branches/worktrees e PRs abertas foram consultados. A PR #62/MVP-17.1.1 e o worktree original com alterações locais foram preservados. Alterações deste incremento estão em `infra/infra-dev-01-self-hosted`, worktree `C:\Projetos\Sistema-SaaS-INFRA-DEV-01`, criado de `origin/main@77515bf`.

## 2. Inventário e backup

| Medida | Snapshot da origem | Destino restaurado |
| --- | ---: | ---: |
| Usuários Auth | 318 | 318 |
| Identidades Auth | 318 | 318 |
| Tenants | 322 | 322 |
| Lojas | 572 | 572 |
| Pedidos | 968 | 968 |
| Migrations de aplicação | 57 | 57 |
| Objetos Storage | 80 | 80 |
| Conteúdo físico Storage | 843.203 bytes | 843.203 bytes |
| Segredos Vault | 0 | 0 |

O inventário privado inclui 215 tabelas nos schemas de aplicação/Auth/Storage/histórico, contagens por tabela, colunas internas, roles sem senhas, RLS, policies, constraints, índices, sequences, triggers, publicações, configurações Auth e definições dos buckets. O dump completo preserva também as definições e grants. Configurações sensíveis e material de recuperação não foram incorporados à documentação ou ao Git.

Diretório local protegido: `C:\Users\emers\Supabase-Backups\INFRA-DEV-01-20261205`. Sua ACL foi restringida ao proprietário e `SYSTEM`. Há uma cópia protegida dos artefatos operacionais na VPS em `/root/pedehub-infra-dev01-20261205`, além da cópia fora da VPS.

Supabase CLI **3.5.0**, versão e `db dump --help` verificados. Foram gerados separadamente roles, schema e dados com `--use-copy`, além de **schema e dados de `supabase_migrations`**, que o dump comum exclui. Os comandos/dry-runs oficiais foram preservados privadamente. Um dump custom completo complementar também foi exportado; **não foi usado para sobrescrever indiscriminadamente os schemas internos do destino**.

| Artefato | Bytes | SHA-256 |
| --- | ---: | --- |
| `source-full.dump` | 6.094.802 | `ef1e3aec38c8cdd6dd8b84553c403eddfe9a8eba956a11e4687271b9cec8b4d8` |
| `official-export/platform-schema.sql` | 1.674.988 | `8836458be3033aac2183029b2005cbbe14f3b2a825d6669f2233731bf6d02073` |
| `official-export/platform-data.sql` | 31.284.928 | `860fb1d2dd25df3e5e20b3161d058a1d9724e43498177932360a07f5f9eee50a` |
| `official-export/platform-migrations.sql` | 1.531.687 | `542b9002418919c4c881b323ed548540f76428680e778cbdae7fd7e028e11721` |
| `target-trial-verified.tar.gz.gpg` | 4.477.184 | `9405d6762a0a6c26443a0475268dfdab9665897da4231c4c1e01a94f86d074fd` |

O arquivo custom foi inspecionado por `pg_restore` em Docker com cliente **PostgreSQL 17.11**, sem conexão a outro banco. Não foram criadas novas migrations SQL. A restauração de ensaio foi feita somente no destino identificado, cuja versão efetiva é 17.6.

## 3. Restauração e diferenças de serviços

O estado inicial do destino foi salvo em `target-before.dump`, roles e inventário de configurações. PostGIS **3.3.7 em `extensions`** e btree_gist **1.7 em `public`** foram habilitados conforme a origem; extensões e configurações próprias do destino foram preservadas.

A carga final utilizou `psql --single-transaction -v ON_ERROR_STOP=1`, com roles filtradas pela CLI, schema de aplicação, histórico separado e dados compatíveis. Triggers ficaram suspensos somente durante a carga e foram reativados. A primeira tentativa, com `postgres`, falhou por permissão em `storage.buckets_vectors` e foi integralmente revertida; a ausência de dados foi reconfirmada. A segunda concluiu com a role **preexistente** `supabase_admin`, sem trocar senhas ou criar privilégios artificiais. As 57 migrations **não foram reaplicadas**.

As diferenças foram tratadas explicitamente, com originais intactos no backup:

- As tabelas/colunas Auth mais recentes ausentes no destino tinham **zero linhas** nas cargas afetadas: SCIM, recovery codes MFA, OAuth customizado, tokens de uso único e SAML. Contas, identidades, hashes de senha, fatores MFA, sessões e vínculos foram preservados.
- Os campos adicionais de buckets tinham apenas `NULL` ou `versioning_status=DISABLED`. A origem tinha **0 objetos versionados, marcadores de exclusão ou arquivados** e **0 configurações lifecycle**. Nenhum dado não padrão foi descartado para forçar a carga.
- Triggers internos de lifecycle/versionamento não foram transplantados para uma versão de Storage que não os implementa. Os triggers internos do serviço de destino foram mantidos.
- Policies customizadas de Storage foram restauradas. A origem tinha **0 tabelas** na publicação `supabase_realtime`; essa configuração foi preservada. O teste Realtime realizado é de **broadcast**, não comprova CDC de tabelas sem publicação.

Os manifests e relatórios privados registram as adaptações e a carga original. Alterações futuras das versões Auth/Storage exigem avaliação própria; este ensaio não atualizou imagens dos serviços.

## 4. Storage e criptografia

| Bucket | Visibilidade | Objetos |
| --- | --- | ---: |
| `catalog-images` | Privado | 73 |
| `store-branding` | Público | 7 |
| `support-attachments` | Privado | 0 |

Os arquivos foram baixados pela API oficial, guardados fora do Git e importados pela API Storage do destino. Os registros `storage.objects` não foram pré-carregados para depois conflitar com uploads. Após o upload, IDs, ownership, timestamps e metadados foram reconciliados; as **versões físicas geradas pelo destino foram preservadas** para manter o vínculo com seus arquivos.

**80/80 downloads do destino** tiveram tamanho e SHA-256 idênticos à origem. Acesso público funcionou, acesso público a bucket privado foi negado e URL assinada privada foi baixada e conferida. Não foram encontradas referências ao hostname antigo do Cloud nos dados exportados de aplicação/Auth/Storage; o histórico SQL é um artefato separado e não recebe substituições textuais indiscriminadas.

Vault sem segredos na origem. **6 campos criptografados de integrações/pagamentos foram descriptografados com sucesso**, sem expor plaintext ou consultar provedores. O material de criptografia da API atual foi preservado privadamente, para futura promoção coordenada, sem alterar os serviços em uso.

## 5. Validações executadas e limites

| Verificação | Resultado |
| --- | --- |
| Conteúdo de tabelas antes dos testes de Auth | **202/202** tabelas compatíveis: quantidade e SHA-256 dos registros ordenados iguais ao dump |
| Integridade referencial | **472 FKs** conferidas por consultas aos dados, inclusive após carga com triggers suspensos |
| Segurança de tabelas | **177/177** tabelas públicas com RLS; **47 policies** de aplicação/Auth/Storage; 0 constraints de negócio não validadas |
| Consistência financeira | 0 transações de ledger com soma de lançamentos diferente de zero |
| Histórico | Gate **57/57**, 0 pendentes, 0 não rastreadas |
| Auth e API local contra destino | **27 verificações aprovadas** |
| Pedido de teste | Criação cash/pickup de R$ 30,00, item e replay idempotente aprovados em fixture transacional com `ROLLBACK`; base continuou com 968 pedidos |
| Storage | 80 arquivos conferidos; público/privado/assinatura aprovados |
| Integrações | 6 campos criptografados legíveis; nenhuma operação financeira externa |
| Realtime | Subscription e broadcast com retorno ao próprio canal aprovados |
| Saúde após restauração e backup | 11 containers do Compose saudáveis; nenhum permaneceu pausado |
| Build e testes do repositório | `pnpm.cmd install --frozen-lockfile`, `pnpm.cmd -r run build`, `pnpm.cmd test`, `node scripts/check-env-docs.cjs`, `git diff --check` aprovados; suite API com 454 testes |

As 27 verificações incluem login de conta **restaurada por magic link gerado administrativamente sem envio de e-mail**, identidade, RLS anônimo/cross-tenant, readiness, menu/checkout, categorias, produtos, combos, pedidos, PDV, KDS, estoque e finanças. Cadastro administrativo isolado, login por senha, recuperação por link gerado sem envio, alteração de senha e novo login foram exercitados; a conta temporária foi excluída.

O primeiro contexto escolhido não tinha módulo PDV no plano e foi corretamente bloqueado. O fluxo completo foi então executado com uma conta operacional restaurada cujo plano já permitia os módulos, sem alterar suas permissões ou assinaturas. Não foram concedidos memberships a usuários da plataforma.

Os testes da API foram executados **localmente**, vinculados ao loopback, usando o código da branch e o destino restaurado. Timers foram desativados no processo de teste e saídas HTTP a outros hosts foram bloqueadas. Isso **não é deploy da API ou dos frontends**, nem homologação visual nos domínios publicados. As sessões e timestamps Auth gerados pelos testes são alterações esperadas do ensaio; o comparativo integral de 202 tabelas precede esses testes. Não houve captura da senha pessoal de um usuário existente.

### Pendências reais de Auth

- Destino: SMTP configurado como **`supabase-mail:2500`**, com valores de exemplo, sem serviço correspondente em execução. Consulta DNS dentro da rede do Storage falhou (`EAI_AGAIN`). **Entrega de e-mails e cadastro público com confirmação não estão homologados.**
- Destino: `GOTRUE_SITE_URL=https://pedehub.vercel.app`; a allowlist ainda contém o hostname provisório `sslip.io` e localhost. É necessário preparar os callbacks do Merchant (`/auth/callback`, incluindo `next`) e recuperação do Storefront (`/menu/...`) nas origens corretas, com padrões limitados aos domínios autorizados.
- Origem: Auth com autoconfirmação ligada e SMTP Cloud não configurado; o SMTP próprio da API é uma configuração distinta. Não copiar configurações cegamente nem assumir equivalência com o template novo.

Nenhum e-mail real foi enviado. Os SMTP/redirects próprios do destino não foram alterados nesta etapa. A validação ponta a ponta de e-mail, dos frontends e de dispositivos permanece necessária antes do cutover.

## 6. Ajustes de código e configuração preparados

`environment-guard.ts` mantém o fluxo Cloud e acrescenta:

```dotenv
APP_ENV=dev
SUPABASE_HOSTING=self-hosted
SUPABASE_URL=https://supabase-dev.kigula.dpdns.org
EXPECTED_SUPABASE_URL=https://supabase-dev.kigula.dpdns.org
EXPECTED_SUPABASE_PROJECT_REF=
ENV_GUARD_STRICT=true
WEB_PUSH_ENABLED=false
WEB_PUSH_WORKER_ENABLED=false
FINANCE_LEDGER_POSTING_ENABLED=false
INTEGRATIONS_WORKER_ENABLED=false
NINE9FOOD_FINANCIAL_API_ENABLED=false
NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false
NINE9FOOD_FINANCIAL_WORKER_ENABLED=false
```

Self-Hosted exige pin de origem HTTPS, sem credenciais/path/query/fragmento, e coincidência exata de host/porta. Um project ref Cloud configurado continua sendo validado e não é ignorado. O DEV Self-Hosted é bloqueado em `APP_ENV=production`; a exceção de Pix real do Cloud DEV **não foi estendida** ao destino.

As chaves **`sb_publishable_*` e `sb_secret_*` do novo gateway foram testadas** com Auth, REST, Storage e Realtime. O código existente também mantém aliases de chaves legadas. Chaves privilegiadas continuam exclusivas do backend.

**Configuração oficial observada, não alterada:** a API atual usa `APP_ENV=development` (alias aceito pelo guard), `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false` e `FINANCE_LEDGER_POSTING_ENABLED=false`. Entretanto, `INTEGRATIONS_WORKER_ENABLED`, `NINE9FOOD_FINANCIAL_API_ENABLED`, `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED` e `NINE9FOOD_FINANCIAL_WORKER_ENABLED` estavam **`true`** no inventário do serviço oficial. Isso não foi ativado por este incremento. Os testes locais usaram `APP_ENV=dev` e essas flags desligadas; a futura janela de corte precisa contemplar os workers já ativos, sem presumir uma origem sem escritas automáticas.

Merchant Web, Storefront e Platform Admin precisarão receber a URL/chave pública do destino somente no gate de deploy. API e ambiente local precisam da URL, chave pública, chave administrativa e do pin novos, preservando separadamente as chaves de criptografia. Scripts Cloud existentes continuam apontando ao Cloud; não foram redirecionados implicitamente.

O gate ganhou alvo separado por SSH, com host, hostname e container DEV fixados, consulta somente leitura e chave/hosts conhecidos obrigatórios:

```powershell
node scripts/migration-gate.cjs --target=self-hosted-dev --ssh-key=<caminho-local> --ssh-known-hosts=<caminho-local> --json
```

A API atual e o gateway têm acesso à rede `dokploy-network`. Transporte interno pode ser otimizado posteriormente, mas **`SUPABASE_URL` não deve ser simplesmente trocada por hostname interno**: os clientes atuais usam essa base também para URLs de Auth/Storage entregues ao navegador. O ensaio utilizou o endpoint público HTTPS e validou as URLs assinadas correspondentes.

## 7. Desempenho observado

Teste curto deste computador Windows: HTTPS sequencial em `GET /rest/v1/orders?select=id&limit=1`, acesso administrativo somente leitura, 1 warmup excluído e 10 amostras por ambiente; todas HTTP 200.

| Ambiente | p50 | p95 |
| --- | ---: | ---: |
| Cloud | 247,8 ms | 597,2 ms |
| Self-Hosted | 10,6 ms | 20,7 ms |

É uma baseline de uma consulta pequena e de uma localização de rede, não teste de carga, capacidade da VPS ou garantia para todos os fluxos.

## 8. Backups recorrentes e recuperação

Instalados no **destino DEV**:

- `/usr/local/sbin/pedehub-infra-dev01-backup`, correspondente a `scripts/infra-dev01-backup.sh`.
- `pedehub-infra-dev01-backup.service` e `.timer`: diariamente **03:15 America/Sao_Paulo / 06:15 UTC**, persistente. Primeira próxima execução em 06/12/2026.
- Arquivos em `/var/backups/pedehub-supabase-dev`, protegidos, com criptografia GPG AES-256, manifest de hashes e verificação de leitura/decriptação.

O job identifica host/container/mount, bloqueia concorrência e pausa **somente o Storage do destino** enquanto captura o banco e os arquivos físicos. Despausa antes da compressão/criptografia, com trap e recuperação adicional do systemd. Inclui banco, roles, Storage, Compose e configurações de containers; credenciais ficam dentro do arquivo criptografado. Não depende da chave SSH temporária para executar localmente na VPS.

O primeiro arquivo foi copiado para o computador, fora da VPS. Ele foi decriptado e seus hashes conferidos; o banco foi restaurado transacionalmente no database temporário `infra_dev01_backup_verify`, **no mesmo destino autorizado**. Contagens: **318 usuários, 968 pedidos, 57 migrations, 80 objetos**; o database temporário foi removido após a validação. O material local de recuperação da criptografia está protegido fora do Git.

**Pendente:** definir receptor durável e credenciais para a **cópia externa recorrente**. A cópia externa atual é comprovada, mas o timer ainda gera backups somente na VPS. Não há alegação de DR/offsite recorrente concluído. Monitoramento, retenção e teste periódico de restauração devem acompanhar a configuração desse receptor; o job não apaga backups automaticamente.

## 9. Plano de cutover e rollback — não executado

1. Resolver SMTP e redirects do destino, definir cópia externa recorrente e validar os fluxos com frontends locais/ambiente isolado. Fixar as versões aprovadas do stack e comprovar recuperação do backup externo.
2. Preparar matriz coordenada de variáveis dos quatro serviços e ambiente local, sem modificar serviços em uso; registrar os valores anteriores em cofre/backup privado. Preservar chaves de integração, separar chaves públicas/administrativas e manter flags sensíveis desligadas.
3. Obter **autorização específica para cutover** somente após a validação completa. Merge, migration, deploy e ativação comercial continuam gates independentes. Este relatório não concede nenhum deles.
4. Na janela aprovada, bloquear novas escritas no sistema oficial, incluindo API/BFFs, workers, webhooks, acesso direto de clientes autenticados e rotinas administrativas. Pausar origem/consumo de eventos e registrar filas/offsets para posterior replay idempotente. Não basta desligar somente a interface.
5. Confirmar ausência de escritas e tarefas em voo. Exportar snapshot final consistente, histórico e inventário de Storage; reconciliar a diferença desde o ensaio. Fazer backup também do destino de ensaio antes de substituí-lo. Não usar a cópia deste ensaio como snapshot final.
6. Restaurar/reconciliar destino com transação, interrupção em erro e validação completa de dados, arquivos, grants, FKs, ledger, sequences e histórico. Não reaplicar migrations sobre schema já restaurado. A adaptação deve falhar se surgirem valores não padrão nas colunas incompatíveis.
7. Promover API e três frontends de forma coordenada, conferir variáveis, sessão e smoke tests antes de liberar escrita. Invalidar sessões Cloud e exigir novo login; JWTs e chaves são diferentes. Tratar também sessões de refresh/BFF copiadas e sessões criadas no ensaio, sem revogação prematura no ambiente oficial.
8. Liberar escrita em um único ambiente, observar erros/latência/filas e conferir novos pedidos, estoque, histórico financeiro e uploads. Integrações financeiras reais permanecem bloqueadas até seu gate próprio.

**Rollback antes de novas escritas:** manter o Cloud preservado, reverter coordenadamente URL/chaves dos serviços, repetir smoke e só então liberar o ambiente escolhido. **Rollback após novas escritas no Self-Hosted:** bloquear ambos, salvar banco/Storage/filas, levantar delta de pedidos, movimentos, usuários e uploads, reconciliar por IDs/idempotência e validar antes de reabrir o Cloud. Trocar apenas variáveis perderia dados e não é um rollback aceitável. Os tempos RTO/RPO finais dependem do ensaio dessa reconciliação e do receptor externo escolhido.

## 10. Entrega e referências

Restauração de ensaio, arquivos, verificações e ajustes locais foram entregues. Permanecem abertos **SMTP/redirects reais, cópia externa recorrente e homologação completa dos frontends/e-mails**. Portanto, **cutover não está liberado e sua autorização não foi solicitada**. Sem merge, push, deploy da API/frontends, mudança das variáveis em uso, exclusão do Cloud ou ativação comercial.

Procedimentos oficiais consultados: [restaurar Platform em Self-Hosted](https://supabase.com/docs/guides/self-hosting/restore-from-platform), [transferir objetos do Storage](https://supabase.com/docs/guides/self-hosting/copy-from-platform-s3). Foram usados o dump filtrado e importação por API, com compatibilidade validada, sem cópia direta de arquivos Cloud para o backend do Storage.

O Trello foi mantido sem alterações nesta execução: o pedido solicita entrega técnica/documental e não determinou publicação de comentários ou mensagens. A evidência consolidada está neste relatório e nos documentos de status/roadmap/matriz.

# INFRA-DEV-01 — Migração e pré-requisitos de cutover DEV

> **06/12/2026 — INFRA-DEV-01 concluída e Self-Hosted oficial DEV:** PR #63 squash integrada em `56eb61d`, árvore equivalente ao HEAD aprovado e CI pós-merge [47669103241](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47669103241) aprovada. API e três frontends publicados nesse commit; nova sessão/refresh/logout, MFA, catálogo/imagens/cardápio, pedidos/PDV/KDS/admin aprovados. 984 pedidos preservados; backup R2 verificado e monitor saudável. Cloud preservado para recuperação, sem uso operacional pelos serviços oficiais. Runtime production/dev, pins/guard estritos, Pix sandbox e checkout/workers desligados. Sem ativar manutenção/inbox/fence. Main incorporada à mesma Draft PR #64; performance ainda não integrada nem publicada, CI do resultado vinculada à PR para revisão. [Relatório efetivo](INFRA_DEV_01_FECHAMENTO_DEV.md). Este estado substitui as pendências históricas de publicação/fence/integração da #63 abaixo.


> **06/12/2026 — decisão vigente: finalização simplificada DEV.** O proprietário dispensou fence absoluto, intervenção administrativa Cloud e ativação obrigatória de manutenção/inbox neste DEV. API oficial e Storefront usam Self-Hosted; Merchant/Admin publicados ainda usam Auth Cloud. Consolidação autorizada concluída: 984 pedidos no destino, mantendo os 974 anteriores e importando 10 da origem com vínculos; seis números internos importados ajustados, sem sobrescrita. Novo checkpoint cifrado verificado no R2. Financeiro sandbox/checkout e workers desligados. Revisão/integração #63, publicação coordenada e CI da #64 sobre a main resultante continuam etapas distintas. [Estado efetivo, evidências e plano](INFRA_DEV_01_FECHAMENTO_DEV.md). **Esta decisão substitui os NO-GO/requisitos de janela estrita e declarações de ausência de escritas nos registros históricos abaixo; os controles continuam disponíveis para uso futuro e desligados por padrão.**


> **06/12/2026 — controles finais implementados para revisão:** manutenção autoritativa, pré-carga de restrição de sockets, receiver independente com SQLite/AES-GCM, recuperação e replay privado autenticado, mensagem de manutenção nos três frontends e script de fence/snapshot da origem. [Matriz, evidências e procedimento operacional](INFRA_DEV_01_MANUTENCAO.md). Simulação de crash/reinício, troca de destino simulado, duplicação/resposta perdida, assinatura expirada e bloqueio de redirects concluída. A API real isolada preservou health e leitura autorizada, bloqueou escrita/OAuth e voltou ao roteamento normal ao desligar manutenção. Nenhuma destas proteções foi instalada na aplicação oficial.

> **Estado efetivo informado pelo proprietário:** a API oficial já foi publicada por ele no Self-Hosted, runtime production/dev, e não houve uso/escritas de negócio após essa publicação. Não confundir essa mudança com sincronização final concluída. **NO-GO para janela:** a role Cloud disponível não é superusuária, não pode terminar backends de supabase_admin nem obter todos os locks exigidos sobre tabelas gerenciadas; Storage físico exige controle adicional do provedor. Está preparado o mecanismo estrito que aborta em vez de omitir esses canais. Requer operação assistida/controle suportado da origem antes de exportação definitiva. Este registro prevalece sobre estados históricos abaixo que ainda tratam toda a aplicação como apontando ao Cloud.

> **06/12/2026 — correção em revisão:** o filtro parcial do backup incluía previews. A identificação agora confere o Application ID no Dokploy, o nome/ID do serviço Swarm e uma única tarefa estável antes de pausar o Storage; revalida após a captura e aborta em rollout ou troca de tarefa. A versão anterior foi preservada privadamente na VPS. Backup `infra-dev01_20261206T025247Z.tar.gz.gpg`, 4.561.773 bytes, SHA-256 `3ad1367218856251ab3ec49070908f2c91bab8a0a9505c9eaeeb6b98fc26c330`: upload e download R2, hash, GPG e manifest aprovados; `services.dump` restaurado em banco temporário e removido. Monitor saudável, containers sem pausa. Os dumps principal/serviços, Storage, configurações e keyring estão cobertos pelo manifest; não se afirma reconstrução completa do ambiente.

> A API isolada iniciou com `NODE_ENV=production`, `APP_ENV=dev`, Pix sandbox e checkout desativado; health/live/ready 200. Workers de integração/99Food, polling, sincronização financeira/relatórios, split, ledger e web push foram configurados como false no processo de teste. O timer de relatórios ainda inicia, mas `recover` retorna quando a flag de relatórios está desligada. A configuração oficial não foi alterada por esta correção; a validação de ausência de todas as saídas financeiras e caminhos acionáveis permanece requisito de cutover, não conclusão automática dessas flags. Pix real no Self-Hosted requer homologação e autorização próprias.

**Atualizado em 05/12/2026: ensaio preservado e pré-requisitos SMTP/Auth, backup externo e homologação isolada concluídos. Cutover não executado; depende de autorização específica, janela e gates de integração/deploy. O Supabase Cloud continua oficial.** A seção 11 registra o estado atual e prevalece sobre as pendências históricas das seções 1–10, mantidas para rastreabilidade. Procedimento consolidado: [recuperação e cutover](INFRA_DEV_01_RECOVERY.md). Este incremento não promove outros MVPs nem substitui suas homologações.

## Registro histórico do ensaio (seções 1–10)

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

## 11. Conclusão dos pré-requisitos — estado atual em 05/12/2026

### Preservação e compatibilidade

O ensaio foi preservado no commit `aef33e5`. A main `198391fd2aece76414db76ae80904356bc263ae1` (MVP-17.1.1 integrado/publicado, conforme informado pelo proprietário) foi incorporada por merge seguro `3bd6dc6`, mantendo os registros de ambas as entregas. Nenhuma exportação completa da origem ou restauração integral do ensaio foi repetida. As novas execuções de backup do destino validaram as configurações e o formato de recuperação ampliado.

Instalação frozen, build completo do monorepo e testes foram aprovados após a integração; **460 testes da API**. Verificação de variáveis/documentação, sintaxe dos scripts e diff aprovados. Os seis testes de backup cobrem isolamento de prefixo, retenção, corrupção e heartbeat; executados em Linux e incluídos na CI. Não há nova migration SQL. O editor de produto foi homologado com o MVP-17.1.1; nenhum ajuste de código de produto foi necessário.

### SMTP, redirects e autenticação

Reutilizado o SMTP Brevo já disponível na API, sem alterar essa aplicação ou seu provedor. Login SMTP/NOOP retornou 250. Somente o Auth do novo Compose recebeu host/porta/remetente/credenciais existentes e redirects autorizados. Autoconfirmação permanece desligada no destino: cadastro exige confirmação.

O conector não oferece edição de Compose; a configuração foi persistida por SSH na linha exata do Compose no Dokploy, **mantendo `compose.env` criptografado em repouso**, além do `.env` protegido do projeto. O estado anterior foi preservado. Recriado somente Auth, com projeto explícito `-p projeto-saas-delivery-dev-supabase-swbhsd`, sem troca de imagem ou chaves internas. Uma primeira execução sem `-p` criou um Auth temporário sob o projeto padrão; container/rede temporários foram identificados e removidos antes da execução correta. Demais serviços/projetos não foram promovidos.

`SITE_URL` permanece `https://pedehub.vercel.app`. A allowlist substitui o hostname provisório e contém apenas:

- `http://localhost:3000/**`;
- `http://localhost:3011/**`, `:3012/**`, `:3013/**` e equivalentes em `127.0.0.1`;
- `https://pedehub.vercel.app/auth/callback**` e `/reset-password**`;
- `https://cardapio-pedehub.vercel.app/menu/**`.

Nos testes Next locais foi usado `localhost` de ponta a ponta, preservando o hostname dos cookies/redirects. Não foi necessário enfraquecer a segurança dos cookies nas aplicações publicadas. A allowlist é preparada para os domínios atuais; os frontends publicados continuam no Cloud.

| Fluxo real no destino | Evidência |
| --- | --- |
| Cadastro com confirmação e login por senha | E-mail enviado, confirmação e login aprovados; conta temporária removida |
| Recuperação PKCE | Callback real → `/reset-password?recovery=1`; consulta/alteração do usuário 200, logout 204, novo login aprovado |
| Renovação e logout | Rotação de refresh aprovada; refresh após logout rejeitado com 400 |
| Convite de equipe | API isolada retornou 201; convite revogado com 200, sem conceder membership |
| Usuários migrados | Merchant autenticado sem alterar senha pessoal; Platform Admin com fator TOTP original e sessão AAL2 |
| Entrega externa | Proprietário confirmou: **“Recebi todas as mensagens”**, incluindo confirmação, recuperação, convite e alerta de backup |

Mensagens foram destinadas somente à caixa indicada pelo proprietário e seus aliases de teste. Usuários/convites temporários foram removidos/revogados. Permanecem **318 usuários**, **968 pedidos**, **57 migrations** e **80 objetos**. Evidências sanitizadas: [recuperação](evidence/infra-dev01/auth-recovery.json), [sessão/convite](evidence/infra-dev01/auth-session-invitation.json), [confirmação humana](evidence/infra-dev01/mail-receipt.json). Não foram coletadas senhas pessoais nem criados vínculos artificiais para usuários da plataforma.

### Backup externo recorrente e recuperação

Ampliado o **mesmo gerador de backup criptografado** já instalado. Reutilizados o destino Dokploy **R2 backup gestor**, bucket `backup`, credenciais existentes e `rclone` disponível no Dokploy. Nenhuma credencial compartilhada foi alterada. Escrita/retenção limitadas ao prefixo **`pedehub/supabase-dev/`**; arquivos de outros projetos não são elegíveis para exclusão.

O timer continua diário às **03:15 America/Sao_Paulo / 06:15 UTC**. O job copia o arquivo criptografado para R2, baixa seu conteúdo para verificar SHA-256 e somente então aplica retenção: **local 7 dias/mínimo 3 arquivos; externo 30 dias/mínimo 7**. Falha interrompe a execução sem poda e preserva o arquivo local. O status protegido é `/var/backups/pedehub-supabase-dev/offsite-status.json`. Nenhuma exclusão ocorreu nas execuções de validação.

Formato 2 inclui dumps de **`postgres` e `_supabase`**, roles, Storage físico, Compose/env, arquivos montados de gateway/funções/pooler/inicialização, configurações dos containers, **keyring da API** e automação/monitoramento. Configurações sensíveis ficam somente dentro do arquivo criptografado. A senha GPG e acesso R2 de recuperação estão no escrow protegido fora da VPS, não no Git nem dentro do próprio arquivo.

`OnFailure` envia alerta SMTP ao proprietário; monitor horário verifica último resultado e idade **da captura e da verificação**, máximo 30 horas, com cooldown de 6 horas para mensagens repetidas. Teste de alerta recebido confirmado. O monitor depende da VPS estar operante; não equivale a monitor externo de indisponibilidade total.

| Prova externa mais recente | Resultado |
| --- | --- |
| Arquivo | `infra-dev01_20261205T184326Z.tar.gz.gpg` |
| Bytes | 4.514.362 |
| SHA-256 | `1fc252e2ebb54e2017881bf97e5941f07cce12665eaf0ae18816d0b1378036f3` |
| Download R2, hash, GPG e manifest | Aprovados |
| Restauração `services.dump` | Transacional em database temporário no mesmo destino; removido após sucesso |
| Restauração `postgres` | Prova anterior preservada: 318 usuários, 968 pedidos, 57 migrations e 80 objetos |

Evidências: [backup externo](evidence/infra-dev01/backup-offsite.json), [recuperação R2](evidence/infra-dev01/recovery-r2.json). [Runbook completo](INFRA_DEV_01_RECOVERY.md) cobre ambos os bancos, Storage, configurações, keyring e automação. Não foi reconstruída toda a VPS nem medido RTO desse cenário. O backup de aplicação não substitui a política de recuperação do controle Dokploy; o acesso R2 em escrow permite recuperar os artefatos independentemente dele.

### Homologação isolada dos quatro serviços

API Nest no loopback `3411` e três frontends Next locais `3011/3012/3013`, com saída limitada a loopback e ao Self-Hosted. Nenhuma chamada a hosts externos não autorizados apareceu na execução aprovada. Workers/timers e flags financeiras foram desligados **somente nos processos isolados**. A configuração das aplicações em uso permaneceu intacta.

Seis verificações de navegador aprovadas: sessão Merchant migrada/catálogo, preço e opções de novo produto antes de salvar (MVP-17.1.1), combos, cardápio Storefront, imagem carregada efetivamente do Self-Hosted e painel Platform Admin com MFA/AAL2. Requisições de API registradas retornaram 200. Quatro provas de autorização: Merchant cross-tenant 403; Merchant no painel da plataforma 403; Platform em pedidos operacionais 403; REST/RLS de outro tenant retornou lista vazia. Somam-se às 27 verificações de API, Storage assinado e Realtime broadcast do ensaio, sem repetir operações financeiras ou criar pedidos reais.

Evidências: [frontends](evidence/infra-dev01/frontends.json), [permissões](evidence/infra-dev01/permissions.json), [Merchant catálogo](evidence/infra-dev01/infra-merchant-catalog.png), [editor MVP-17.1.1](evidence/infra-dev01/infra-merchant-editor.png), [combos](evidence/infra-dev01/infra-merchant-combos.png), [Storefront](evidence/infra-dev01/infra-storefront.png), [Admin](evidence/infra-dev01/infra-platform-admin.png). Capturas inspecionadas e contatos mascarados. O script `scripts/infra-dev01-ui.cjs` recebe diretório privado externo ao repositório com sessões de teste; esses arquivos não são publicados.

O build de produção foi validado separadamente; a navegação acima usou Next local. **Não houve deploy das aplicações, homologação nos domínios publicados nem alegação de cobertura de todos os dispositivos.** A publicação coordenada e seus smoke tests pertencem à janela futura.

### Desempenho comparável e limites

Mesmo computador Windows, requisições sequenciais, um warmup excluído e dez amostras por caso/ambiente; todas HTTP 200. Tempos em ms:

| Operação | Cloud p50 / p95 | Self-Hosted p50 / p95 |
| --- | ---: | ---: |
| Auth settings | 550,1 / 682,2 | 61,7 / 208,1 |
| Catálogo REST, 20 registros | 257,0 / 657,4 | 10,4 / 21,3 |
| Pedidos REST, 20 registros | 264,7 / 673,3 | 15,0 / 64,5 |
| API cardápio público | 6.777,7 / 8.381,3 | 647,3 / 1.968,2 |
| API readiness | 255,2 / 443,5 | 11,7 / 49,1 |

REST/Auth usam endpoints HTTPS equivalentes. A API Cloud é a aplicação oficial HTTPS na VPS; a API Self-Hosted foi executada localmente no loopback. Transporte e computação diferem: **não atribuir todo o ganho da API ao banco**. Auth settings mede a rota de configuração, não o tempo de login completo; não foi criada sessão Cloud para benchmark por senha. Não é teste de carga/capacidade.

Durante 40 segundos sobrepostos ao início dos testes, a VPS apresentou CPU média **19,33%**, máxima **49,75%**, RAM usada máxima **5.096,4 MiB / 11.927,4 MiB**. A medição inclui as cargas preexistentes. Evidências: [latências](evidence/infra-dev01/performance.json), [VPS](evidence/infra-dev01/vps.json).

Sondagem somente leitura a partir do container da API existente confirmou conectividade interna com o gateway: cinco amostras entre **3,1 e 8,4 ms**, HTTP 200. Nenhuma variável do serviço foi trocada. Mantém-se a base pública HTTPS válida para Auth/Storage e URLs assinadas; usar hostname interno como base do SDK quebraria URLs entregues aos navegadores. [Sondagem](evidence/infra-dev01/internal-network.json).

### Estado final e próximos gates

Os bloqueios de SMTP/redirects, cópia externa recorrente e homologação isolada foram resolvidos com as evidências acima; não restam credenciais ou decisões de provedor solicitadas ao proprietário. O procedimento consolidado detalha suspensão de todos os escritores, webhooks/filas/workers, barreira de escrita verificável, snapshot final e Storage, invalidação de sessões no destino, deploy coordenado, smoke, reabertura e rollback com reconciliação de deltas. A barreira específica permitida pelo Cloud deve ser validada antes da exportação final; se não comprovar quiescência, a janela deve abortar.

**Não executados:** merge, cutover, migrations no Cloud, atualização das aplicações atualmente em uso ou alteração de flags operacionais. Somente o Auth e a automação do destino DEV receberam a configuração expressamente pedida. O Cloud permanece preservado e oficial. A entrega é uma única **Draft PR**; HEAD e CI são registrados na PR para evitar nova publicação de documentação apenas para inserir seu próprio hash. A autorização específica de troca definitiva continua pendente.

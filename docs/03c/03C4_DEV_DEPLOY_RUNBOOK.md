# Runbook de deploy DEV do backend 03C.4

## Estado, limites e separação de branches

Este roteiro prepara e documenta uma futura implantação do backend NestJS em DEV. **Não autoriza deploy, alteração de variáveis remotas, rotação de credenciais, migration, teste conectado com escrita, alteração de checkout, merge ou push.**

Estado oficial conhecido antes da integração:

- **PR #6 (`feature/03c-4-geographic-delivery-areas` @ `e16e7a4a`):** aberta em rascunho; não contém ainda o hardening pós-auditoria nem os artefatos `P0` ou `P1`.
- **Hardening `03C.4` (`chore/03c4-harness-hardening` @ `3d559fb6`):** corrige isolamento de variáveis e teardown nos harnesses locais.
- **Hardening de runtime/Docker/Playwright `P0` (`chore/p0-runtime-security`: `6d78ef97`, `96ca0d6c`, `af51295d`):** contém `apps/api/Dockerfile`, `.dockerignore`, política estrita `CORS_ORIGINS` (`apps/api/src/core/cors-options.ts`), shutdown hooks em `apps/api/src/main.ts` e bloqueio fail-closed dos Playwright configs genéricos. **Ainda não integrado à PR #6.**
- **MVP Comercial local `P1` (`fix/p1-mvp-local-e2e-grants`: `cfb3cf7b`, `401f66a7`):** jornada comercial descartável com `scripts/postgis/commercial-p1-local-grants.sql` (presente apenas na branch P1 e exclusivo de banco descartável; **proibido aplicar em DEV ou produção**).
- **Supabase Cloud DEV (`zuysaglsyixtxszmrlex`):** **19 migrations aplicadas**, incluindo `20261109234459_delivery_area_creation_idempotency.sql` (tabela `delivery_area_creation_requests` e RPC `create_delivery_area_once` com `SECURITY INVOKER`, `search_path=""`, RLS ativa e execução restrita a `service_role`); checkout `LEGACY` preservado; novo backend/POST geográfico ainda não implantado; fixtures históricas preservadas.

O backend deve apontar para **um único** ambiente Supabase por implantação. Cloud e self-hosted são independentes; não compartilhar URL, chave, JWT, Auth, Storage ou dados. A matriz de evidências, arquitetura multiambiente e plano de convergência está em [03C4_MULTIENVIRONMENT_ARCHITECTURE.md](03C4_MULTIENVIRONMENT_ARCHITECTURE.md).

## Artefato Docker (localizado na branch P0, pré-requisito para deploy)

O Dockerfile e o `.dockerignore` estão consolidados na branch local `P0` (`96ca0d6c`, pendente de integração na linha principal antes do deploy) e constroem a imagem a partir da raiz do monorepo:

```powershell
docker build -f apps/api/Dockerfile -t saas-api-03c4-local .
```

O build usa `pnpm-lock.yaml` com `--frozen-lockfile`, executa `pnpm -r run build` (escopo de 11 projetos no workspace: 10 compiláveis entre 3 apps e 7 packages, além de `@saas/config` sem script `build` e do pacote raiz orquestrador) e `pnpm deploy --filter @saas/api --prod`, removendo `src/`, `scripts/`, arquivos de build e artefatos `*.test.*`, `*.connected.*`, `*.map` e `*.d.ts` do runtime. `.dockerignore` exclui `.env*` (mantendo `.env.example`), `.git`, `node_modules`, `playwright*.cjs`, `apps/*/e2e`, `backups`, `*.dump*`, `*.backup`, `docs`, `supabase` e `scripts/postgis`. O container executa como usuário não privilegiado `node` (`uid=1000`), expõe `PORT=3001`, encerra por hooks de shutdown no `SIGTERM` e possui healthcheck em `GET /api/health`.

## Identificação e inventário dos ambientes

O repositório desta fase é exclusivamente `emersoonlopes93/sistema-saas-delivery`. O projeto `Gestor-Delivery-SaaS-PRO` é independente, legado e fora de escopo — **nunca acessar, apontar ou reaproveitar seus recursos**.

| Recurso | Identificação/evidência | Estado nesta consolidação |
| --- | --- | --- |
| Repositório atual | `emersoonlopes93/sistema-saas-delivery` | Em escopo |
| Supabase DEV Cloud | `Sistema-SaaS-PRO` / ref `zuysaglsyixtxszmrlex`, endpoint `*.supabase.co`, ativo | Em escopo; 19 migrations confirmadas (incluindo `20261109234459`) |
| Projeto Dokploy DEV | `Projeto SaaS Delivery DEV` (`8YyR8bV_HJ9QMZEsR7nph`), environment `production` (`6pLFDU9oxJYRSKDYKsTwI` — nome padrão da plataforma usado como DEV) | Em escopo futuro; fora de alterações nesta etapa |
| Backend no Dokploy | `backend API` (`76gZMzgNE91jL716Qo9hk`), apontado para `main`, `buildType: dockerfile` (`apps/api/Dockerfile`), `autoDeploy=false`, domínio ativo `api2.kigula.dpdns.org` (`GET /api/health` 200 OK), histórico de deploys funcionais do MVP-04 | Backend oficial DEV operacional; deploy manual controlado sem autoDeploy |
| Compose legado Dokploy | Compose `backend API` com status `error` | Serviço legado/residual inativo; não utilizado pelo backend oficial |
| Supabase self-hosted Dokploy | Compose `pre0.22.5-supabase` (`d1-6b67Egajp7vLkwHxNq`), estado `idle` | **Não auditado e inelegível** para receber o backend até auditoria própria |
| Merchant-web e storefront remotos | Sem domínio/configuração pública DEV verificada nesta leitura | Exigem definição antes de liberar `CORS_ORIGINS` |
| `Gestor-Delivery-SaaS-PRO` | Recurso legado distinto identificado na plataforma | Fora de escopo; proibido acessar ou modificar |

O hostname Cloud (`zuysaglsyixtxszmrlex.supabase.co`) e as 19 migrations versionadas comprovam que as migrations desta fase pertencem ao Supabase Cloud DEV, não ao Compose self-hosted `idle`. Tratar ambos como ambientes totalmente isolados; nunca assumir que schema, roles, grants, Storage ou usuários Auth existam no self-hosted.

## Ordem de migrations e regras de segurança operacional

1. Todas as 19 migrations em `supabase/migrations/` (de `00001_initial_schema.sql` até `20261109234459_delivery_area_creation_idempotency.sql`) devem existir em ordem no destino **antes** da exposição do backend `03C.4`.
2. **Estado no Supabase DEV Cloud (`zuysaglsyixtxszmrlex`):** a migration `20261109234459_delivery_area_creation_idempotency.sql` **já foi aplicada** em 10/11/2026; **não reaplicar** nem executar `db reset`.
3. **Proibições fail-closed antes de qualquer comando remoto:**
   - **Nunca** executar `scripts/postgis/commercial-p1-local-grants.sql` no Cloud DEV ou self-hosted (é fixture descartável local P1).
   - **Nunca** executar scripts com escrita remota (`pnpm --filter @saas/api test:connected:write`) sem projeto confirmado (`zuysaglsyixtxszmrlex`), ledger assinado e autorização específica.
   - **Nunca** remover ou limpar fixtures históricas do DEV sem inventário atualizado, backup recente e autorização explícita.
   - **Nunca** inserir `SUPABASE_SECRET_KEY` (`service_role`) em variáveis `NEXT_PUBLIC_*`, frontend ou imagem Docker, e **nunca** desativar RLS para contornar erro de permissão.
   - **Nunca** alterar o modo de checkout de `LEGACY`/`SHADOW` para `GEOGRAPHIC` sem gate específico da Fase `03C.5`.

## Estratégia de build e referência Git para futuro deploy

Na primeira alteração remota devidamente autorizada no Dokploy (`Projeto SaaS Delivery DEV` / `backend API`):

1. Desativar `autoDeploy` **antes** de alterar branch ou tipo de build.
2. Alterar build de Nixpacks para `dockerfile`, caminho `apps/api/Dockerfile`, contexto `/`.
3. Não implantar `main` (`2f46747a`) nem `e16e7a4a` isoladamente: o deploy requer a linha integrada após revisão e merge dos commits aprovados (`03C.4` + `3d559fb6` + `docs/03c4` + `P0`). O SHA exato aprovado após push autorizado, junto com o digest da imagem gerada, compõe o baseline de rollback.

## Domínio, proxy, CORS e healthcheck

Antes de expor a API, provisionar domínio DEV HTTPS e rotear o proxy Dokploy exclusivamente para a porta interna `3001` (sem publicar porta arbitrária). Healthcheck obrigatório: `GET /api/health` (`200 {"status":"ok"}`).

Configurar `CORS_ORIGINS` com a allowlist exata de origens HTTPS das aplicações `merchant-web` e `storefront` DEV, separadas por vírgula. Caso os frontends DEV ainda não possuam domínios definitivos, **não inventar domínios** e manter a API sem exposição pública.

## Auditoria obrigatória do Supabase self-hosted

Como `pre0.22.5-supabase` (`d1-6b67Egajp7vLkwHxNq`) está `idle`, não há evidência de schema, PostGIS, Auth ou backup. Antes de cogitar seu uso, realizar auditoria **exclusivamente de leitura** autorizada cobrindo: compose e redes, versões de PostgreSQL e PostGIS (compatibilidade mínima 17.x / 3.3.7+–3.7.0), Kong/GoTrue/PostgREST/Storage, TLS/domínio, histórico em `supabase_migrations.schema_migrations`, schemas/RLS/policies/grants/triggers/RPCs e rotina de backup/restore validada fora da instância.

## Variáveis remotas obrigatórias

Configurar **apenas** no cofre de variáveis do ambiente alvo (nunca no Git nem na imagem):

- `NODE_ENV=production` (ou `APP_ENV=production` — ambos habilitam as checagens de produção e proíbem fallback não transacional)
- `PORT=3001`
- `CORS_ORIGINS=https://admin-dev.exemplo,https://menu-dev.exemplo` — origens absolutas `http:`/`https:` separadas por vírgula, sem wildcard (`*`), credenciais na URL, path, query ou fragmento
- `SUPABASE_URL` — hostname conferido por pré-check contra o projeto autorizado (`zuysaglsyixtxszmrlex` no Cloud DEV)
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY` (exclusiva do backend)

Quando `NODE_ENV=production` ou `APP_ENV=production`, a ausência ou má formação de `CORS_ORIGINS` impede a inicialização (`process.exit(1)` após `app.close()`). Origem não listada e `Origin: null` não recebem `Access-Control-Allow-Origin`. Métodos permitidos: `GET, POST, PUT, PATCH, DELETE, OPTIONS`; `credentials: true`; headers: `Content-Type, Authorization, x-tenant-id, x-store-id, Idempotency-Key`. Requisições sem `Origin` (como o `HEALTHCHECK`) respondem normalmente sem cabeçalho `Access-Control-Allow-Origin`.

## Gate obrigatório de backup e rotação da credencial DEV

1. Confirmar backup lógico vigente e restaurável fora da instância antes de mudanças no destino.
2. A credencial DEV anteriormente exposta permanece tratada como comprometida até rotação manual auditada:
   - Gerar chave substituta no painel Supabase sem registrar em terminal compartilhado, ticket ou Git.
   - Salvar a chave apenas no cofre do destino autorizado.
   - Validar o backend com a nova chave em smoke test de leitura/`/api/health` (logs sanitizados).
   - Somente após validação positiva, revogar a chave anterior e registrar data, responsável e identificador não sensível.

## Sequência de deploy futura (condicionada a pré-requisitos e autorização)

1. Confirmar consolidação/merge das branches aprovadas (`03C.4`, hardening `3d559fb6`, `P0` e eventual `P1` conforme decisão de integração) e aprovação de PR/CI.
2. Confirmar identidade do projeto Dokploy (`Projeto SaaS Delivery DEV` / `backend API`) e do target `SUPABASE_URL` selecionado; bloquear qualquer tentativa contra legado ou produção.
3. Confirmar por leitura que as 19 migrations estão aplicadas no banco alvo, modo `LEGACY`/`SHADOW` ativo e contrato de `create_public_order` preservado.
4. Concluir backup e gate de rotação de credencial; preencher variáveis no cofre DEV com `CORS_ORIGINS` real.
5. Construir/implantar via `apps/api/Dockerfile` somente após autorização explícita de deploy.
6. Validar pós-check sem mutação comercial: `GET /api/health`, preflight CORS autorizado (`204`), ausência de `Access-Control-Allow-Origin` para origens negadas/sufixos/`null` e login administrativo somente-leitura.
7. Qualquer validação com escrita funcional no DEV requer autorização separada e cleanup rastreável.

## Rollback e recuperação

Acionar imediatamente se `/api/health` falhar, houver erro de inicialização, regressão de autenticação/CORS, uso anômalo ou risco ao checkout nominal:

1. Interromper o rollout e restaurar pela plataforma a imagem/digest anterior registrada no pré-check (ou manter serviço offline se for primeiro deploy sem baseline anterior).
2. Reconfirmar `/api/health`, CORS e rotas administrativas/públicas do checkout `LEGACY`.
3. **Nunca** executar `db reset`, `DROP` ou remoção manual da migration `20261109234459` nem remover pedidos/zonas para compensar falha de aplicação.
4. Preservar logs sanitizados e diagnosticar em ambiente descartável antes de nova tentativa.

## Evidências locais e pendências abertas antes da integração/deploy

- **Hardening `03C.4` (`3d559fb6`) + Docs (`docs/03c4-final-consolidation`):** build do workspace, `pnpm test` (`81` testes da API + `24` de packages na base `03C.4`), `run-isolated.ps1` (PostgreSQL 17.11/PostGIS 3.7.0), `run-http-integrated.cjs` (Auth/PostgREST/PostGIS/Edge, idempotência 200/409, LEGACY/SHADOW).
- **Hardening `P0` (branch separada `chore/p0-runtime-security`):** `84` testes da API (com suíte ampliada de `cors-options.test.ts`), Docker build limpo (`uid=1000`, `PRUNED_CLEAN=1`), bloqueio de startup sem `CORS_ORIGINS` (`NO_CORS_EXIT=1`), preflight `204`, origens negadas sem ACAO, `SIGTERM` limpo (`DOCKER_SIGTERM_EXIT_CODE=0`) e Playwright genérico fail-closed.
- **Pendências técnicas abertas:**
  - Falha intermitente observada anteriormente na compilação fria da rota `/order/[token]` no `checkout-isolated.spec.cjs` em `next dev` (aprovada na reexecução, sem prova definitiva de eliminação — recomenda-se estabilização/validação com servidor de produção `next build` + `next start`).
  - Specs Playwright pré-existentes anteriores à P1 possuem risco de clique antes da hidratação do formulário `/login` em `next dev`; exigem estabilização independente antes de atuar como gate de CI/deploy.
  - Em `pnpm -r run build`, o log exibe `Scope: 11 of 12 workspace projects` porque `@saas/config` (`packages/config`) contém apenas `tsconfig.base.json` e não define script `build`, enquanto os 10 workspaces compiláveis (3 apps + 7 packages) concluem sem erros sob orquestração da raiz (`sistema-saas-root`).

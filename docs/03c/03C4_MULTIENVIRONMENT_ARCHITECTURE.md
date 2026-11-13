# Arquitetura multiambiente 03C.4 — Supabase Cloud e self-hosted

## Decisão e limites

O repositório `emersoonlopes93/sistema-saas-delivery` opera com dois ambientes Supabase **independentes**. Eles não compartilham implicitamente schema, usuários Auth, sessões, Storage, chaves, migrations, RLS, dados comerciais ou backup. Não há sincronização bidirecional prevista.

O projeto legado `Gestor-Delivery-SaaS-PRO` não participa desta arquitetura e não deve ser acessado, alterado ou usado como referência.

| Ambiente | Identidade confirmada | Papel | Estado verificado |
| --- | --- | --- | --- |
| DEV Cloud | Supabase Cloud `Sistema-SaaS-PRO`, ref `zuysaglsyixtxszmrlex` | Referência de compatibilidade | Ativo; PostgreSQL 17.11; 19 migrations no histórico (incluindo `20261109234459`) |
| DEV self-hosted | Dokploy `Projeto SaaS Delivery DEV` (`8YyR8bV_HJ9QMZEsR7nph`), Compose `pre0.22.5-supabase` (`d1-6b67Egajp7vLkwHxNq`) | Futuro deploy e homologação | Compose listado como `idle`; serviços e banco internos **não auditados e não homologados** |

Produção definitiva ainda não foi selecionada nem provisionada; não presumir domínios, instâncias ou configurações de produção. O nome `production` do environment Dokploy (`6pLFDU9oxJYRSKDYKsTwI`) é apenas o nome padrão da plataforma: o proprietário o classificou como DEV.

## Comparação baseada em evidências

| Item | Cloud (`zuysaglsyixtxszmrlex`) | Self-hosted (`pre0.22.5-supabase`) | Parecer |
| --- | --- | --- | --- |
| Identidade | Ref Cloud e hostname `*.supabase.co` confirmados | Projeto, environment e Compose Dokploy confirmados (`idle`) | Ambientes distintos |
| PostgreSQL | 17.11 confirmado | Não verificado | Compatibilidade pendente |
| PostGIS | Evidência prévia de 3.3.7 no Cloud | Não verificado | Compatibilidade pendente |
| Migrations | 19 versões, incluindo áreas geográficas e idempotência (`20261109234459`) | Não verificado | Não presumir equivalência |
| Schema/RLS/RBAC/RPC | Tabelas públicas verificadas com RLS habilitada; `create_delivery_area_once` `SECURITY INVOKER` + `search_path=""` | Não verificado | Auditoria read-only obrigatória |
| Auth/PostgREST/Storage | Ativos no Cloud; conteúdo/chaves não copiados | Serviços/configuração não verificados | Não misturar URLs, JWTs ou chaves |
| Backup/restauração | Backup Cloud prévio restaurado em isolamento | Não verificado | Gate obrigatório antes de homologação |

As contagens e diagnósticos obtidos no Cloud são evidência exclusiva daquele ambiente e não devem ser usados como pré-condição de limpeza, restauração ou migração no self-hosted.

## Componentes da aplicação e fronteiras de segurança

| Serviço / Camada | Tecnologia | Papel e limites de comunicação |
| --- | --- | --- |
| Painel administrativo (`apps/merchant-web`) | Next.js (App Router) | Consome apenas `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` e `NEXT_PUBLIC_API_URL`. Autentica via Supabase Auth do ambiente selecionado e envia JWT Bearer + `x-tenant-id`/`x-store-id` para a API NestJS. **Nunca recebe `SUPABASE_SECRET_KEY` (`service_role`).** |
| Storefront público (`apps/storefront`) | Next.js (App Router) | Exibe cardápio, envia checkout e consulta tracking por `publicToken` diretamente na API pública do backend NestJS sem credenciais administrativas e com `noindex`/`no-referrer` no rastreamento. |
| Backend administrativo e público (`apps/api`) | NestJS + `@supabase/supabase-js` | Valida JWT via `AuthGuard`, contexto via `TenantGuard` e `StoreGuard`, permissões via `PermissionsGuard`, plano via `EntitlementsGuard` e contrato Zod no servidor. Executa privilégios administrativos (`service_role`) somente após autorização estrita ou em RPCs `SECURITY INVOKER`/`SECURITY DEFINER` controladas, sem confiar em escopos vindos do navegador. |
| Autenticação (`GoTrue` / Supabase Auth) | Supabase Auth por ambiente | Tokens e `auth.uid()` são vinculados ao segredo JWT e ao banco do respectivo ambiente; nunca aceitar token do Cloud contra banco self-hosted nem copiar `auth.users` manualmente entre ambientes. |
| Armazenamento de arquivos (`Storage`) | Buckets privados (`catalog-images` e fila `catalog_image_cleanup`) | Operações de upload/listagem/remoção ocorrem exclusivamente via API oficial do Supabase Storage autorizada no backend/harness, nunca por consulta/mutação direta no schema `storage` via PostgREST. |
| Banco e PostGIS | PostgreSQL 17.x + PostGIS 3.3.7+/3.7.0 + RLS | Isolamento multi-tenant garantido por RLS em todas as tabelas de domínio, triggers de versão/auditoria transacionais e `delivery_area_creation_requests` restrito a `service_role`. |

## Isolamento de configuração, CORS e runtime

O backend requer `SUPABASE_URL`, uma chave publicável (`SUPABASE_PUBLISHABLE_KEY` ou compatível) e uma chave administrativa exclusiva de servidor (`SUPABASE_SECRET_KEY` ou compatível), além de `NODE_ENV`/`APP_ENV`, `PORT` e `CORS_ORIGINS`. Nenhuma chave administrativa pode receber o prefixo `NEXT_PUBLIC_` nem entrar no contexto ou imagem Docker.

- Na branch P0 independente (`chore/p0-runtime-security`: commits `6d78ef97`, `96ca0d6c`, `af51295d`, ainda **não incorporados na PR #6**), `apps/api/src/core/cors-options.ts` bloqueia inicialização quando `NODE_ENV=production` ou `APP_ENV=production` e `CORS_ORIGINS` está vazio, rejeita wildcards (`*`), credenciais embutidas na URL, paths/queries/fragments, `Origin: null` e domínios com sufixo semelhante, permitindo `Access-Control-Allow-Origin` apenas para origens exatas da allowlist.
- Os commits P0 também isolam o build Docker multi-stage (`apps/api/Dockerfile`, usuário `node`, `SIGTERM` limpo via `enableShutdownHooks()`, poda de fontes/testes) e tornam fail-closed os configs Playwright genéricos. Essas mudanças precisam ser integradas após a revisão da `03C.4` antes de qualquer deploy no Dokploy.
- A branch P1 (`fix/p1-mvp-local-e2e-grants`: `cfb3cf7b`, `401f66a7`) introduz `scripts/postgis/commercial-p1-local-grants.sql` apenas para bootstrap de Postgres descartável local (arquivo exclusivo da branch P1); **nunca aplicar esse SQL no Supabase Cloud DEV ou no self-hosted**.

Para cada ambiente, as variáveis devem existir exclusivamente no cofre do serviço correspondente. Antes de iniciar em homologação remota, um pré-check deve validar o hostname de `SUPABASE_URL` contra o destino aprovado sem registrar segredos em log.

Os testes comuns (`pnpm test`) removem `CONNECTED_FIXTURE_PROJECT` e usam guardião de socket para impedir conexões externas; suítes conectadas remanescentes (`test:connected:write`) exigem confirmação textual explícita do projeto autorizado (`zuysaglsyixtxszmrlex`), ledger privado assinado e autorização específica — estando hoje bloqueadas para escrita até revisão/autorização separada.

## Plano de convergência do self-hosted — sem execução nesta missão

1. Autorizar auditoria **somente-leitura** do Compose `pre0.22.5-supabase`: containers, rede, healthchecks, versões de PostgreSQL/PostGIS, gateway API, GoTrue, PostgREST, Storage e configuração TLS sem expor segredos.
2. Executar consultas somente-leitura no Postgres self-hosted para schemas, extensões, histórico `supabase_migrations.schema_migrations`, RLS, policies, grants, funções, triggers, buckets Storage e estado de backup.
3. Comparar o inventário contra as **19 migrations versionadas** em `supabase/migrations/` (ausência de histórico não autoriza aplicação automática).
4. Validar todas as migrations em Postgres/PostGIS descartável compatível antes de tocar o alvo.
5. Criar backup recuperável do self-hosted e testar restauração fora da instância.
6. Somente após aprovação explícita, aplicar migrations em ordem controlada com `--dry-run`; não copiar usuários Auth, Storage ou dados comerciais do Cloud.
7. Após validação de leitura/`/api/health`, qualquer teste funcional com escrita exigirá autorização separada, ledger e cleanup verificável.

## Deploy da aplicação Dokploy (estado e configuração real auditada)

O recurso `backend API` (`76gZMzgNE91jL716Qo9hk`) no Dokploy (`Projeto SaaS Delivery DEV`) é o backend oficial de homologação. Encontra-se configurado na branch `main` com `buildType: dockerfile` (`apps/api/Dockerfile`), `autoDeploy: false` (deploys exclusivamente manuais), domínio ativo `api2.kigula.dpdns.org` com HTTPS e healthcheck operacional (`GET /api/health` retornando 200 `{"status":"ok"}`). O histórico registra deploys bem-sucedidos anteriores (incluindo o MVP-04). O Compose residual chamado `backend API` que exibe status `error` é um artefato inicial inativo e não participa da execução do backend oficial.

## Evidências locais e estado por branch

- **Base `03C.4` + Hardening (`3d559fb6`) / `docs/03c4-final-consolidation`:** `pnpm -r run build` aprovado em `11 of 12` projetos do workspace (`@saas/config` contém apenas `tsconfig.base.json` sem script `build`; os 10 workspaces compiláveis — 3 apps e 7 packages — compilam integralmente); `pnpm test` aprovado com **81 testes da API** e **24 testes de packages**, com bloqueio offline de rede; PostGIS/HTTP isolados aprovados.
- **Branch `P0` (`chore/p0-runtime-security`, não incorporada à PR #6):** amplia a suíte offline da API para **84 testes** (cobrindo CORS estrito, preflight HTTP e shutdown), aprova container Docker não-root (`PRUNED_CLEAN=1`, `NO_CORS_EXIT=1`, `HEALTH_200`, `SIGTERM` exit `0`) e Playwright fail-closed.
- **Composição conjunta descartável (`03C.4 + P1 + P0`):** aplicada em teste descartável com `CHERRY_PICK_CLEAN=1`, build aprovado, **84 testes da API** e `MVP_P1=1` aprovado em ambiente 100% local.
- **Pendências conhecidas:** estabilização pré-deploy para a falha intermitente observada na compilação fria de `/order/[token]` em `next dev` (`checkout-isolated.spec.cjs`) e para a corrida de hidratação no `/login` em specs Playwright anteriores à P1.

## Gates e operações que exigem autorização separada

| Operação | Autorização necessária |
| --- | --- |
| Auditoria interna do Compose/self-hosted | Leitura remota específica |
| Alterar autodeploy, build, domínio, variáveis ou proxy Dokploy | Configuração remota específica |
| Rotação de credencial DEV e configuração do cofre | Operação de segurança específica |
| Push, revisão/aprovação e merge da PR #6 e branches P0/P1 | Versionamento/PR específico |
| Primeiro deploy/manual rollback | Deploy específico (após integração com `P0` e gates) |
| Aplicar migrations no self-hosted | Migration específica, após auditoria, backup e dry-run |
| Escrever ou limpar fixtures remotas | Teste/manutenção conectados específicos com ledger e autorização |
| Copiar dados/Auth/Storage Cloud | Não planejado; exigiria plano independente |

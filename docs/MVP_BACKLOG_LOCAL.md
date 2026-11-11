# Backlog de conclusão do MVP local

## Escopo e regra de evidência

Este backlog registra a conclusão e validação local do MVP em infraestrutura descartável isolada (`127.0.0.1`). Cada estado abaixo se baseia em código, rotas, migrations versionadas e resultados de testes observados neste branch (`fix/p1-mvp-local-e2e-grants` sobre a base `chore/03c4-harness-hardening`); um componente existente, por si só, não é tratado como aceitação.

As validações históricas contra Supabase Cloud são apenas referências anteriores e não substituem a repetição em infraestrutura local/descartável. Não usar Cloud, Dokploy ou o projeto legado nesta trilha.

## Matriz funcional atual

| Capacidade do MVP | Estado | Evidência disponível | Lacuna para aceite local |
| --- | --- | --- | --- |
| Cadastro, login, logout e sessão SSR | IMPLEMENTADA, MAS PRECISA DE VALIDAÇÃO | Rotas `/signup`, `/login`, callback SSR e middleware; login GoTrue local validado no E2E | Repetir em Auth local o fluxo completo de cadastro, cookie SSR, callback inválido e recuperação |
| Confirmação de e-mail e recuperação | PARCIALMENTE IMPLEMENTADA | Callback PKCE e recuperação existem; fluxo com entrega real de e-mail depende de servidor local | Entrega e links precisam de prova local (Mailpit/equivalente) no mesmo perfil; callback PKCE permanece pendente (P2) |
| Onboarding multi-tenant | CONCLUÍDA E VALIDADA LOCALMENTE | RPC transacional/idempotente, sessão GoTrue/PostgREST e E2E P1 | Entrega de e-mail e callback PKCE continuam escopo P2, não bloqueiam o onboarding autenticado |
| Empresa, lojas e contexto ativo | CONCLUÍDA E TESTADA | Rotas, guards, concorrência e E2E P1 com dois tenants isolados e configurações locais | Regressão de operação diária multiloja continua P2 |
| Catálogo (categorias, produtos, variações, complementos) | CONCLUÍDA E VALIDADA LOCALMENTE NA P1 | API, publicação real no harness e E2E P1 com complemento e preço calculado no servidor | Regressão de operação diária continua P2 |
| Modalidades, pagamentos e zonas nominais | VALIDADA LOCALMENTE NA P1 | Checkout LEGACY/SHADOW, zonas nominais, retirada/entrega e isolamento de loja validados | Regressões complementares de configurações comerciais continuam P3 |
| Cardápio público e carrinho | CONCLUÍDA E VALIDADA LOCALMENTE | Storefront, cálculo de preço no servidor, carrinho e checkout E2E P1/LEGACY | Regressões UX adicionais em múltiplas resoluções continuam P4 |
| Checkout e criação idempotente de pedido | CONCLUÍDA E VALIDADA LOCALMENTE NA P1 | Mesmo pedido confirmado no checkout, API, painel e rastreio; LEGACY/SHADOW repetido | Regressão de operação diária continua P2 |
| Painel, transições e histórico de pedido | CONCLUÍDA E VALIDADA LOCALMENTE NA P1 | `/orders`, detalhe, transição `pending → accepted` e persistência após reload no E2E P1 | Polling/reconexão, paginação e cancelamento completo continuam P2 |
| Acompanhamento público | CONCLUÍDA E VALIDADA LOCALMENTE NA P1 | Endpoint por `publicToken` reflete status atualizado (`accepted`) sem autenticação administrativa | Provas adicionais de polling e UX continuam P2 |
| Isolamento tenant/loja/usuário | CONCLUÍDA E VALIDADA LOCALMENTE NA P1 | RLS, RBAC, guards, dois tenants independentes no E2E P1 e isolamento de loja no checkout | Matriz operacional completa multiloja continua P2 |
| Notificações operacionais | IMPLEMENTADA, MAS PRECISA DE VALIDAÇÃO | Polling, aviso visual/áudio e reconexão cobertos historicamente | Validar localmente sem alerta duplicado e sem perda por paginação (P2) |
| Áreas geográficas | PARCIALMENTE IMPLEMENTADA | Migrations versionadas, API/editor e validações PostGIS descartáveis; `GEOGRAPHIC` desligado | Manter `LEGACY`/`SHADOW` até fechamento dedicado (P3) |
| Responsividade, Light/Dark e modais | IMPLEMENTADA, MAS PRECISA DE VALIDAÇÃO | Design system, E2E anteriores e modais no código | Regressão visual local nas jornadas prioritárias (P4) |

## Backlog ordenado por dependência

| Prioridade | Entrega pequena e verificável | Dependências | Critério de aceite | Testes obrigatórios |
| --- | --- | --- | --- | --- |
| P0 / Base 03C.4 | Hardening do harness local descartável | Scripts PostGIS/Auth/PostgREST (`3d559fb6`) | Harness ignora variáveis remotas herdadas, valida rede interna, limpa containers/redes e passa em PostgreSQL 17.11/PostGIS | Smoke de health, sentinela remota, teardown sem resíduos |
| P1 | Jornada comercial local: onboarding → catálogo → storefront → checkout → painel → rastreio | Base hardening 03C.4, grants locais P1 | Mesmo `order.id` aparece no checkout, API, painel `/orders` (com reload) e tracking público; dois tenants ficam isolados; LEGACY/SHADOW preservado | `MVP_P1=1` + `GEO_CHECKOUT_ONLY=1` + suíte offline + build completo |
| P2 | Operação diária mínima | P1 | Operador vê pedido ativo, filtra, abre detalhe, transita estado válido, cancela com motivo e acompanha atualização pública | Polling/reconexão, alertas únicos, paginação de ativos, multiloja, acessibilidade básica |
| P2 | Auth e onboarding locais completos | Base hardening | Cadastro → confirmação → callback → sessão → onboarding → dashboard funciona sem Cloud | Mail local, link inválido/expirado, recuperação, logout, renovação e reenvio controlado |
| P3 | Configurações comerciais locais | Base hardening | Modalidades, pagamentos e zona nominal de cada loja persistem e alteram checkout apenas no escopo correto | Formulários em modal, concorrência, preço de entrega, isolamento e erros de rede |
| P3 | Fechamento local de 03C.4 | Base hardening | Áreas geográficas mantêm RLS/RBAC/idempotência em PostGIS local; modo de checkout continua LEGACY/SHADOW | Geometria, auditoria, concorrência, Auth/HTTP/PostGIS e regressão do checkout nominal |
| P4 | Regressão UX/responsividade do MVP | P1–P3 | Sidebar, modais, loading, erros, temas e tamanhos não bloqueiam a operação comercial | Playwright desktop/tablet/mobile, console/rede e teclado/foco |

## Resultado da P1 — jornada comercial local extraída

P1 está **APROVADA** em worktree isolada (`fix/p1-mvp-local-e2e-grants`) sobre a base `chore/03c4-harness-hardening` (`3d559fb6`), utilizando infraestrutura descartável local (`127.0.0.1`). A consulta autenticada de contexto (`GET /api/onboarding/user-tenants`) exigia privilégios baseline ausentes no schema comercial limpo; `scripts/postgis/commercial-p1-local-grants.sql` aplica exclusivamente `USAGE` no schema `public` e `SELECT` para `authenticated` em `tenant_memberships`, `tenants`, `stores` e `roles`, preservando integralmente a RLS.

A clonagem de `auth.users` ocorre apenas no ramo `MVP_P1=1` em `scripts/postgis/run-http-integrated.cjs`, evitando colisão com `checkout-http-fixture.sql` no fluxo LEGACY/SHADOW, enquanto `scripts/postgis/geo-harness-server.cjs` registra `CatalogController` no modo comercial para permitir publicação e fluxo completo do catálogo via Nest real.

Validações executadas após os ajustes finais da suíte:
- `pnpm -r run build`: aprovado (11 projetos do workspace).
- `pnpm test` e `pnpm -r test`: aprovados — **81 testes da API** e **24 testes dos packages** (`4` utils, `15` contracts, `5` permissions), 0 falhas e 0 ignorados.
- `MVP_P1=1 node scripts/postgis/run-http-integrated.cjs` (com variáveis remotas sentinela no processo pai): `GEO_REAL_INTEGRATED_EXIT_CODE=0` e `MVP_P1_COMMERCIAL_E2E_EXIT_CODE=0` (`mvp-local.spec.cjs` + suítes geográficas/idempotência).
- `GEO_CHECKOUT_ONLY=1 node scripts/postgis/run-http-integrated.cjs`: `CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0` na reexecução limpa (após falha transitória inicial observada na compilação fria de `/order/[token]` em `next dev`).

## Diagnóstico de hidratação no `/login`

Durante a investigação de intermitência no redirecionamento após login no painel administrativo (`apps/merchant-web`), evidência instrumentada no Playwright registrou `ADMIN_HYDRATED_ON_GOTO=false` no retorno imediato de `page.goto('http://localhost:3000/login')`. Em modo `next dev`, o evento `load` pode concluir antes da hidratação dos handlers React no `<form>`, fazendo submissões imediatas ocorrerem antes do binding de `handleSubmit`. Em `apps/storefront/e2e/mvp-local.spec.cjs`, o teste passou a aguardar a anexação do React no `<form>` antes de preencher credenciais e clicar em **Entrar no Sistema**, mantendo íntegra a asserção `toHaveURL(/dashboard/)`. Os specs existentes fora do escopo P1 (`checkout-isolated.spec.cjs` e `delivery-areas-real-auth.spec.cjs`) não foram alterados nesta entrega e permanecem com esse risco documentado para correção independente se necessário.

## Próxima entrega recomendada

**P2 — operação diária mínima e entrega local de Auth/e-mail.** A P1 comprovou em ambiente local isolado toda a jornada comercial ponta a ponta do mesmo pedido sem depender do Cloud ou Dokploy.

## Riscos e bloqueios ativos

- Confirmação/recuperação de e-mail ainda não possuem evidência de entrega em infraestrutura local (P2).
- Specs pré-existentes que acessam `/login` sem aguardar hidratação do formulário em `next dev` mantêm risco de corrida intermitente.
- O Compose self-hosted e o backend Dokploy permanecem desligados e fora de qualquer teste.
- Nenhuma migration remota foi criada/aplicada nem houve escrita no Supabase DEV.
- `GEOGRAPHIC` permanece desativado; checkout comercial segue `LEGACY` e `SHADOW`.

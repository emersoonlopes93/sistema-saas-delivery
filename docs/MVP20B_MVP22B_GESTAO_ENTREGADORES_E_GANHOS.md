# MVP-20B + MVP-22B — Experiência Operacional e Gestão Profissional de Entregadores

> **Estado (18/12/2026):** **Integrado na `main@a465728480cf013491bc9ac157ceba11a1860906` (PR #97 · CI pós-merge `50397383944` SUCCESS), aplicado no Self-Hosted DEV (`73/73` migrations), publicado no DEV e com aprovação dos testes funcionais da logística e do PedeHub Entregador confirmada pelo proprietário** (incluindo o acesso às páginas Web após correção da associação do domínio `pedehub.vercel.app` para `dpl_BfbUEXoB4coEZyGhDhSdSfZXJEQh`). **Pendência explícita de segurança aberta:** rotação definitiva da chave privada `GEOAPIFY_API_KEY` no backend Dokploy (`sha8=77054B0C`, anteriormente exposta nos bundles Web antes da rotação).

---

## 1. Resumo das Adições (Reuso vs Adição)

- **Cadastro dedicado de entregadores (`/deliveries/drivers`):** reutiliza Supabase Auth, `tenant_memberships`, `store_memberships`, `roles` (`driver`) e `TeamService.createInvitation` / `updateMember`; adiciona `driver_operational_profiles` e `driver_invitation_profiles` com telefone, tipo de veículo, unidades autorizadas, situação cadastral (`operational_active`) e desativação/revogação segura com confirmação quando houver corridas ativas.
- **Navegação de Logística (`/deliveries`):** subnavegação unificada (`Central de entregas`, `Entregadores`, `Remuneração e turnos`, `Áreas de entrega`), substituindo CTAs que levavam diretamente a `/team`. Contas exclusivamente `driver` permanecem bloqueadas em `/deliveries/drivers`, `/deliveries/remuneration` e rotas administrativas (`isRouteAllowedForRole`).
- **Remuneração flexível (`/deliveries/remuneration` e override individual):**
  - Regra padrão por unidade (`delivery_store_pay_settings`) + override por entregador/unidade (`driver_store_pay_overrides`).
  - Suporta diária por turno (`daily_rate_cents >= 0`) combinada com 5 modalidades: `none` (somente diária/desativado), `fixed` (valor fixo), `normal_fee` (taxa normal integral), `percentage_normal_fee` (0–100% em bps), `distance_table` (faixas crescentes não sobrepostas com última faixa aberta).
  - **Taxa normal canônica:** `resolve_order_normal_delivery_fee_cents` prioriza `delivery_coverage_snapshot.feeCents`, `delivery_quotes.fee_cents`, `store_charged_delivery_price_cents`, `delivery_areas.fee_cents` e `delivery_zones.fee_cents` (antes de descontos, cupons ou frete grátis promocional). Nunca altera cobrança do cliente, caixa ou ledger.
  - **Turnos remunerados ≠ online/offline:** tabela `driver_pay_shifts` controlada explicitamente pela loja via `driver_pay_shift_open` (1 turno aberto por entregador/unidade, fuso horário da loja) e consolidada no fechamento (`driver_pay_shift_close`).
  - **Integridade dos ganhos (`driver_delivery_earnings`):** cálculo em centavos inteiros; snapshot capturado na atribuição/aceite (`order_delivery_runs.pay_snapshot`); unicidade por pedido concluído (`UNIQUE (order_id)`); sem crédito em ofertas/recusas/cancelamentos/marketplaces; pendências (`missing_road_distance` / `missing_normal_fee`) resolvidas de forma auditada (`resolve_driver_earning_pending`).
- **Reformulação do `apps/driver-mobile` (Android + Web):**
  - 4 abas: **Início**, **Entregas**, **Ganhos** e **Perfil** (sem botões técnicos de GPS/debug na Home).
  - Mapa operacional `DriverRouteMap` (`maplibre-gl`, mesma política `VITE_DELIVERY_MAP_*`) com exibição condicionada à corrida aceita (oculta coordenadas/PII em `offered`), suporte a retorno à loja e atalhos Maps/Waze.
  - Permissões automáticas e contextuais no Android (notificações pós-contexto e localização ao iniciar preparação/saída, com opção de interrupção imediata em Perfil > Privacidade e na notificação Android sem reativação automática após revogação voluntária).

---

## 2. Provedor de Rota, Mapa-base, CORS DEV e Coordenação MVP-15

- Adaptador `DeliveryRoutingProvider` (`apps/api/src/modules/deliveries/routing.provider.ts`) ativo no DEV com **Geoapify Routing (`v1/routing`)** (`GEOAPIFY_ROUTING_ENABLED=true`, validado com `HTTP 200` no container da API).
  - A distância utilizada na remuneração por faixas (`order_delivery_runs.route_distance_meters`) vem **exclusivamente** da rota viária `loja -> cliente` (sem fallback para posição GPS do entregador, rota restante ou linha reta; se indisponível, preserva valor canônico já validado ou mantém `missing_road_distance`).
  - A rota dinâmica `posição atual -> destino` alimenta apenas navegação e ETA exibidos ao entregador.
- **Rotação e separação das chaves Geoapify DEV:**
  - **Chave Web (`pedehub-dev-maps-web`):** configurada nas URLs de estilo `osm-carto` de `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL` (`sistema-saas-delivery`) e `VITE_DELIVERY_MAP_STYLE_URL` (`pedehub-entregador`). Estilo, TileJSON e tiles validados com `HTTP 200` para `https://pedehub.vercel.app/` e `https://pedehub-entregador.vercel.app/`.
  - **Chave Android (`pedehub-dev-maps-android`):** configurada exclusivamente no `.env` local de build de `apps/driver-mobile` (`VITE_DELIVERY_MAP_PROVIDER_APPROVED=true` + `VITE_DELIVERY_MAP_STYLE_URL`), validada com `Referer: https://localhost/` (`HTTP 200`).
  - **Sistema legado (`gestordelivery-apigestor` e projetos legados na Vercel):** verificado sem nenhuma variável `GEOAPIFY_*` ou `MAP_STYLE`.
  - **Pendência explícita de segurança (backend):** a chave privada `GEOAPIFY_API_KEY` no container `backend API` do Dokploy (`sha8=77054B0C`, com IP público de saída `163.176.157.205`) ainda é a mesma chave anteriormente exposta nos bundles Web antes da rotação; embora já removida dos bundles Web e do novo APK, sua substituição definitiva por uma chave exclusiva de backend restrita ao IP `163.176.157.205` e subsequente revogação da `sha8=77054B0C` permanecem pendentes.
- **CORS DEV:** `CORS_ORIGINS` corrigida na API DEV (`projeto-saas-delivery-dev-backend-api`) incluindo `https://pedehub-entregador.vercel.app`, com preflight `OPTIONS /api/driver-app/state` retornando `204` e `access-control-allow-origin`. Serviço legado `gestordelivery-apigestor` preservado intacto.
- **Coordenação com `feat/mvp15-mvp13d-commercial-billing`:** worktree existente em `C:/Projetos/Sistema-SaaS-Billing` (`bf00714`) validada sem conflitos de merge contra `main@a465728` (`git merge-tree` limpo); migrations candidatas (`20261218203000_mvp15_mvp13d_plan_publication.sql` e `20261218203100_mvp15_mvp13d_billing_reconciliation.sql`) mantêm ordem sequencial (`#74`/`#75`) posterior à `#73`.

---

## 3. Variáveis de Ambiente Envolvidas

- `apps/api` (Dokploy DEV): `GEOAPIFY_API_KEY` (privada, servidor; rotação definitiva pendente), `GEOAPIFY_ROUTING_ENABLED=true`, `GEOAPIFY_BASE_URL`, `GEOAPIFY_CACHE_TTL_MS`, `GEOAPIFY_STORE_RATE_LIMIT_PER_MINUTE`, `CORS_ORIGINS` (inclui `https://pedehub-entregador.vercel.app` e `https://localhost`).
- `apps/driver-mobile` (Vercel `pedehub-entregador` + build local APK): `VITE_DELIVERY_MAP_PROVIDER_APPROVED=true`, `VITE_DELIVERY_MAP_STYLE_URL` (chave Web na Vercel; chave Android no `.env` local do APK).
- `apps/merchant-web` (Vercel `sistema-saas-delivery`): `NEXT_PUBLIC_DRIVER_APP_URL=https://pedehub-entregador.vercel.app`, `NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED=true`, `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL` (chave Web).

---

## 4. Registro de Publicação DEV e Homologação Aprovada

1. **Integração:** PR #97 retirada de Draft e integrada na `main` em `a465728480cf013491bc9ac157ceba11a1860906` (CI pós-merge `50397383944` SUCCESS).
2. **Banco Self-Hosted DEV:** backup lógico (`dev_pre_m73_20261218T215939Z.dump`, `8.544.196` bytes, SHA-256 `4b36ce0fc0cc691eb4f3955aa2bec2a3026777af4f360f0943d052229d857fcb`) restaurado e validado em `restore_check_m73`; migration `#73` aplicada como `supabase_admin` (`73/73` sincronizadas via `migration-gate.cjs --target=self-hosted-dev`).
3. **Publicação DEV:**
   - `backend API` (Dokploy): deploy `OG7YxVh6BnbrjBY84yg7W` (`done`, `main@a465728`).
   - Merchant Web (`https://pedehub.vercel.app`): deployment `dpl_BfbUEXoB4coEZyGhDhSdSfZXJEQh` (`READY`, com correção da associação do domínio `pedehub.vercel.app` para esse deployment).
   - Entregador Web (`https://pedehub-entregador.vercel.app`): deployment `dpl_7y8sBoVQtaJdoT1iGvTWBR4LG9Fv` (`READY`, `DRIVER_WEB_HAS_WEB_KEY=True`, `DRIVER_WEB_HAS_OLD_KEY=False`).
   - Storefront (`https://cardapio-pedehub.vercel.app`): deployment `dpl_497x1PmQnj7uCvuroHbZzZWrYTRQ` (`READY`).
4. **APK DEV homologado:** `C:\Projetos\PedeHub-Artefatos\Android\MVP-22\pedehub-entregador-dev-main-a4657284-fcm-map-rotated.apk` (`com.pedehub.entregador.dev`, `7.894.422` bytes, SHA-256 `A462E71A72252697D0695AE4C58002C3AE7FFC2DED8AE60B1D3547E010DE665B`, com FCM e chave Geoapify Android).
5. **Homologação:** proprietário confirmou a aprovação dos testes funcionais da logística e do PedeHub Entregador no ambiente DEV, incluindo o acesso às páginas Web após a correção do domínio `pedehub.vercel.app`. Gestor Android R3, PR #20, flags financeiras e worktrees preservados.
6. **Próximo passo:** dar continuidade ao incremento `MVP-15 + MVP-13D` na branch/worktree existente `feat/mvp15-mvp13d-commercial-billing` (`C:/Projetos/Sistema-SaaS-Billing`).

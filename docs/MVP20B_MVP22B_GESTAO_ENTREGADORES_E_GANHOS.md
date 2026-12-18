# MVP-20B + MVP-22B — Experiência Operacional e Gestão Profissional de Entregadores

> **Estado:** Implementado localmente em `feat/mvp20b-22b-delivery-ux-driver-management` (sobre `main@3dccec1`), com migration `#73` candidata (`20261218120000_mvp20b_22b_driver_management_remuneration.sql`). Merge na `main`, aplicação da migration `#73` no Self-Hosted DEV (hoje `72/72`), deploy, ajuste pendente de `CORS_ORIGINS` (se aplicável) e homologação física/Web são gates separados.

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

- Adaptador `DeliveryRoutingProvider` (`apps/api/src/modules/deliveries/routing.provider.ts`) implementado para **Geoapify Routing (`v1/routing`)**, ativo somente quando `GEOAPIFY_API_KEY` e `GEOAPIFY_ROUTING_ENABLED=true` estiverem configurados no backend.
  - A distância utilizada na remuneração por faixas (`order_delivery_runs.route_distance_meters`) vem **exclusivamente** da rota viária `loja -> cliente` (sem fallback para posição GPS do entregador, rota restante ou linha reta; se indisponível, preserva valor canônico já validado ou mantém `missing_road_distance`).
  - A rota dinâmica `posição atual -> destino` alimenta apenas navegação e ETA exibidos ao entregador.
- **Requisitos Geoapify (roteamento e mapa-base):**
  - **Backend (`apps/api` no Dokploy):** configurar `GEOAPIFY_API_KEY` (chave privada dedicada ao servidor; nunca usar `NEXT_PUBLIC_*` ou `VITE_*`) e `GEOAPIFY_ROUTING_ENABLED=true` (com `GEOAPIFY_BASE_URL=https://api.geoapify.com` padrão, cache TTL `300000ms` e rate limit por loja padrão `30 req/min` ajustáveis). Sem essa configuração (`GEOAPIFY_CONFIGURED=false` atualmente no container DEV), o sistema não usa instâncias públicas de demonstração, exibe `"Rota viária e tempo estimado indisponíveis neste ambiente"`, mantém Google Maps/Waze e sinaliza `missing_road_distance` quando tabela por distância exige resolução manual.
  - **Mapa-base Web/Android (`MapLibre`):** configurar `VITE_DELIVERY_MAP_PROVIDER_APPROVED=true` e `VITE_DELIVERY_MAP_STYLE_URL` (`apps/driver-mobile` na Vercel e build APK), e `NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED=true` / `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL` (`apps/merchant-web`), apontando para URL de `style.json` HTTPS aprovada (ex.: Geoapify Maps API `https://maps.geoapify.com/v1/styles/<estilo>/style.json?apiKey=<CHAVE_PUBLICA_RESTRITA>`, com chave distinta restrita por HTTP referrer/domínio no painel do provedor e atribuição OpenStreetMap/Geoapify visível no mapa). Enquanto `false`/vazio, apenas marcadores/atalhos Maps/Waze são exibidos.
- **Causa raiz do CORS DEV observada:** verificado ao vivo que `OPTIONS https://api2.kigula.dpdns.org/api/driver-app/state` retorna `204` com `access-control-allow-origin: https://pedehub.vercel.app`, mas retorna `404` (`GET /api/health` também omite o cabeçalho) para `Origin: https://pedehub-entregador.vercel.app`. Inspeção somente leitura no host Dokploy identificou que o container em execução da API PedeHub (`projeto-saas-delivery-dev-backend-api-oihlpm.1.*`) possui `CORS_ORIGINS=https://pedehub.vercel.app,https://cardapio-pedehub.vercel.app,https://pedehub-admin.vercel.app,https://platform-admin-one-kappa.vercel.app,https://pedehub-pv.vercel.app,https://localhost` (**sem `https://pedehub-entregador.vercel.app`**), enquanto `gestordelivery-apigestor` é outro serviço legado no mesmo host. Requer adicionar `https://pedehub-entregador.vercel.app` em `CORS_ORIGINS` no projeto `backend-api` do Dokploy e reimplantar/recarregar o container.
- **Coordenação com `feat/mvp15-mvp13d-commercial-billing`:** as migrations candidatas desse incremento paralelo (`20261218203000_mvp15_mvp13d_plan_publication.sql` e `20261218203100_mvp15_mvp13d_billing_reconciliation.sql`) usam timestamps posteriores à migration `#73` deste incremento (`20261218120000_mvp20b_22b_driver_management_remuneration.sql`), sem colisão de tabelas, RPCs ou documentos (`MVP15_MVP13D_COMERCIALIZACAO_SAAS.md`). A ordem oficial permanece: `#73` (MVP-20B+22B) → rebase/merge do MVP-15+13D (`#74`/`#75`).

---

## 3. Variáveis de Ambiente Envolvidas

- `apps/api`: `GEOAPIFY_API_KEY` (privada, servidor), `GEOAPIFY_ROUTING_ENABLED=false` (`true` após configurar chave), `GEOAPIFY_BASE_URL`, `GEOAPIFY_CACHE_TTL_MS`, `GEOAPIFY_STORE_RATE_LIMIT_PER_MINUTE`, `CORS_ORIGINS` (incluir `https://pedehub-entregador.vercel.app` no projeto DEV `projeto-saas-delivery-dev-backend-api`).
- `apps/driver-mobile`: `VITE_DELIVERY_MAP_PROVIDER_APPROVED=false`, `VITE_DELIVERY_MAP_STYLE_URL` (públicas, com chave cliente restrita se provedor exigir).
- `apps/merchant-web`: `NEXT_PUBLIC_DRIVER_APP_URL` (ex.: `https://pedehub-entregador.vercel.app`), `NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED`, `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL`.

---

## 4. Ordem de Publicação DEV e Roteiro de Homologação

1. CI verde na Draft PR #97 + revisão e merge da PR #97 em `main`.
2. Backup lógico + validação de restauração no Self-Hosted DEV → `migration-gate.cjs --target=self-hosted-dev` → aplicar migration `#73` (`20261218120000_mvp20b_22b_driver_management_remuneration.sql`) como `supabase_admin`.
3. No projeto `projeto-saas-delivery-dev-backend-api` do Dokploy: atualizar `CORS_ORIGINS` para incluir `https://pedehub-entregador.vercel.app` (e opcionalmente `GEOAPIFY_API_KEY` + `GEOAPIFY_ROUTING_ENABLED=true`) e publicar a nova `backend API` após a migration `#73`.
4. Confirmar deploy do `merchant-web` (`pedehub.vercel.app`) e `driver-mobile` Web (`pedehub-entregador.vercel.app`), além das variáveis públicas de estilo MapLibre caso provedor de mapa aprovado esteja habilitado, e gerar APK DEV atualizado a partir da `main` com `google-services.json` de `com.pedehub.entregador.dev`.
5. **Homologação física/Web pelo proprietário:** cadastro/convite/edição/desativação em `/deliveries/drivers`; regra de remuneração + turno + 1 entrega paga em `/deliveries/remuneration`; jornada no navegador (`https://pedehub-entregador.vercel.app`) e no Android (permissões contextuais, FCM, GPS background em rota, retorno, Ganhos e Perfil > Privacidade), mantendo Gestor R3 intacto.
6. Somente após o merge e aplicação da `#73`, prosseguir com o incremento paralelo `MVP-15 + MVP-13D` (`#74`/`#75`).

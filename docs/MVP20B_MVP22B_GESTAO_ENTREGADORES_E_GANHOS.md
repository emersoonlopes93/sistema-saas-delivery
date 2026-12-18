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

## 2. Provedor de Rota e Limitações Reais

- Adaptador `DeliveryRoutingProvider` (`apps/api/src/modules/deliveries/routing.provider.ts`) implementado para **Geoapify Routing (`v1/routing`)**, ativo somente quando `GEOAPIFY_API_KEY` e `GEOAPIFY_ROUTING_ENABLED=true` estiverem configurados no backend.
- **Estado atual em DEV:** `GEOAPIFY_API_KEY` não está configurada no container `backend API` (`GEOAPIFY_CONFIGURED=false`). O sistema **não** utiliza instâncias públicas de demonstração, **não** desenha linhas retas como trajeto viário e exibe honestamente `"Rota viária e tempo estimado indisponíveis neste ambiente"`, preservando Google Maps/Waze e sinalizando `missing_road_distance` quando tabela por distância é usada sem distância viária.
- **CORS DEV:** verificado em `https://api2.kigula.dpdns.org/api/driver-app/state` que `Origin: https://pedehub-entregador.vercel.app` ainda não retorna `access-control-allow-origin` até atualização/redeploy efetivo de `CORS_ORIGINS` no Dokploy.

---

## 3. Variáveis de Ambiente Envolvidas

- `apps/api`: `GEOAPIFY_API_KEY` (privada), `GEOAPIFY_ROUTING_ENABLED=false`, `CORS_ORIGINS` (incluir `https://pedehub-entregador.vercel.app`).
- `apps/driver-mobile`: `VITE_DELIVERY_MAP_PROVIDER_APPROVED=false`, `VITE_DELIVERY_MAP_STYLE_URL` (públicas, opcionais).
- `apps/merchant-web`: `NEXT_PUBLIC_DRIVER_APP_URL` (ex.: `https://pedehub-entregador.vercel.app`).

---

## 4. Ordem de Publicação DEV e Roteiro de Homologação

1. CI verde + revisão e merge da PR em `main`.
2. Backup lógico + validação de restauração no Self-Hosted DEV → `migration-gate.cjs --target=self-hosted-dev` → aplicar migration `#73` (`20261218120000_mvp20b_22b_driver_management_remuneration.sql`) como `supabase_admin`.
3. Atualizar `CORS_ORIGINS` (se ainda pendente no container) e publicar `backend API` no Dokploy após a migration `#73`.
4. Confirmar deploy do `merchant-web` (`pedehub.vercel.app`) e `driver-mobile` Web (`pedehub-entregador.vercel.app`), e gerar APK DEV atualizado a partir da `main` com `google-services.json` de `com.pedehub.entregador.dev`.
5. **Homologação física/Web pelo proprietário:** cadastro/convite/edição/desativação em `/deliveries/drivers`; regra de remuneração + turno + 1 entrega paga em `/deliveries/remuneration`; jornada no navegador e no Android (permissões contextuais, FCM, GPS background em rota, retorno, Ganhos e Perfil > Privacidade), mantendo Gestor R3 intacto.

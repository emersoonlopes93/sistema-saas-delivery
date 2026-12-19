# MVP-20 + MVP-22 — Logística Própria, Gestão de Entregas e Aplicativo do Entregador (Android)

**Status:** Integrado em `main`, publicado no ambiente DEV e **aprovado pelo proprietário nos testes funcionais de logística e do PedeHub Entregador** (consolidado com o acabamento MVP-20B + MVP-22B na PR #97 · `main@a465728480cf013491bc9ac157ceba11a1860906` · DEV `73/73` · Gestor Android R3 `com.pedehub.gestor` e PR #20 preservados intactos).
**Histórico inicial:** PR #95 (`73893681e10f1858e839bee95f7f0c4a42155c26`), PR #96 (`3dccec1e2c1b1a8120c322e3ccb0ba8f5893bedf`) e migration `#72`; complementado pela PR #97 e migration `#73` (ver [MVP20B_MVP22B_GESTAO_ENTREGADORES_E_GANHOS.md](MVP20B_MVP22B_GESTAO_ENTREGADORES_E_GANHOS.md)).
**Base Git inicial:** `c330a4c7b56c39e2474ac81f93f0f57f13ed6665`.

---

## 1. Escopo e Decisões Arquiteturais

### Dentro do incremento
- **Segurança & RBAC (bloqueadores corrigidos):**
  - Remoção de `ORDERS_VIEW` do papel `driver` em `packages/permissions/src/index.ts`; criação de `DELIVERIES_DRIVER_APP` (`deliveries:driver_app`) e `canUseOperationalNotifications(role)`.
  - `PermissionsGuard` estendido com `@RequireAnyPermission(...)` para manter acesso de `driver` apenas a `/notifications` e `/notifications/native/*` (filtrados por atribuição/audiência) enquanto bloqueia (`403`) listagem administrativa de pedidos, detalhes gerais, dashboard, pós-venda e avaliações.
  - `AuthGuard` exige sessão ativa (`session_id`) e rejeita usuários assistidos/plataforma para `x-pedehub-client: driver-mobile`.
  - Módulo comercial `delivery_fleet` exigido em `/driver-app/*` e `/deliveries/fleet/*`; fluxo básico contratado anterior permanece preservado.
- **Persistência aditiva (Migration 72 — `20261217120000_mvp20_22_own_delivery_driver_app.sql`):**
  - `driver_operational_sessions`: jornada operacional (1 sessão ativa por entregador via índice único parcial + `generation` para fencing).
  - `order_delivery_runs`: corrida associada à versão atual da atribuição (`offered -> accepted -> picked_up -> en_route -> at_destination -> delivered | rejected | invalidated | exception`), com `stop_sequence` editável. **Não** cria segunda máquina de estados do pedido: `orders.operational_status` permanece canônico.
  - `delivery_run_events`: auditoria operacional sem PII e sem coordenadas, com `idempotency_key` e unicidade por evento de ciclo de vida por versão.
  - `driver_last_locations`: apenas a última posição operacional por entregador/tenant, com TTL curto (`120s`) e limpeza automática (`cleanup_driver_last_locations()`).
  - Trigger `trigger_orders_sync_delivery_run`: cancelamentos ou conclusões vindos do fluxo normal, PDV ou integrações sincronizam/invalidam automaticamente a corrida correspondente.
  - Extensão aditiva FCM: `native_push_devices.app_kind` (`merchant_mobile` default vs `driver_mobile`), eventos `delivery.assigned` e `delivery.unassigned`, mantendo assinatura original `register_native_push_device` (12 args) intacta e adicionando `register_native_push_device_v2`.
- **Backend (`apps/api`):**
  - `DriverAppController` (`/driver-app/*`) e `DriverAppService`: jornada, heartbeat, consentimento GPS, comandos idempotentes fenced por sessão + `expectedAssignmentVersion`, cálculo de valor a receber sem inventar cobrança em pedidos pagos/marketplace.
  - `FleetController` (`/deliveries/fleet/*`) e `FleetService`: visão consolidada de presença/GPS, atribuição em lote atômica (tudo-ou-nada, máx. 10 pedidos, override offline com justificativa obrigatória), reordenação de paradas, resolução de ocorrências (`resume` / `unassign`).
  - `OrdersService.publicTracking` (`GET /public/orders/:token`, `Cache-Control: no-store`): retorna `deliveryLocation` aproximado (~100 m) somente quando `fulfillment_type='delivery'`, `operational_status='dispatched'`, `delivery_ownership='merchant'`, parada corrente ativa, sessão/consentimento válidos e dentro do TTL; `etaAvailable: false`.
- **Painel do Lojista (`apps/merchant-web/src/app/deliveries/`):**
  - Evolução da página existente `/deliveries`: lista de entregadores com presença real (`offline`, `available`, `on_route`, `paused`, `no_signal`), alerta de saída offline com corridas ativas, seleção em lote, grupo de paradas com ordenação manual e sugestão aproximada por proximidade (linha reta, claramente identificada), resolução de ocorrências, atalho para `/team` e mapa MapLibre com fallback seguro sem WebGL ou provedor aprovado.
- **Rastreio Público (`apps/storefront/src/app/order/[token]/`):**
  - Exibe posição aproximada apenas durante `dispatched` no trecho do próprio pedido, com fallback transparente quando GPS/ETA estão indisponíveis.
- **Aplicativo Android do Entregador (`apps/driver-mobile`):**
  - `com.pedehub.entregador` (DEV: `com.pedehub.entregador.dev`), nome `PedeHub Entregador`, Keystore próprio (`pedehub.entregador.v1`), `allowBackup="false"`, zero PII persistida offline.
  - Telas: Login/Recuperação, Seleção de unidade (`driver` apenas), Início (jornada + consentimento GPS), Corridas (ofertas/ativas/concluídas), Detalhe (aceite, recusa com motivo, chegada à loja, retirada, saída, chegada ao destino, ocorrência, conclusão, navegação externa Google Maps/Waze com fallback textual), Histórico próprio mínimo e Conta.
  - Serviço nativo Android `DriverLocationForegroundService` (`foregroundServiceType="location"`) com notificação persistente e botão "Desligar localização", coordenador JVM testável (`DriverLocationCoordinator`), encerramento imediato em 401/403/409/offline/logout/conclusão, sem enfileiramento offline e sem restart silencioso no boot.

### Fora do incremento (backlog pós-lançamento)
- Otimização VRP/roteamento viário contratado, geofencing, histórico de trajetos/heatmaps, remuneração/comissões por entrega, ponto trabalhista, chat, foto/assinatura/PIN, iOS, publicação em loja, contratação SaaS.

---

## 2. Privacidade, Retenção e TTLs

| Dado | Onde | Retenção / TTL | Regra de exposição |
| --- | --- | --- | --- |
| Presença online | `driver_operational_sessions.last_heartbeat_at` | TTL **90s** (`driver_presence_ttl_seconds()`) | Sem heartbeat -> `no_signal`; >1h -> encerrada por cleanup |
| Última posição GPS | `driver_last_locations` | TTL **120s** (`driver_location_ttl_seconds()`) | Removida imediatamente ao pausar/encerrar jornada, revogar consentimento, chegar ao destino, concluir, cancelar ou reatribuir; cleanup periódico a cada 5 min |
| Posição pública ao consumidor | `delivery_public_position(order_id)` | TTL **120s** + arredondamento ~100 m (`round(..., 3)`) | Somente `dispatched` + entrega própria + parada corrente + sessão/consentimento ativos |
| Push na tela bloqueada | `DriverNotificationDisplay` / FCM data-only | — | Texto genérico sem nome, endereço, telefone, valor ou coordenadas |

---

## 3. Estado da Entrega por Camada

- **Implementado localmente:** Migration 72, contratos (`@saas/contracts`, `@saas/permissions`), API (`@saas/api`), Merchant Web (`/deliveries`), Storefront (`/order/[token]`), Driver Mobile (`apps/driver-mobile`), CI (`driver-android.yml`, `ci-classify-changes.cjs`).
- **Validado localmente:** Testes automatizados de permissões, API (521 testes), CI classifier, builds de `contracts`, `permissions`, `api`, `driver-mobile`, `merchant-web`, `storefront`, e testes JVM + lint + APK DEV do `driver-mobile`.
- **Pendente de gate (não executado remotamente):**
  1. Merge na `main` (após CI verde e revisão).
  2. Aplicação da migration 72 no Supabase Self-Hosted DEV (`scripts/migration-gate.cjs --target=self-hosted-dev`) após backup lógico restaurado e autorização explícita.
  3. Deploy de API (`api2.kigula.dpdns.org`) e frontends (`pedehub.vercel.app`, `cardapio-pedehub.vercel.app`).
  4. Configuração de Firebase DEV (`google-services.json` para `com.pedehub.entregador.dev`) caso push real seja ativado em DEV (sem sobrescrever `merchant-mobile`).
  5. **Homologação física** em dispositivo Android real ao lado do Gestor R3.

---

## 4. Roteiro de Homologação Física (Pós-Deploy DEV)

1. Instalar `com.pedehub.entregador.dev` no dispositivo físico mantendo `com.pedehub.gestor.dev` (R3) instalado; confirmar ausência de colisão de ícones/canais.
2. Login com conta `driver` e seleção de unidade; confirmar bloqueio de conta não-driver.
3. Ficar Online -> atribuir individual e em lote no Merchant Web -> verificar chegada na lista e via FCM (foreground/background/tela bloqueada, toque abre `/runs`).
4. Aceitar -> avisar chegada à loja -> confirmar retirada -> autorizar GPS -> sair para entrega -> validar notificação persistente Android de localização, posição no mapa do gestor e no rastreio público (`/order/[token]`) com tela bloqueada e navegação externa Google Maps/Waze.
5. Testar 2 entregas em grupo: confirmar que o segundo consumidor **não** vê posição enquanto o entregador atende a primeira parada.
6. Testar recusa, ocorrência, reatribuição, encerramento offline no meio da corrida (GPS para imediatamente; pedido permanece aberto para o gestor) e revogação de vínculo.
7. Confirmar Gestor Android R3 intacto.

---

## 5. Requisitos Mínimos para Preparação de Homologação DEV (Sem Alterações Remotas Nesta Etapa)

1. **Entitlement `delivery_fleet` no tenant de homologação:**
   - Conforme `supabase/migrations/00003_seed_initial_data.sql`, o módulo `delivery_fleet` compõe o plano `Pro` (`plan_entitlements`). O tenant de homologação deve estar vinculado a um plano com `delivery_fleet` ativo para liberar `/driver-app/*` e `/deliveries/fleet/*`.
2. **Firebase DEV para `com.pedehub.entregador.dev` (preservando Gestor R3):**
   - Registrar o app Android `com.pedehub.entregador.dev` no projeto Firebase DEV autorizado (sem remover ou sobrescrever o registro/config de `com.pedehub.gestor.dev`).
   - Baixar o `google-services.json` específico do `com.pedehub.entregador.dev` e colocá-lo em `apps/driver-mobile/android/app/google-services.json` (arquivo não versionado/segredo local).
   - O `build.gradle` de `apps/driver-mobile/android/app/` aplica `com.google.gms.google-services` automaticamente quando `google-services.json` está presente; sem ele, o app compila e opera normalmente com fallback sem FCM.
3. **Chave pública Supabase e endpoints DEV no APK:**
   - Preencher `apps/driver-mobile/.env` (não versionado) com `VITE_APP_ENV=dev`, `VITE_API_URL=https://api2.kigula.dpdns.org/api`, `VITE_SUPABASE_URL=https://supabase-dev.kigula.dpdns.org` e `VITE_SUPABASE_PUBLISHABLE_KEY=<chave_publishable_dev>`.
   - Gerar o APK com FCM habilitado via `pnpm.cmd --filter @saas/driver-mobile run android:build` (após posicionar `google-services.json` e `.env`).
4. **Aplicação da Migration `#72` no Self-Hosted DEV:**
   - Executar backup lógico cifrado e validar restauração em ambiente isolado.
   - Rodar pré-check `node scripts/migration-gate.cjs --target=self-hosted-dev` e aplicar `20261217120000_mvp20_22_own_delivery_driver_app.sql` com identidade executora autorizada (`supabase_admin`).
5. **Publicação coordenada (API, Merchant Web e Storefront):**
   - Publicar `apps/api` no Dokploy (`api2.kigula.dpdns.org`), `apps/merchant-web` (`pedehub.vercel.app`) e `apps/storefront` (`cardapio-pedehub.vercel.app`) após merge aprovado na `main`.
   - Indisponibilidade de ETA real documentada: nenhum provedor de roteamento viário está contratado/aprovado; o sistema exibe explicitamente `ETA indisponível`.


---

## 6. Aplicativo Web do Entregador (mesma base `apps/driver-mobile`)

**Estratégia:** `apps/driver-mobile` é a base única para Android (Capacitor) e navegador, no mesmo padrão do frontend independente do sistema legado. Não existe `apps/driver-web`, backend novo, autenticação própria ou duplicação de telas.

| Aspecto | Android (APK) | Navegador (Vercel) |
|---|---|---|
| Login / seleção de unidade / corridas / ações | Sim | Sim (mesmas telas e API) |
| Sessão | Supabase, Keystore nativo | Supabase, armazenamento padrão do navegador (mesmo modelo do Merchant Web) |
| FCM nativo | Sim (quando Firebase configurado) | **Não** — usar atualização manual/polling |
| GPS em segundo plano | Sim (Foreground Service) | **Não** — o consentimento de GPS é recusado no navegador (a UI não registra consentimento sem coleta real) |
| Navegação Google Maps/Waze | Sim | Sim (links seguros) |

**Navegador:** a tela inicial informa "Versão web: sem notificações nativas (FCM) e sem GPS em segundo plano". O botão de GPS fica desabilitado e `toggleGpsConsent` recusa autorizar fora do Android. A API continua sendo a única fonte de verdade: RBAC, RLS, `auth_session_id`, fencing e entitlement `delivery_fleet` valem igualmente para o cliente web.

**Merchant Web — conta exclusivamente `driver`:** se todos os vínculos ativos da conta forem `driver` (`isDriverOnlyAccount`), o shell não renderiza o painel administrativo: redireciona para `NEXT_PUBLIC_DRIVER_APP_URL` (origem HTTPS limpa validada por `resolveDriverAppUrl`; sem tokens/parâmetros) ou, se ausente/inválida, exibe orientação clara. Contas com qualquer vínculo administrativo (inclusive em outra empresa) preservam o Merchant Web; para elas, a restrição por papel/rota (`/deliveries`) permanece como defesa adicional.

### Configuração de publicação (preparada, **não executada**)

- Projeto Vercel proposto: `pedehub-entregador` (domínio desejado `pedehub-entregador.vercel.app`, sujeito a disponibilidade), **Root Directory `apps/driver-mobile`**, com "Include source files outside of the Root Directory" habilitado. [`apps/driver-mobile/vercel.json`](../apps/driver-mobile/vercel.json) define install/build do monorepo (`pnpm --filter @saas/driver-mobile run build`), `dist` e cabeçalhos de segurança (`X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS, `no-store` no `index.html`). Não há roteador por URL (navegação por estado), portanto não há rewrites SPA.
- Variáveis públicas do projeto Vercel: `VITE_APP_ENV=dev`, `VITE_API_URL=https://api2.kigula.dpdns.org/api`, `VITE_SUPABASE_URL=https://supabase-dev.kigula.dpdns.org`, `VITE_SUPABASE_PUBLISHABLE_KEY=<publishable/anon>` (nunca service_role; o build recusa chave não publicável). `VITE_MOBILE_BROWSER_TEST` deve permanecer ausente/false.
- **CORS (gate de configuração remota):** incluir exatamente `https://pedehub-entregador.vercel.app` em `CORS_ORIGINS` da API (lista explícita já suportada por `createCorsOptions`; sem wildcard e sem alteração de código). Os cabeçalhos `Authorization`, `x-tenant-id`, `x-store-id`, `x-pedehub-client` e `Idempotency-Key` já estão na allowlist. Manter as origens existentes (inclusive `https://localhost` do Capacitor).
- **Merchant Web:** definir `NEXT_PUBLIC_DRIVER_APP_URL=https://pedehub-entregador.vercel.app` (variável pública, somente origem).
- **Supabase Auth:** login por e-mail/senha não exige redirecionamento adicional; convites/recuperação seguem as URLs já autorizadas.

### Pendências de homologação do navegador

A validação ponta a ponta no navegador (login → unidade → corridas → ações) requer API com migration #72 e deploy, além de uma conta `driver` real em DEV. Até lá estão comprovados somente build, testes unitários e verificação estática. Nenhuma publicação, CORS ou variável remota foi alterada.

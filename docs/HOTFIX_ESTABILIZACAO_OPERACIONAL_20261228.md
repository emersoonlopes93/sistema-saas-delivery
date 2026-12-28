# PedeHub — Relatório Técnico do Hotfix de Estabilização Operacional e UX

**Data:** 28/12/2026  
**Branch:** `fix/merchant-mobile-storefront-stability`  
**Worktree isolada:** `C:\Projetos\Sistema-SaaS-Hotfix` (baseada em `origin/main@4c27650`, preservando integralmente o workspace `C:\Projetos\Sistema-SaaS` e o **MVP-27A.1 / PR #131**).  
**Migration aditiva local:** `supabase/migrations/20270102120000_native_push_all_operational_categories.sql` (numerada após `20261231120000` do MVP-27A.1; **não aplicada** em bancos remotos).

---

## 1. Auditoria de PRs e Artefatos Publicados

| PR | Estado em `origin/main` | Conteúdo relevante | Ação neste hotfix |
| --- | --- | --- | --- |
| **#107** | Integrada (`0f4f512`) | Radar operacional e `DispatchDialog` (`MVP-20C`/`22C`) | Preservada; `DispatchDialog` redesenhado e tokens Tailwind mobile corrigidos |
| **#112** | Integrada (`a89110e`) | Melhorias de alertas Android (`MVP-24A.1`) | Preservada e expandida com modos independentes por evento |
| **#118** | Integrada (`a3221c9`) | CEP/autocomplete/mapa no onboarding (`MVP-16F.1`) | Reaproveitado `GET /onboarding/cep/:cep` em `StoreSettings` |
| **#125** | Branch remota aberta (`eac8c2d`, em draft) | Confirmação responsiva storefront, resumo WhatsApp, endereço estruturado `OrderDetail`, onboarding v2 | **Recuperada seletivamente** sem cherry-pick indiscriminado |
| **#131** | Em andamento no workspace principal (`ddb3351`) | MVP-27A.1 Funcionários e Equipe e Acessos | **100% preservada**; zero arquivos tocados em `C:\Projetos\Sistema-SaaS` |

### Inventário dos APKs encontrados em disco (origem e metadados)

| Artefato | Localização | Tamanho (bytes) | SHA-256 | Observação |
| --- | --- | --- | --- | --- |
| `pedehub-gestor-prod-debug-20261226-2252.apk` | `C:\Projetos\PedeHub-Artefatos\Android\Builds\Nova pasta` | `9.282.153` | `ECE0C38763F5ECF37EAF040D238766BF50EB...` | Cópia idêntica ao `2347` (mesmo hash); anterior ao hotfix |
| `pedehub-gestor-prod-debug-20261223-0005.apk` | `C:\Projetos\PedeHub-Artefatos\Android\Builds\Nova pasta` | `8.540.334` | `17D5C186850CCF820456ED96FB7DD5E613F0...` | Build anterior |
| `pedehub-gestor-dev-20261222-0427.apk` | `C:\Projetos\PedeHub-Artefatos\Android\Builds\Nova pasta` | `8.066.374` | `82B1E0A3C668B2821515EC92E3991843C3A1...` | Build DEV anterior |
| `app-dev-debug.apk` (PR #125) | `C:\Projetos\Sistema-SaaS-PR125\...\dev\debug` | `8.764.967` | `D4E02502CBDE8E616828785FC4AC66D24F15C1CABB18864CF57EF2F9B5E0A03B` | `com.pedehub.gestor.dev` `0.1.0-dev` |
| `app-prod-debug.apk` (PR #125) | `C:\Projetos\Sistema-SaaS-PR125\...\prod\debug` | `8.022.162` | `B6944B69FF112E3AF1E7D015139901C8DFC306AB29D6B07CCA8FBC49353568AB` | `com.pedehub.gestor` `0.1.0` |
| **`pedehub-gestor-dev-hotfix-20261228.apk` (novo)** | **`C:\Projetos\PedeHub-Artefatos\Android\Hotfix-20261228`** | **`8.035.598`** | **`2383FAE9B6369F4EFB26B5C425573606FC08150CE79D4329B9EDED50A2001102`** | `com.pedehub.gestor.dev` · `devDebug` · `versionCode=1` · `0.1.0-dev` · `minSdk=26` · **FCM compilado** (`processDevDebugGoogleServices`) |

> **Nota de ambiente:** Os arquivos `.env` e `.env.local` de `C:\Projetos\Sistema-SaaS\apps\merchant-mobile` apontam para **PROD** (`api.pedehub.com`). Para o APK DEV deste hotfix foi utilizado o `.env` DEV (`api2.kigula.dpdns.org`, `supabase-dev.kigula.dpdns.org`, `VITE_STOREFRONT_URL=https://cardapio-pedehub.vercel.app`, `VITE_MOBILE_BROWSER_TEST=false`).

---

## 2. Diagnóstico Individual dos Nove Problemas

### 2.1 P0 — Notificações Android em segundo plano
- **Causas confirmadas:**
  1. **Divergência crítica contrato × PostgreSQL (`23514`):** `apps/merchant-mobile/src/push.ts` enviava `OPERATIONAL_NOTIFICATION_EVENT_TYPES` (**18** eventos, incluindo exclusivos do entregador) e `registerNativeDeviceSchema` aceita `1..18`, porém a constraint `native_push_devices_categories_check` (migration `20261217120000`) aceitava apenas **1..8** eventos. Todo registro de dispositivo do Gestor falhava na RPC `register_native_push_device_v2`, impedindo criação de `native_binding` e entrega FCM em segundo plano. Por isso alertas só funcionavam com o app aberto (via polling foreground de `OperationalAlerts`).
  2. **Onboarding prematuro:** `permissions-onboarding.ts` gravava `merchant_permissions_onboarded_v1 = "1"` **antes** de confirmar o sucesso de `enablePush()`, impedindo nova tentativa automática após falha ou cancelamento.
  3. **Payload e voz em segundo plano:** `PedeHubMessagingService.java` não recebia `eventType`/`origin`/`alertMode`/`voice`, exibindo apenas texto genérico sem suporte ao modo independente de voz em segundo plano.
- **Correção aplicada:**
  - Migration aditiva `20270102120000_native_push_all_operational_categories.sql` expandindo `native_push_devices_categories_check` para todos os 18 eventos canônicos, preservando RLS, ACLs e segregação de audiência entre `merchant_mobile` e `driver_mobile`.
  - `MERCHANT_NATIVE_PUSH_CATEGORIES` (16 eventos sem `delivery.assigned`/`delivery.unassigned`) em `@saas/contracts` + **fallback seguro** em `native-push.service.ts` para as 6 categorias core caso a RPC retorne `23514` em bancos ainda não migrados.
  - `permissions-onboarding.ts` v2 que diferencia `granted` / `denied` / `blocked` / `temporary_error` / `unsupported`, preserva preferências existentes e nunca marca sucesso antes do retorno real do registro.
  - `PedeHubSecurePlugin.java` ganhou `getNotificationStatus()` e `openNotificationSettings()`.
  - `PedeHubMessagingService.java` agora trata `alertMode=off`, usa canais `orders_{sound|silent}_{vibrate|quiet}`, mantém `VISIBILITY_PRIVATE` sem PII e executa voz best-effort (`MediaPlayer` MP3 / `TextToSpeech` pt-BR) respeitando deduplicação e supressão em foreground.
- **Hipóteses descartadas:** `pushTokenRotated` já possuía listener registrado em `screens.tsx`; o problema real não era ausência do listener, mas falha sistemática no registro + onboarding prematuro.
- **Limitações reais Android documentadas:**
  - **Encerramento normal vs. Forçar parada:** se o usuário acionar *"Forçar parada"* nas configurações do Android, o sistema bloqueia entrega FCM até o app ser reaberto manualmente.
  - **Voz em segundo plano:** executada de forma best-effort dentro de `onMessageReceived` em mensagens de alta prioridade; modos agressivos de economia de bateria/Doze de fabricantes podem atrasar ou limitar TTS/áudio. Nenhum serviço de foreground falso foi criado.

### 2.2 P1 — Redesign de Alertas e notificações
- Novo componente dedicado `apps/merchant-mobile/src/AlertsSettingsCard.tsx` (em `Mais → Conta, tema e preferências → Alertas e notificações`):
  - Exibe **7 estados reais**: *Notificações ativas* (permissão Android + vínculo ativo confirmado no servidor), *Permissão ainda não concedida*, *Permissão negada*, *Permissão bloqueada pelo Android*, *Registro pendente*, *Erro temporário de registro*, *Funcionalidade indisponível*.
  - Botão *"Permitir notificações neste aparelho"* aparece apenas quando necessário; *"Abrir configurações do aparelho"* quando bloqueado/negado.
  - Elimina jargões técnicos (*"Ativar push"*, *"Desativar push"*) e traduz erros internos para mensagens amigáveis.
  - *"Silenciar por 15 min"* visível quando ativo; *"Retomar alertas"* visível **somente** quando silenciado.
  - Inclui *"Testar alerta"*, toggle de alertas em foreground, vibração e volumes independentes de som e voz.

### 2.3 P1 — Personalização independente por evento
- Adicionados em `packages/contracts/src/notifications.ts` (armazenados no JSONB existente `user_operational_alert_preferences.preferences`, sem migration destrutiva):
  - `ALERT_DELIVERY_MODES`: `sound_and_voice`, `sound_only`, `voice_only`, `silent`, `off`.
  - `ALERT_EVENT_GROUPS`: cobre todos os 18 eventos operacionais agrupados intuitivamente.
  - `resolveEventAlertBehavior()` e `getEffectiveEventAlertMode()`: **se `eventModes[eventType]` estiver definido, `voice_only` NÃO é bloqueado por `soundEnabled=false`**; se omitido, preserva compatibilidade total com preferências legadas sem sobrescrevê-las.
- Integrado simultaneamente em **API (`native-push.service.ts`)**, **Gestor Android (`alert-policy.ts`, `alerts.tsx`, `AlertsSettingsCard.tsx`, `PedeHubMessagingService.java`)** e **Gestor Web (`order-alerts.ts`, `notification-center.tsx`)**.

### 2.4 P0 — Sincronização logística da 99Food
- **Causa confirmada:** Em `apps/api/src/modules/integrations/nine9food.adapter.ts` (`parseWebhookOrPollingPayload`), `osNum === 130 || osNum === 140` (`ORDER_READY`) era avaliado **antes** de `dsNum === 400` (`ORDER_DISPATCHED`) e `dsNum === 600` (`ORDER_DELIVERED`). Quando a entrega era feita pela própria 99Food (`delivery_type=1`), `order_status` podia permanecer `130`/`140` mesmo após retirada/rota (`delivery_status=400`/`PICKED_UP`), prendendo o pedido em *"Em andamento"*.
- **Correção aplicada:** Precedência canônica explícita: `cancelado (170/180/CANCEL) > entregue (160/600/DELIVERED) > em rota (150/400/PICKED/DELIVERING) > pronto (130/140) > confirmado (120)`. Chegada do entregador (`130`/`ARRIVED_AT_SHOP`) permanece em *"Em andamento"* com `courierArrivedAtStore=true`, e `500` não marca entregue nem chegada na loja. Classificação das abas continua 100% canônica em `order-list.ts` e `order-kanban.ts`. Nenhuma alteração financeira realizada.

### 2.5 P1 — Redesign de Montar rota (`DispatchDialog`)
- **Causa visual confirmada:** `apps/merchant-mobile/tailwind.config.cjs` tinha `theme.extend = {}` vazio e `tokens.css` não definia as variáveis HSL esperadas por `@saas/ui` (`--border-hsl`, `--muted-foreground`, `--destructive`, `--popover`, `--secondary`, `--accent-hsl`, `--input`, `--ring`), quebrando os estilos de `DispatchDialog` e `ModalForm` no mobile.
- **Correção aplicada:** Tokens semânticos Light/Dark adicionados em `tailwind.config.cjs` e `tokens.css` + redesign completo mobile-first de `packages/ui/src/dispatch-dialog.tsx` em cartões selecionáveis com áreas de toque `>= 44px`, avatares e badges de presença do entregador, destaque *"Sugerido"*, sequência numerada com reordenação acessível (`↑`/`↓`), sugestão por proximidade, mapa opcional, resumo da atribuição e justificativa manual sem sinal. Atribuir rota continua **não** alterando o pedido para despachado.

### 2.6 P1 — CEP e endereço da loja em `StoreSettings`
- Adicionado `formatCep()` (`00000-000`) em `settings-logic.ts`.
- `apps/merchant-mobile/src/settings/StoreSettings.tsx` reutiliza o endpoint existente `GET /onboarding/cep/:cep` (ViaCEP + BrasilAPI) com busca automática após 8 dígitos, `AbortController` + contador de sequência contra respostas obsoletas, estados de carregamento/erro, fallback manual e link direto *"Confirmar localização no mapa"* (`/settings/delivery-areas`), preservando modos `LEGACY`/`SHADOW`, faixas de distância e valores comerciais.

### 2.7 P1 — Revisão de arquivos de ambiente
- Atualizado `apps/merchant-mobile/.env.example` incluindo `VITE_DELIVERY_MAP_PROVIDER_APPROVED`, `VITE_DELIVERY_MAP_STYLE_URL` e exemplos DEV/PROD de `VITE_STOREFRONT_URL` / `VITE_MERCHANT_WEB_URL`.
- Atualizado `docs/AMBIENTE_E_VARIAVEIS.md` com matriz de referência rápida DEV vs PROD (API, Supabase, Firebase, Push Nativo, Worker, CEP/Geoapify, MapLibre, Toolchain Android e infraestrutura dependente). Nenhum segredo inserido e nenhuma variável inventada.
- `node scripts/check-env-docs.cjs`: `ENV_DOCS_CHECK_PASS files=6 dynamic_accesses=0`.

### 2.8 P1 — Splash screen nativa
- Criado `apps/merchant-mobile/android/app/src/main/res/drawable/ic_pedehub_splash.xml` com a marca oficial (badge esmeralda arredondado + P branco dentro da zona segura circular de `160dp` da SplashScreen API do Android 12+).
- `styles.xml`: fundo `#0F1722` alinhado à `AnimatedSplash` e `@drawable/ic_pedehub_splash` (removida referência a `ic_pedehub_launcher`).
- `capacitor.config.ts`: `launchAutoHide: true`, `launchShowDuration: 0`, `backgroundColor: "#0F1722"`.
- `screens.tsx`: **removido o atraso artificial de `1200 ms`** (`bootSplash`). A `AnimatedSplash` agora aparece exclusivamente enquanto o bootstrap real da sessão (`loading`) executa.

### 2.9 P0 — Persistência de autenticação
- **Causas confirmadas:**
  1. Com `autoRefreshToken: false`, o cold boot em `session.tsx` chamava `getUser()` diretamente com `access_token` expirado (após >1 h), sem renovar antes via `refresh_token`.
  2. `appStateChange(isActive=true)` também chamava `getUser()` sem refresh prévio, e `isInvalidSessionError()` tratava `400/401/403` indistintamente como logout fatal.
  3. `accessToken(true)` convertia qualquer falha transitória de rede/5xx em `ApiError(401)`, disparando `session-invalid` → logout destrutivo.
- **Correção aplicada:**
  - `classifyAuthError()` e `isSessionExpiringSoon()` (janela de 90 s) em `apps/merchant-mobile/src/runtime.ts`.
  - `ensureFreshSession()` com mutex `authActions` + `refresh` SingleFlight em `client.ts`: renova proativamente antes de expirar; falhas transitórias mantêm a sessão no `SecureVault`; apenas revogação/invalidação real dispara logout.
  - Em `api()`: `401` em `GET` renova e tenta uma vez; `401` em mutações valida refresh sem reenviar a mutação; logout destrutivo ocorre apenas se o servidor confirmar sessão inválida.
  - `session.tsx`: reconexão automática no evento `online` e `appStateChange(isActive=true)` sem logout em quedas de rede; compatível com desligamento/revogação do MVP-27A.1.

### 2.10 P1 — Confirmação do cardápio digital e WhatsApp (PR #125)
- Recuperados de `eac8c2d`: `checkout-panel.tsx`, `tracking-model.ts`, `tracking.tsx`, `style.css`, `confirmed-order-whatsapp.tsx`, `order-whatsapp.ts`, `order-whatsapp.test.ts`, `storefront.spec.cjs` e `scripts/mvp16d-storefront-e2e.cjs`.
- Ações *"Acompanhar pedido"*, *"Enviar pedido pelo WhatsApp"* (quando disponível) e *"Voltar ao cardápio"* empilhadas em full-width com alvos `>= 44 px` sem sobreposição ou overflow. Resumo WhatsApp inclui itens, complementos, combo, frete, descontos e pagamento — **sem** tracking token ou dados pessoais do consumidor.

---

## 3. Evidências de Testes e Builds Executados

| Suite / Gate | Comando / Escopo | Resultado |
| --- | --- | --- |
| Pacotes compartilhados | `pnpm --filter @saas/{contracts,permissions,utils,ui} run build` | **PASS** |
| Contratos | `pnpm --filter @saas/contracts run test` (incl. `notifications-modes.test.ts`) | **PASS** |
| Gestor Mobile unitários | `pnpm --filter @saas/merchant-mobile run test` (incl. `order-address`, `hotfix-stability`) | **85/85 PASS** |
| Storefront WhatsApp | `apps/storefront/src/lib/order-whatsapp.test.ts` | **3/3 PASS** |
| Merchant Web alertas | `apps/merchant-web/src/app/orders/order-alerts.test.ts` | **9/9 PASS** |
| API build + logística/99Food/rotas | `nest build` + `nine9food-delivery-precedence`, `integrations.service`, `deliveries.service`, `driver-app.service`, `mvp16a-route-authorization` | **47/47 PASS** |
| API notificações + push | `notifications.service`, `mvp16b-web-push`, `mvp21a-native-push` (após ajuste das novas chaves PII-free) | **28/28 PASS** (`9/9` native push após atualização da asserção) |
| Migration `#96` (PG 17.11 descartável) | Ensaio isolado da constraint antes/depois, idempotência, 16/18 eventos, rejeição de inválidos/vazios | **PASS (6/6 checks)** |
| Nota sobre PG integral | `scripts/mvp21a-native-push-pg-test.cjs` completo | Falhou em checagem pré-existente da migration `20261227120000` (`mvp27a_dre_patch_failed`); fora do escopo do hotfix |
| Storefront build | `pnpm --filter @saas/storefront run build` | **PASS** |
| Merchant Web build | `pnpm --filter @saas/merchant-web run build` (`75/75` rotas) | **PASS** |
| Gestor Mobile Web build | `tsc --noEmit && vite build` | **PASS** |
| Android DEV | `cap sync android` + `gradlew testDevDebugUnitTest assembleDevDebug lintDevDebug` | **BUILD SUCCESSFUL · Lint 0 erros, 28 avisos** |
| Docs de ambiente | `node scripts/check-env-docs.cjs` | **PASS (`files=6, dynamic_accesses=0`)** |

> **Não executados localmente neste ciclo (pendentes de CI / ambiente físico):**
> - Testes E2E Playwright (`storefront.spec.cjs`, `mvp16d-storefront-e2e.cjs`, capturas 320/360/390/430/768 px) — serão acompanhados na CI e na etapa de homologação visual.
> - Testes físicos em aparelho Android real (matriz abaixo).

---

## 4. Matriz de Homologação Física (Pendente — Proprietário)

| Cenário | Critério de aceite | Resultado físico |
| --- | --- | --- |
| App aberto (foreground) | Novo pedido toca som + voz conforme modo configurado, sem duplicidade | Pendente |
| App minimizado | Notificação chega e reproduz alerta configurado | Pendente |
| Tela bloqueada | Notificação privada (`VISIBILITY_PRIVATE`, sem PII) chega e desperta conforme política Android | Pendente |
| Internet interrompida | Sem logout destrutivo; recupera sessão e reconcilia push ao reconectar | Pendente |
| Retorno após várias horas | App abre autenticado via refresh token sem pedir login diário | Pendente |
| Modos independentes | Novo pedido (`Som + voz`), entregador chegou / pronto / cancelamento (`Somente voz`) | Pendente |
| Silenciar / Retomar | *"Silenciar 15 min"* suprime alertas e exibe *"Retomar alertas"* apenas enquanto silenciado | Pendente |
| 99Food entrega própria | Entregador retirou (`delivery_status=400`) → move para *"Em entrega"*; `130` permanece em *"Em andamento"* | Pendente |
| Entrega própria / Montar rota | Modal legível em claro/escuro sem cortes; atribuir rota não despacha antes da saída | Pendente |
| Splash screen | Transição limpa com badge oficial PedeHub sem ícone antigo e sem pausa artificial | Pendente |
| Storefront *"Pedido enviado"* | 3 botões empilhados sem sobreposição; link WhatsApp abre resumo completo sem token | Pendente |
| CEP em `StoreSettings` | Digitar 8 dígitos preenche rua/bairro/cidade/UF; permite ajuste manual e link ao mapa | Pendente |

---

## 5. Riscos Residuais, Publicação e Rollback

### Riscos residuais
1. **Bancos remotos ainda sem migration `#96`:** o fallback compatível em `native-push.service.ts` garante que o registro das 6 categorias core (`order.created`, `order.canceled`, `order.ready`, `courier.arrived_at_store`, `integration.degraded`, `integration.recovered`) funcione imediatamente mesmo antes da promoção da migration `#96`. As 10 categorias adicionais passam a ser persistidas assim que `#96` for aplicada após o MVP-27A.1 (`#95`).
2. **Ordem de migrations com PR #131:** como a migration deste hotfix está numerada em `20270102120000` (após `20261231120000`), se este hotfix for promovido antes do MVP-27A.1, validar `migration-gate.cjs` e não assumir `20261231120000` aplicada.
3. **Falha pré-existente `mvp27a_dre_patch_failed` no PG descartável Windows:** investigar separadamente na PR #131 / CI Linux.
4. **App Links PROD:** `AndroidManifest.xml` mantém `pedehub.vercel.app` (host DEV); configuração de host PROD e `assetlinks.json` segue sob o gate `INFRA-PROD.2`.

### Plano de publicação DEV
1. Aguardar CI verde da Draft PR e revisão independente do ChatGPT.
2. Após autorização humana: merge na `main`.
3. Backup lógico + restore testado → aplicar `20270102120000_native_push_all_operational_categories.sql` no Supabase Self-Hosted DEV.
4. Publicar API (Dokploy), Merchant Web e Storefront (Vercel) e conferir `NATIVE_PUSH_ENABLED`/`NATIVE_PUSH_WORKER_ENABLED` e `CORS_ORIGINS` (`https://localhost`).
5. Instalar `pedehub-gestor-dev-hotfix-20261228.apk` e executar a matriz física da seção 4.

### Plano de promoção PROD
1. Aprovação explícita da homologação física DEV.
2. Backup lógico + validação de restauração + `migration-gate.cjs` → aplicar `#96` no banco PROD.
3. Publicar API, Merchant Web e Storefront.
4. Gerar APK/AAB PROD assinado com certificado oficial de produção, `google-services.json` PROD e `.env` PROD, testando smoke de push, sessão, 99Food e Storefront.

### Estratégia de rollback
- **Frontend / API / APK:** reverter deployment na Vercel/Dokploy para o release anterior e redistribuir o APK anterior (`C:\Projetos\PedeHub-Artefatos\Android\Builds\...`).
- **Migration `#96`:** é estritamente expansiva (`CHECK 1..18` em vez de `1..8`); é retrocompatível com código antigo da API e não exige rollback destrutivo imediato. Caso necessário, remover apenas dispositivos com categorias fora da lista antiga antes de restaurar a constraint `1..8`.

---

## 6. Rodada 2 — Correções da Revisão Independente (PR #132)

Após revisão independente sobre o SHA `82c714824f3417906893acc0ced7761d9f4c811c`, todos os apontamentos P0 e P1 foram corrigidos na mesma branch (`fix/merchant-mobile-storefront-stability`), mantendo a PR #132 em draft:

1. **P0 — Autenticação (`client.ts` e `session.tsx`):**
   - Mutação `401`: após `accessToken(true)` bem-sucedido, **não** dispara mais `session-invalid` nem reenvia a mutação; lança `ApiError(409, ..., "session_refreshed")` preservando a sessão renovada.
   - `ensureFreshSession()` e `accessToken()` agora compartilham o mesmo `refreshFlight = new SingleFlight<SessionRefreshResult>()` dentro de `authActions.run(...)` com fencing por `epoch`, preservando classificação `ok` / `transient` / `invalid_session` sem reler sessão fora da fila.
   - Callbacks `onOnline` e `appStateChange` em `session.tsx` agora possuem `.catch(() => undefined)`.
2. **P0 — Diagnóstico real de push (`push-diagnostic.ts`, `push.ts`, `native.ts`, `PedeHubSecurePlugin.java`):**
   - `evaluatePushDiagnostic()` exige **simultaneamente**: `configEnabled && workerEnabled`, permissão Android concedida + `osEnabled`, consentimento local, registro ativo no servidor na mesma geração **e** vínculo nativo local (`native_binding` + `alert_binding` com `contextKey` da unidade ativa).
   - `enablePush()` persiste `consent: false` junto a `expectedGeneration` antes de `Native.bind()` e somente confirma `consent: true` após o vínculo nativo concluir com sucesso.
   - Extraído `evaluatePushDiagnostic()` para módulo puro com **14 asserções comportamentais reais** (`push-diagnostic.test.ts`).
3. **P0 — Status logístico 99Food (`nine9food.adapter.ts`):**
   - `delivery_status=500` / `ARRIVED_AT_CUSTOMER` agora avança `order_status` obsoleto (`130`/`140`) para `ORDER_DISPATCHED` (sem marcar `delivered` e sem disparar `courierArrivedAtStore`), cobrindo perda ou atraso do evento `400`.
   - Cancelamento oficial do **pedido** (`order_status` `170`/`180`) continua vencendo qualquer status logístico; cancelamento apenas da perna logística (`delivery_status=CANCELED`) não cancela automaticamente pedido ativo.
   - Coberto também `delivery_type=2` (entrega própria) sem falso alerta de chegada de entregador parceiro.
4. **P1 — Modos independentes sem efeitos colaterais (`AlertsSettingsCard.tsx`, `notifications.service.ts`, `web-push.service.ts`):**
   - `AlertsSettingsCard.tsx` salva **apenas** `{ eventModes: patchModes }` do grupo alterado — nunca liga `soundEnabled`, `voiceEnabled` ou `devicePreferences.sound` globalmente.
   - `NotificationsService.updatePreferences()` faz **deep-merge** de `eventModes` preservando preferências de outros eventos e atualizações concorrentes.
   - `WebPushService.checkRecipientAuthorization()` agora respeita `snoozedUntil` e `eventModes[eventType] === 'off'`.
5. **P1 — Voz em segundo plano com fencing (`PedeHubMessagingService.java`, `PedeHubSecurePlugin.java`, `native-push.service.ts`, `native-fcm.transport.ts`):**
   - Reprodução agendada (600 ms / callback TTS) é cercada por `VOICE_EPOCH` e revalida `DISPLAY_LOCK`, `native_binding`, `alert_binding`, `areNotificationsEnabled()` e importância do canal imediatamente antes de `start()`/`speak()`.
   - `cancelPendingVoice()` é chamado em `configureAlerts(disabled/troca de contexto)`, `bind(disabled/troca de geração)` e `onNewToken`.
   - `voiceVolume` (`0..1`) propagado do backend e aplicado tanto ao `MediaPlayer` quanto ao `TextToSpeech`.
   - `courier.arrived_at_store` passou a usar TTS pt-BR fiel à origem (removendo o uso genérico do MP3 estático que assume pagamento online).
6. **P1 — CEP em `StoreSettings.tsx`:**
   - Adicionado `manuallyEditedDuringLookupRef` para impedir que respostas atrasadas sobrescrevam campos editados manualmente após o início da consulta, com abort/reset completo ao trocar de unidade (`storeId`).
7. **Migration `#96` e diagnóstico de `mvp27a_dre_patch_failed`:**
   - [20270102120000_native_push_all_operational_categories.sql](file:///C:/Projetos/Sistema-SaaS-Hotfix/supabase/migrations/20270102120000_native_push_all_operational_categories.sql) restrita a `DROP CONSTRAINT IF EXISTS native_push_devices_categories_check` (sem loop curinga).
   - **Causa confirmada de `mvp27a_dre_patch_failed`:** no checkout Windows (CRLF `\r\n`), o literal `old_block` em `20261227120000_mvp27a_employee_management.sql` não casava com `pg_get_functiondef()` (LF `\n`). Corrigido em `scripts/lib/disposable-db.cjs` normalizando `\r\n` → `\n` ao aplicar migrations em contêiner descartável.

### Evidências da Rodada 2
- **PostgreSQL 17.11 descartável integral (`scripts/mvp21a-native-push-pg-test.cjs`):** `{"result":"PASS","postgres":"17.11","migrations":95,"checks":81}`
- **`@saas/api`:** `nest build` + **66/66 PASS** (`hotfix-review-regressions`, `nine9food-delivery-precedence`, `mvp21a-native-push`, `mvp16b-web-push`, `notifications.service`, `integrations.service`)
- **`@saas/merchant-mobile`:** **87/87 PASS** (incluindo `push-diagnostic.test.ts` com 14 casos comportamentais) + `tsc --noEmit && vite build` PASS
- **Android DEV:** `cap sync android` + `testDevDebugUnitTest assembleDevDebug lintDevDebug` **BUILD SUCCESSFUL (0 erros, 28 avisos)**
- **Novo APK DEV (Rodada 2):** `C:\Projetos\PedeHub-Artefatos\Android\Hotfix-20261228\pedehub-gestor-dev-hotfix-r2-20261228.apk` · `8.790.639` bytes · SHA-256 `7E862175B3AC3152FBB57CD719AA989910E99B20BECD3338A78273E2AF31953E` (`com.pedehub.gestor.dev` · `devDebug` · `versionCode=1` · `0.1.0-dev` · FCM compilado)

---

## 7. Rodada 3 — Correções da Segunda Revisão Independente e E2E da CI (PR #132)

Após a segunda revisão independente sobre `b36fa53b5d095664ba0143d8f95ca775301fa9ed`:

1. **P0 — Recuperação automática de push após falha de vínculo (`push.ts`, `push-diagnostic.ts`):**
   - Separado `consent` autorizado de `bindState: "pending" | "bound"` via helper puro `executeBindingWithConsentPreserved()` e `shouldReconcileRegistration()`.
   - `enablePush()` preserva `consent: true` com `bindState: "pending"` antes de `Native.bind()`. Se o vínculo falhar, `reconcilePush()` retenta automaticamente em resume/reconexão/rotação sem clique manual; opt-out explícito (`clearConsent: true`) grava `consent: false` e impede re-registro.
   - Se `epoch` rotacionar durante `Native.bind()`, **não** marca `bindState: "bound"` e executa revogação do registro obsoleto.
   - Testado em execução real em `push-diagnostic.test.ts` (falha de bind, recuperação automática, opt-out e corrida de logout/troca durante bind).
2. **P1 — Voz em rajadas de eventos (`BackgroundVoiceQueue.java`, `PedeHubMessagingService.java`, `BackgroundVoiceQueueTest.java`):**
   - Criada `BackgroundVoiceQueue` (fila FIFO limitada a `8` itens, deduplicada por `eventId`) separando cancelamento de contexto/segurança (`contextEpoch`) da serialização de rajadas.
   - Dois eventos consecutivos em `voice_only`/`sound_and_voice` agora tocam **sequencialmente** sem que o segundo invalide o primeiro.
   - `cancelPendingVoice()` (`VOICE_QUEUE.cancelAll()`) limpa toda a fila e libera áudio ativo imediatamente em logout, troca de loja, revogação de binding ou `onNewToken`.
   - Validado via JUnit em `BackgroundVoiceQueueTest.java`.
3. **Ajuste de E2E e estado inicial (`scripts/mvp21a-mobile-e2e.cjs`, `AlertsSettingsCard.tsx`):**
   - Corrigida falha da CI (`build-and-test` step 32): seletores atualizados do layout antigo (`"Som de novos pedidos"`, `"Salvar alertas"`, `"Testar som"`) para o novo fluxo auto-save (`"Modo de alerta para Novos pedidos"`, `"Testar alerta"`).
   - `alertsEnabled` em `AlertsSettingsCard.tsx` inicializado como `false` (sem flash indevido para novas contas).

### Evidências da Rodada 3
- **`@saas/merchant-mobile`:** **88/88 PASS** (incl. `executeBindingWithConsentPreserved` e `evaluatePushDiagnostic`) + `tsc --noEmit && vite build` PASS
- **`scripts/mvp21a-mobile-e2e.cjs`:** **PASS** (`110` requests, `5` viewports, `roles: ["owner","kitchen"]`, `14` cenários de recovery incluindo `401-read-refresh`, `same-context-preferences`, `account-consent-isolation`, `session-invalid-after-new-login`, `offline-logout`)
- **Android DEV:** `cap sync android` + `testDevDebugUnitTest` (incl. `BackgroundVoiceQueueTest`) + `assembleDevDebug` + `lintDevDebug` (**0 erros, 28 avisos**)
- **APK DEV (Rodada 3):** `C:\Projetos\PedeHub-Artefatos\Android\Hotfix-20261228\pedehub-gestor-dev-hotfix-r3-20261228.apk` · `8.790.819` bytes · SHA-256 `A2F36C8CC9098C03DBA972476BCFA58E304E792EEE46E4EADF2D0E0AD559101C` (`com.pedehub.gestor.dev` · `devDebug` · `versionCode=1` · `0.1.0-dev` · FCM compilado)
- **Nota de integração:** PR #131 (`MVP-27A.1`, migration `#95`) segue aberta/draft e preservada; após sua integração autorizada à `main`, sincronizar a #132 e validar a cadeia completa de `96` migrations (`#95` antes de `#96`).

---

## 8. Rodada 4 — Sincronização com `main@7fa9658` (MVP-27A.1) e Fechamento da Terceira Revisão (PR #132)

Após o merge da PR #131 (`MVP-27A.1`, migration `#95`) na `main` (`8fc067c55e806fdd33e0ad31c67e7c509c9b9924` / status `7fa9658ea8031b78e1ca2033043015c9d6be7647`) e a terceira revisão independente sobre `1d172e1903d4c4b603ec743af9575c390dee7fc7`:

1. **Sincronização com `origin/main@7fa9658`:**
   - Merge `--no-ff` sem nenhum conflito de código; apenas 3 conflitos documentais (`STATUS_DO_PROJETO.md`, `docs/ROADMAP.md`, `docs/MATRIZ_FUNCIONALIDADES.md`) resolvidos preservando integralmente o histórico do MVP-27A.1 e do hotfix.
   - Workspace principal (`C:\Projetos\Sistema-SaaS`) e PR #125 preservados intactos.
2. **P0 — Confirmação real de `Native.bind()` (`PedeHubSecurePlugin.java`, `native.ts`, `push-diagnostic.ts`, `push.ts`, `push-diagnostic.test.ts`):**
   - `PedeHubSecurePlugin.bind()` deixou de resolver silenciosamente quando a revisão é obsoleta e passou a retornar `{ bound: false, reason: "stale_revision" }` (ou `{ bound: enabled, installationId, generation }` quando gravado).
   - `executeBindingWithConsentPreserved()` valida `bindResult.bound === true` e, via `verifyNativeBound: () => Native.getNotificationStatus()`, confirma `bound`, `boundInstallationId` e `boundGeneration` no armazenamento nativo antes de gravar `bindState: "bound"`; caso contrário mantém `consent: true` + `bindState: "pending"` para reconciliação automática e lança mensagem amigável de pendência em `enablePush()`.
   - Cobertura comportamental ampliada em `push-diagnostic.test.ts` (`stale_revision`, divergência em `getNotificationStatus()` e confirmação completa).
3. **P1 — Tratamento de erro em `TextToSpeech.speak()` e watchdog (`PedeHubMessagingService.java`, `BackgroundVoiceQueueTest.java`):**
   - Adicionado `VOICE_WATCHDOG_MS = 12_000L` com conclusão idempotente (`AtomicBoolean settled` + `completeOnce`) cercada por `VOICE_QUEUE.isEpochValid(capturedEpoch)`.
   - Retorno `!= TextToSpeech.SUCCESS` em `engine.speak(...)` encerra imediatamente o slot atual e avança a fila FIFO sem travar nem pular o próximo alerta.
   - Cancelamento por logout/troca de contexto/revogação continua encerrando imediatamente TTS e `MediaPlayer`.
   - Novo teste JUnit `duplicateCompletionAfterSpeakFailureDoesNotSkipNextAlert`.

### Evidências da Rodada 4
- **PostgreSQL 17.11 descartável (`scripts/mvp21a-native-push-pg-test.cjs`):** `{"result":"PASS","postgres":"17.11","migrations":96,"checks":81}` (cadeia completa com `#95` MVP-27A.1 antes de `#96` categorias de push nativo)
- **`@saas/contracts`:** build + **161/161 PASS** (inclui schemas MVP-27A.1 e modos de alerta)
- **`@saas/api`:** build + **29/29 PASS** nas suítes direcionadas (`mvp27a1-employee-team`, `hotfix-review-regressions`, `nine9food-delivery-precedence`, `mvp21a-native-push`)
- **`@saas/merchant-mobile`:** **88/88 PASS** + `tsc --noEmit && vite build` PASS
- **`scripts/mvp21a-mobile-e2e.cjs`:** **PASS** (`110` requests, `5` viewports, `roles: ["owner","kitchen"]`, `14` cenários de recovery)
- **Android DEV:** `cap sync android` + `testDevDebugUnitTest` (**25/25 PASS**: `BackgroundVoiceQueueTest` 4/4, `NotificationDisplayTest` 4/4, `PrintServiceCoordinatorTest` 6/6, `PrintWorkerCoreTest` 11/11) + `assembleDevDebug` + `lintDevDebug` (**0 erros, 28 avisos**)
- **Docs de ambiente:** `node scripts/check-env-docs.cjs` → `ENV_DOCS_CHECK_PASS files=6 dynamic_accesses=0`
- **APK DEV (Rodada 4):** `C:\Projetos\PedeHub-Artefatos\Android\Hotfix-20261228\pedehub-gestor-dev-hotfix-r4-20261228.apk` · `8.794.394` bytes · SHA-256 `AECA84F2FDC0228845EBB2433194AC004EE751353B2484585E970961A2ECB1D8` (`com.pedehub.gestor.dev` · `devDebug` · `versionCode=1` · `0.1.0-dev` · FCM compilado)
- **APK DEV atualizado (`api2.pedehub.com` + `supabase-dev.pedehub.com`):** `C:\Projetos\PedeHub-Artefatos\Android\Hotfix-20261228\pedehub-gestor-dev-hotfix-r4-pedehub-20261228.apk` · `8.794.358` bytes · SHA-256 `EE098CE562A7C105B39B6337BD7EB2E959818EED4682AA2E68733CA242726FCC` (`com.pedehub.gestor.dev` · `devDebug` · `versionCode=1` · `0.1.0-dev` · FCM compilado; `PedeHubBluetoothPrintPlugin` e `capacitor.config.ts` atualizados para aceitar `api2.pedehub.com` e `supabase-dev.pedehub.com`)


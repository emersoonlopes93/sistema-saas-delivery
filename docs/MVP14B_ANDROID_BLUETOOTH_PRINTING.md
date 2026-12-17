# MVP-14B — Impressão Bluetooth ESC/POS diretamente pelo Gestor Android

**Estado atual:** **ENCERRADO E HOMOLOGADO NO AMBIENTE DEV (29/29 itens aprovados).** PR #89 e PR #90 integradas na `main` (`15565f81ae47f3087c9f3333df3f40d25c161eba`, árvore `0bb4c7dbc3cc39f491d559800d0604cdfee614bb`, CI pós-merge `SUCCESS`), migration `#71` aplicada e validada no Supabase Self-Hosted DEV (`71/71` migrations), API DEV (Dokploy) e Merchant Web publicados, e homologação física e visual aprovada pelo proprietário (**MVP-14B: 21/21** + **Redesign Android: 8/8**). Pendência de infraestrutura registrada separadamente: divergência identificada no domínio `pedehub.vercel.app`. **Próximo incremento planejado:** `MVP-21C — Autonomia mobile`.

---

## 1. Arquitetura Geral

Reutiliza integralmente a fila central existente (`store_printers`, `print_agents`, `print_jobs`, `print_job_events`, `/api/printing/*` e `/api/print-agent/*`):

`Origem do pedido (Cardápio / PDV / Marketplaces / Caixa / Manual) → API NestJS → renderização ESC/POS (58mm/80mm) → print_jobs → claim autorizado → authorize-dispatch → transporte Bluetooth SPP/RFCOMM → complete / reconcile → auditoria`

- Não cria fila paralela Android nem aplicativo separado.
- Preserva integralmente o agente Windows existente (`apps/print-agent`).
- Todos os comprovantes mantêm `DOCUMENTO NAO FISCAL - SEM VALOR FISCAL` e 2ª via identificada.

---

## 2. Contratos, Migration e Roteamento Autoritativo

- **Contratos (`packages/contracts/src/printing.ts`):**
  - Transporte `bluetooth_classic` com validação e normalização de MAC (`AA:BB:CC:DD:EE:FF`), rejeitando `00:00:00:00:00:00` e `FF:FF:FF:FF:FF:FF`.
  - `PRINT_AGENT_TYPES` (`windows_desktop`, `android_mobile`).
  - Schemas de pareamento único (`createAndroidAgentBootstrapSchema`, `exchangeAndroidAgentPairingSchema`), associação de impressoras (`setAgentPrintersSchema`), autorização pré-envio (`agentAuthorizeDispatchSchema`), reconciliação (`agentReconcileCompletionSchema`) e resolução operacional (`resolveIndeterminateJobSchema`).
- **Migration (`supabase/migrations/20261216120000_mvp14b_android_bluetooth_printing.sql`, SHA-256 `45FCA0C2EF53FFF6B92FE9F5760BCED48BD46B8BA0D18065641B8A21C66E3A68`):**
  - `print_agents`: colunas autoritativas `agent_type`, `allowed_transports`, `owner_user_id`, `device_installation_id`. Constraint impede que `windows_desktop` receba `bluetooth_classic` e restringe `android_mobile` a `bluetooth_classic`. Heartbeat/claim nunca elevam capacidades.
  - `print_agent_printers`: tabela associativa com FKs compostas `(tenant_id, store_id, agent_id)` e `(tenant_id, store_id, printer_id)` + `UNIQUE (printer_id)` garantindo isolamento multi-loja, integridade referencial e exclusividade física por impressora Bluetooth.
  - `print_agent_pairing_tokens`: códigos curtos de uso único (TTL 5 min) trocados diretamente pela camada nativa Android pelo token `phpa_`.
  - `print_jobs` e `print_job_attempts`: rastreamento de `attempt_phase` (`none`, `claimed`, `dispatch_authorized`, `completed`, `failed_before_dispatch`, `indeterminate`), snapshot de conexão no claim (`claimed_connection_type`, `claimed_connection_target`) e flags de resultado indeterminado.
  - Preserva assinatura exata das 6 RPCs auditadas por `20261208213223_mvp21a_printing_rpc_acl.sql`.

---

## 3. Máquina de Tentativa, Resultado Indeterminado e Reconciliação

1. **Claim unitário (`limit = 1`)** para agentes Android, com `FOR UPDATE SKIP LOCKED`.
2. **Antes do primeiro byte:** valida Base64 e SHA-256 do payload, conecta via RFCOMM/SPP e solicita `POST /api/print-agent/jobs/:jobId/authorize-dispatch` (idempotente por tentativa/fencing).
3. **Falha antes de `authorize-dispatch`:** política de retry segura (`failed_before_dispatch`).
4. **Falha ou expiração de lease após `authorize-dispatch`:** transiciona para `status = 'failed'`, `attempt_phase = 'indeterminate'`, `is_indeterminate = true`.
   - Bloqueado para novo `claim_print_jobs`, bloqueado para `retry_print_job` e bloqueado para `cancel_print_job`.
   - Permite reconciliação via `POST /api/print-agent/jobs/:jobId/reconcile` (limitada à tentativa original, sem reenvio), resolução explícita (`POST /api/printing/jobs/:jobId/resolve-indeterminate`) ou emissão de 2ª via auditada (`POST /api/printing/jobs/:jobId/reprint`).
5. **Confirmação honesta:** sucesso de escrita no socket Bluetooth registra exclusivamente `device_handoff` (não inventa `hardware_confirmed`).

---

## 4. Segurança, Permissões Android e Foreground Service

- **Credenciais (`PrintAgentVault.java`):** cofre AES-GCM isolado (`pedehub.gestor.printagent.v1`, `pedehub_print_agent_secure_v1`), inacessível ao JavaScript/WebView. O token `phpa_` nunca é exposto à WebView.
- **Permissões (`AndroidManifest.xml`):** `BLUETOOTH`/`BLUETOOTH_ADMIN`/`ACCESS_FINE_LOCATION` (`maxSdkVersion="30"`), `BLUETOOTH_CONNECT`, `BLUETOOTH_SCAN` (`neverForLocation`), `FOREGROUND_SERVICE` e `FOREGROUND_SERVICE_CONNECTED_DEVICE`.
- **Foreground Service (`PrintForegroundService.java`):** `connectedDevice`, `exported="false"`, canal isolado `pedehub_print_service` (`NOTIFICATION_ID = 41001`) com ação explícita `Parar`. `PedeHubSecurePlugin` preserva essa notificação ao limpar alertas de pedidos.
- **Troca de contexto e logout:** `invalidateContext()` incrementa a geração sincronamente, encerra o serviço e apaga credenciais locais mesmo offline. `PrintAgentGuard` valida no backend membership ativo, permissão `PRINTING_PRINT` e entitlement `orders`.
- **Limitações físicas e de SO:** não promete funcionamento após *force-stop*, sujeito a restrições de economia de bateria/Doze de fabricantes (Xiaomi, Samsung, etc.), e não garante *exactly-once* físico sem confirmação bidirecional de papel.

---

## 5. Evidências de Testes, Builds e APK Candidato

- **PostgreSQL 17.11 descartável (`node scripts/mvp14b-bluetooth-printing-pg-test.cjs`):** 71 migrations + revalidação integral de `20261208213223_mvp21a_printing_rpc_acl.sql` — **APROVADO**.
- **Monorepo (`pnpm.cmd -r run build` + `pnpm.cmd test` + `node scripts/check-env-docs.cjs` + `git diff --check`):** 15/15 builds, 516/516 testes da API + suítes de contratos, print-agent, merchant-mobile e scripts — **APROVADO**.
- **Android (`assembleDevDebug`, `lintDevDebug`, `testDevDebugUnitTest`):** 0 erros de lint, testes JUnit (`PrintWorkerCoreTest`) aprovados.
- **APK DEV Definitivo Homologado (MVP-14B + Redesign Android, 29/29 itens aprovados):**
  - Caminho: `C:\Projetos\Sistema-SaaS-UI-Refinement\apps\merchant-mobile\android\app\build\outputs\apk\dev\debug\app-dev-debug.apk`
  - Package: `com.pedehub.gestor.dev` (`versionCode 1`, `versionName 0.1.0-dev`)
  - Tamanho: `6.585.592` bytes
  - SHA-256: `FD22CEEC0911373AB4E7D96C3D2766CCD0C74DCAC55DFDA78033ADFDC90DEAAF`
  - Assinatura: `CN=Android Debug` (SHA-256 `d2a8729c9c55b7c004f3912e2b3230b1744d3deb33a9cd48022b27e4ecc6fd8f`, compatível com atualização sem desinstalar).
- **APK Intermediário MVP-14B (21/21 físico preservado):** `C:\Projetos\Sistema-SaaS-MVP14B\apps\merchant-mobile\android\app\build\outputs\apk\dev\debug\app-dev-debug.apk` (`6.899.467` bytes, SHA-256 `A2D4408D4193E2E088B5FF18BE6722C70421AD557CEFE1FC8E6A2D50F5929505`).
- **APK Baseline Anterior (MVP-21B.1):** `C:\Projetos\Sistema-SaaS-MVP21B1\apps\merchant-mobile\android\app\build\outputs\apk\dev\debug\app-dev-debug.apk` (SHA-256 `406B47056A0C96831F32518C9DBF0CF0112AD4D16D6D7847A626C1F71BC39367`).

---

## 6. Gates Concluídos, Plano de Rollback e Próximo Incremento

- **Gates concluídos no DEV:**
  1. PR #89 (MVP-14B) e PR #90 (Redesign Android) integradas na `main` (`15565f81ae47f3087c9f3333df3f40d25c161eba`, CI pós-merge `SUCCESS`).
  2. Backup lógico testado + `scripts/migration-gate.cjs` + aplicação da migration `20261216120000_mvp14b_android_bluetooth_printing.sql` no Self-Hosted DEV (`71/71`).
  3. Deploy DEV da API (Dokploy) e Merchant Web.
  4. Homologação física e visual aprovada pelo proprietário: **29/29 itens** (**MVP-14B: 21/21** + **Redesign Android: 8/8** — atualização sem desinstalar e sessão preservada, nova Home e organização visual, modal de estado da loja, alternância Light/Dark, Central de impressão e separação Android/Windows, modal de adicionar/editar impressora, impressão Bluetooth real e Menu Mais/Configurações sem duplicidades).
- **Pendências fora deste escopo:**
  - **Infraestrutura:** divergência identificada no domínio `pedehub.vercel.app` (registrada para tratamento em etapa dedicada de infraestrutura, sem alteração de domínios neste encerramento).
  - **Próximo incremento do roadmap:** `MVP-21C — Autonomia mobile`.
- **Rollback seguro e plano de contingência:**
  1. **Desativação operacional do Bluetooth (sem deploy nem alteração de banco):** parar o `PrintForegroundService` no Gestor Android, revogar o agente Android (`POST /api/printing/agents/:agentId/revoke`), desvincular a impressora em `print_agent_printers` ou desativar a impressora `bluetooth_classic` (`is_active = false`). Trabalhos `indeterminate` permanecem bloqueados contra reenvio automático, e a operação Windows (`tcp_raw`, `windows_spooler`, `simulator`) segue intacta.
  2. **Política de rollback de serviços (API / Merchant Web / APK):** após a aplicação futura da migration `#71`, **não realizar downgrade da API** para uma revisão anterior incompatível com a semântica de proteção de trabalhos Bluetooth `indeterminate` (que poderia reintroduzir caminhos antigos de retry/reenfileiramento). Em caso de incidente operacional com Bluetooth, aplicar primeiro a desativação operacional (passo 1) e, se necessário, correção forward-only mantendo as travas de `indeterminate`. Antes de existir qualquer uso Bluetooth (zero registros `bluetooth_classic` ou `is_indeterminate = true`), o rollback convencional da aplicação continua compatível com o agente Windows.
  3. **Contingência de banco de dados:** a aplicação remota exige backup lógico prévio verificado por restauração e pré-check `scripts/migration-gate.cjs`. Falhas dentro da transação única (`BEGIN ... COMMIT`) sofrem rollback automático pelo PostgreSQL; reversão pós-aplicação deve ocorrer exclusivamente via restauração controlada do snapshot lógico pré-migration `#71`.
  4. **Isolamento lógico vs. hardware compartilhado (piloto DEV):** o isolamento por `tenant_id` e `store_id` garante ausência de vazamento entre empresas e unidades, mas não equivale à exclusividade de hardware de uma impressora física compartilhada. Para o piloto DEV, não é permitido operacionalmente compartilhar simultaneamente a mesma impressora Bluetooth física entre unidades distintas.

---

## 7. Fechamento da Revisão Incremental (R01–R06 — PR #89)

- **R01 (Deadlock `FOR SHARE` → `UPDATE`):** `claim_print_jobs` e `renew_print_job_lease` adquirem `FOR UPDATE` diretamente em `print_agents` na ordem única de locks (`print_agents -> store_printers -> print_jobs`).
- **R02 (Reconfiguração/desativação atômica e identidade física):** `PrintingService.updatePrinter` e `PrintingService.deletePrinter` delegam respectivamente para as RPCs transacionais `update_store_printer` e `delete_or_deactivate_store_printer`; `set_print_agent_printers` trava e verifica `dispatch_authorized` sobre todos os `printer_id` afetados pelo mesmo MAC físico Bluetooth; `authorize_print_job_dispatch` preserva a ordem `print_agents -> store_printers -> print_jobs` mesmo quando `p_printer_id` é omitido.
- **R03 (Lease na fronteira do envio):** `PrintWorkerCore` valida explicitamente `ok=true`, `alreadyAuthorized=false`, `jobId` e `attemptNumber` em `authorize-dispatch`, adota deadline monotônico (`System.nanoTime()`) com margem conservadora (`10_000 ms`) e fecha o socket em caso de perda de lease antes/durante o envio (preservando `indeterminate` após autorização durável).
- **R04 (Exclusividade de workers no processo Android e eliminação de deadlock):** `PrintServiceCoordinator` (singleton no processo) coordena exclusividade operacional inclusive entre destruições/recriações do `PrintForegroundService`, invalida irreversivelmente `START`s enfileirados em `STOP`/`onDestroy`/logout, impede sobreposição quando a thread anterior excede o timeout (`stopping_pending`), isola callbacks tardios, usa `PrintAgentVault.bumpGenerationAndClearCredentialsIfGenerationMatches` e elimina qualquer inversão entre `coordinator.lock` e `ManagedRun.wakeLock` (operações `cancel()`/`wake()`/`onCurrent` executam fora de `coordinator.lock`, e `ManagedRun.awaitWake()` usa apenas estado atômico sem adquirir `coordinator.lock`).
- **R05 (Equivalência de entitlement e revalidação pós-lock):** `_verify_android_agent_access` espelha `EntitlementsService` (`plan_versions.module_keys` não vazia prevalece sem fallback legado; fallback em `plan_entitlements` apenas quando vazia; `subscription_addons` ativos somados; ciclo de vida incluindo `grace`) e `authorize_print_job_dispatch` revalida a autorização após adquirir todos os locks usando `clock_timestamp()`.
- **R06 (Impressora única Android, resolução `marked_failed` e journal):** agentes `android_mobile` são limitados a no máximo 1 impressora associada (`android_agent_single_printer_only` em `set_print_agent_printers` e trigger); `resolve_indeterminate_print_job('marked_failed')` sincroniza `print_job_attempts` (`phase = 'resolved_failed'`) preservando o bloqueio permanente de `retry_print_job`; `PrintAgentVault` isola journals por `agentId` (`journals_by_agent_v1`); `mvp14b-bluetooth-printing-pg-test.cjs` integrado como etapa obrigatória na CI com barreira determinística via `pg_locks`.

# MVP-14B — Impressão Bluetooth ESC/POS diretamente pelo Gestor Android

**Estado atual:** Implementado localmente na branch `feat/mvp14b-android-bluetooth-printing` (worktree `C:\Projetos\Sistema-SaaS-MVP14B`, sobre `main@e3792cf07765f619176eb04c68ec26076a51b8d3`). **Não integrado na `main`, migration `#71` não aplicada remotamente, não publicado em DEV/PROD e não homologado fisicamente em impressora Bluetooth real.**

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
- **Migration (`supabase/migrations/20261216120000_mvp14b_android_bluetooth_printing.sql`, SHA-256 `49C83C55DF6E7B6CC0E61E486597B96D7F46415D53AAFAD60DBBB95184B89C02`):**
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
- **APK DEV Candidato:**
  - Caminho: `C:\Projetos\Sistema-SaaS-MVP14B\apps\merchant-mobile\android\app\build\outputs\apk\dev\debug\app-dev-debug.apk`
  - Package: `com.pedehub.gestor.dev` (`versionCode 1`, `versionName 0.1.0-dev`)
  - Tamanho: `6.899.467` bytes
  - SHA-256: `7363EC6A23C2B7DDD71446F1EC700B7BC394A5908313E2C724691BE287749123`
  - Assinatura: `CN=Android Debug` (SHA-256 `d2a8729c9c55b7c004f3912e2b3230b1744d3deb33a9cd48022b27e4ecc6fd8f`, compatível com atualização sem desinstalar).
- **APK Baseline Preservado:** `C:\Projetos\Sistema-SaaS-MVP21B1\apps\merchant-mobile\android\app\build\outputs\apk\dev\debug\app-dev-debug.apk` (SHA-256 `406B47056A0C96831F32518C9DBF0CF0112AD4D16D6D7847A626C1F71BC39367`).

---

## 6. Plano de Rollout, Rollback e Gates Pendentes

- **Gates pendentes:**
  1. Revisão independente e merge da branch `feat/mvp14b-android-bluetooth-printing` na `main` (CI verde).
  2. Backup lógico testado + `scripts/migration-gate.cjs` + aplicação da migration `20261216120000_mvp14b_android_bluetooth_printing.sql` no Self-Hosted DEV (`70 → 71`).
  3. Deploy da API (Dokploy) e Merchant Web (Vercel).
  4. Instalação do APK DEV candidato e homologação física em impressora Bluetooth real (20 itens do checklist humano).
- **Rollback seguro e plano de contingência:**
  1. **Desativação operacional do Bluetooth (sem deploy nem alteração de banco):** parar o `PrintForegroundService` no Gestor Android, revogar o agente Android (`POST /api/printing/agents/:agentId/revoke`), desvincular a impressora em `print_agent_printers` ou desativar a impressora `bluetooth_classic` (`is_active = false`). Trabalhos `indeterminate` permanecem bloqueados contra reenvio automático, e a operação Windows (`tcp_raw`, `windows_spooler`, `simulator`) segue intacta.
  2. **Rollback de serviços (API / Merchant Web / APK):** reverter o deploy da API no Dokploy e do Merchant Web na Vercel para a revisão anterior da `main`. A migration `#71` é retrocompatível (preserva assinaturas das 6 RPCs legadas e `agent_type = 'windows_desktop'` como padrão), permitindo rollback da aplicação sem quebra do agente Windows.
  3. **Contingência de banco de dados:** a aplicação remota exige backup lógico prévio verificado por restauração e pré-check `scripts/migration-gate.cjs`. Falhas dentro da transação única (`BEGIN ... COMMIT`) sofrem rollback automático pelo PostgreSQL; reversão pós-aplicação deve ocorrer exclusivamente via restauração controlada do snapshot lógico pré-migration `#71`.

---

## 7. Fechamento da Revisão Incremental (R01–R06 — PR #89)

- **R01 (Deadlock `FOR SHARE` → `UPDATE`):** `claim_print_jobs` e `renew_print_job_lease` passam a adquirir `FOR UPDATE` diretamente em `print_agents` na ordem única de locks (`print_agents -> store_printers -> print_jobs`).
- **R02 (Reconfiguração atômica e identidade física):** `PrintingService.updatePrinter` delega para a RPC transacional `update_store_printer`, bloqueando alterações com `dispatch_authorized` ativo (`printer_dispatch_in_flight`), colisões de MAC na mesma loja (`printer_mac_already_assigned`) e sincronizando `print_agent_printers` na mesma transação.
- **R03 (Lease na fronteira do envio):** `PrintWorkerCore` valida explicitamente `ok=true`, `alreadyAuthorized=false`, `jobId` e `attemptNumber` em `authorize-dispatch`, adota deadline monotônico (`System.nanoTime()`) com margem conservadora (`10_000 ms`) e fecha o socket em caso de perda de lease antes/durante o envio (preservando `indeterminate` após autorização durável).
- **R04 (Sobreposição de workers Android):** `PrintForegroundService` isola cada execução em `WorkerRun` imutável (`runId`, `generation`, `AtomicBoolean cancelled`, transporte próprio) com `startCoordinator` aguardando a saída da thread anterior (`join(3000)`) e filtrando callbacks tardios via `activeRun == run`.
- **R05 (Autorização e validade temporal transacional):** `_verify_android_agent_access` aplica integralmente RBAC (`printing:print`, `printing:manage`) e entitlement `orders` em SQL, utilizando `clock_timestamp()` após aquisição de locks para leases, códigos de pareamento e vigência de assinatura.
- **R06 (Resolução e journal):** `resolve_indeterminate_print_job` sincroniza `print_job_attempts` inclusive em `marked_failed`, mantém `resolved_at` / `resolution_action` separados de pendente e preserva `retry_print_job` bloqueado; `PrintAgentVault` isola journals por `agentId` (`journals_by_agent_v1`) sem sobrescrita silenciosa entre contextos.

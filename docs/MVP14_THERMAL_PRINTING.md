# MVP-14 — Impressão Térmica ESC/POS e Agente Local

**Estado atual:** Implementado localmente em `feat/mvp14-thermal-printing` (migration `#37` pendente de promoção remota; homologação com impressora física pendente em campo).

---

## 1. Arquitetura Geral

1. **Contratos e Motor ESC/POS (`packages/contracts/src/printing.ts`, `packages/contracts/src/escpos.ts`):**
   - Formata documentos térmicos para **58 mm** (32 colunas padrão) e **80 mm** (48 colunas padrão):
     - `kitchen_ticket` (Comanda de Cozinha — oculta totais financeiros e destaca observações/modificadores)
     - `order_summary` (Resumo de Expedição / Entrega)
     - `counter_receipt` (Comprovante Não Fiscal de Balcão)
     - `cash_closure` (Conferência / Fechamento de Caixa Não Fiscal)
   - Todos os comprovantes comerciais exibem explicitamente **`DOCUMENTO NAO FISCAL - SEM VALOR FISCAL`**. Não implementa NFC-e ou SAT.
   - Reimpressões recebem obrigatoriamente **`*** REIMPRESSAO / 2a VIA (#N) ***`** no texto pré-visualizado e no payload binário ESC/POS.

2. **Banco de Dados (`supabase/migrations/20261122000000_mvp14_thermal_printing.sql` — Migration #37):**
   - `store_printers`: cadastro de impressoras por `(tenant_id, store_id)`, destino (`kitchen`, `counter`, `cashier`, `dispatch`), largura (`58mm`/`80mm`), conexão (`tcp_raw`, `windows_spooler`, `simulator`), gatilhos automáticos e corte/bipe. Impressoras com trabalhos persistidos são protegidas por `ON DELETE RESTRICT` e desativadas logicamente (`is_active = false`), preservando `print_jobs` e `print_job_events`; impressoras sem histórico podem ser removidas preservando eventos de auditoria com `ON DELETE SET NULL (printer_id)`.
   - `print_agents`: agentes pareados por unidade com `token_hash` (SHA-256). O segredo `phpa_...` nunca é salvo em texto puro nem retornado em listagens.
   - `print_jobs`: fila persistente (`pending`, `processing`, `completed`, `failed`, `canceled`), `idempotency_key` único por loja (evitando duplicidade em impressões automáticas), `lease_token` (fencing contra concorrência) e `delivery_confirmation` (`none`, `device_handoff`, `hardware_confirmed`).
   - `print_job_events`: trilha de auditoria para cadastro, enfileiramento, claim, renovação de lease, recuperação de lease expirado, retentativas, conclusões, reimpressões e cancelamentos.
   - Todas as tabelas possuem RLS habilitada, FKs compostas multi-loja e privilégios diretos revogados para `PUBLIC`, `anon` e `authenticated`.

3. **Backend NestJS (`apps/api/src/modules/printing/`):**
   - `PrintingController` (`/api/printing/*`): protegido por `AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard`, `EntitlementsGuard` (`@RequireModule('orders')`) e permissões `PRINTING_VIEW`, `PRINTING_PRINT`, `PRINTING_MANAGE`.
   - `PrintAgentController` (`/api/print-agent/*`): autenticado por `PrintAgentGuard` (`Authorization: Bearer phpa_...`), derivando `tenantId` e `storeId` exclusivamente do banco.
   - Hooks não-bloqueantes e idempotentes conectados a Pedidos (criação, aceite, pronto), PDV, 99Food e Fechamento de Caixa.

4. **Interface Administrativa (`apps/merchant-web`):**
   - Rota `/settings/printing`: abas **Impressoras**, **Fila & Diagnóstico** e **Agentes Locais**, com pré-visualização de cupom, timeline de eventos, 2ª via e distinção honesta entre entrega ao dispositivo vs confirmação física.
   - Ações manuais integradas em Pedidos (`/orders`), KDS (`/kds`), PDV (`/pos`) e Caixa (`/cash`).

---

## 2. Agente Local Windows (`apps/print-agent`)

### Instalação e Configuração

1. Compile o workspace na máquina local (ou copie a pasta compilada):
   ```powershell
   pnpm install --frozen-lockfile
   pnpm --filter @saas/print-agent run build
   ```
2. No painel web (`/settings/printing` -> **Agentes Locais**), gere um novo agente para a unidade e copie o token exibido uma única vez (`phpa_...`).
3. Crie `apps/print-agent/.env` a partir de `apps/print-agent/.env.example`:
   ```env
   PRINT_AGENT_API_URL=https://api2.kigula.dpdns.org
   PRINT_AGENT_TOKEN=phpa_seu_token_unico
   PRINT_AGENT_POLL_INTERVAL_MS=3000
   ```

### Execução e Inicialização Automática no Windows

- **Execução pontual (diagnóstico):**
  ```powershell
  pnpm --filter @saas/print-agent run start -- --once
  ```
- **Execução contínua:**
  ```powershell
  pnpm --filter @saas/print-agent run start
  ```
- **Instalação como Tarefa Agendada Windows (`AtLogOn` com reinício automático):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File apps\print-agent\scripts\install-windows-task.ps1
  Start-ScheduledTask -TaskName PedeHubPrintAgent
  ```

### Segurança e Diagnóstico do Agente

- **Zero execução remota arbitrária:** o agente consome exclusivamente bytes ESC/POS acompanhados de `payloadSha256`; antes de enviar à impressora, valida o hash SHA-256 localmente. Destinos de conexão (`connectionTarget`) passam por regex restrita sem metacaracteres de shell, e o Spooler Windows recebe parâmetros via variáveis de ambiente (`PEDEHUB_PRINTER_NAME` / `PEDEHUB_RAW_FILE`) invocando `winspool.Drv`.
- **Diferenciação de confirmação de status vs entrega ao dispositivo:**
  - `hardware_confirmed`: obtido somente quando `supportsBidirectionalAck = true` em `tcp_raw` e a impressora responde positivamente ao comando em tempo real `DLE EOT 1` (`0x10 0x04 0x01`). **Indica que a impressora respondeu status online via ESC/POS — não comprova mecanicamente saída de papel nem corte físico.**
  - `device_handoff`: registrado para Spooler Windows, simulador ou TCP unidirecional — significa que o dispositivo/SO aceitou os bytes, sem retorno de status do equipamento.
- **Concorrência, renovação de lease e semântica *at-least-once*:**
  - Por padrão, o agente reivindica **1 trabalho por vez** (`PRINT_AGENT_BATCH_SIZE=1`) e renova o lease via `POST /api/print-agent/jobs/:jobId/renew` enquanto o transporte está em andamento, evitando expiração de lease de trabalhos aguardando em lote.
  - **Limitação física inevitável (*at-least-once*):** se o agente enviar os bytes para a impressora e sofrer queda de energia ou rede antes de confirmar `POST /complete`, o lease expirará e outro agente poderá reentregar o trabalho (o fencing por `lease_token` protege o estado no banco, mas não desfaz papel já impresso).
- **Recuperação após reinício:** ao cair ou reiniciar, o `lease_expires_at` expira no servidor e `claim_print_jobs` redistribui o trabalho pendente mantendo fencing contra tokens antigos; logs locais são gravados em `~/.pedehub-print-agent/agent-journal.jsonl` (modo `simulator` grava `.bin` e `.txt` em `~/.pedehub-print-agent/simulated-prints/`).

---

## 3. Limitações Conhecidas

- Não emite documento fiscal eletrônico (NFC-e, SAT, NF-e).
- Impressoras USB via `windows_spooler` reportam no máximo `device_handoff` porque o spooler padrão do Windows não garante leitura bidirecional ESC/POS pós-impressão.
- Testes desta entrega foram executados contra **PostgreSQL 17.11 descartável**, **socket TCP loopback ESC/POS**, **simulador local** e **E2E Playwright isolado**; homologação em hardware térmico físico real permanece pendente em loja piloto.

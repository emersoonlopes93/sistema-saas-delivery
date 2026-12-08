# MVP-14 — Impressão Térmica ESC/POS e Agente Local

**Estado atual:** Implementado; migration `#37` aplicada no Supabase Cloud DEV (atualmente `55/55`); impressão local USB confirmada pelo usuário na POS58. A modernização do instalador descrita abaixo está em desenvolvimento; a Migration local `#58` ainda não foi aplicada remotamente.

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
   - `GET /api/print-agent/config` publica somente a URL de destino configurada em `platform_settings`; não recebe nem retorna token. É o bootstrap estável usado pelo instalador.
   - Hooks não-bloqueantes e idempotentes conectados a Pedidos (criação, aceite, pronto), PDV, 99Food e Fechamento de Caixa.

4. **Interface Administrativa (`apps/merchant-web`):**
   - Rota `/settings/printing`: abas **Impressoras**, **Fila & Diagnóstico** e **Agentes Locais**, com pré-visualização de cupom, timeline de eventos, 2ª via e distinção honesta entre entrega ao dispositivo vs confirmação física.
   - Ações manuais integradas em Pedidos (`/orders`), KDS (`/kds`), PDV (`/pos`) e Caixa (`/cash`).

---

## 2. Agente Local Windows (`apps/print-agent`)

### Instalação autônoma para lojistas

O instalador Windows x64 (`PedeHub-Print-Agent-Setup.exe`) inclui o runtime Node.js e não exige Node, pnpm ou acesso ao repositório no computador da loja. O formulário pede somente o token; a URL de destino não é exibida ao tenant.

1. No painel da loja (`/settings/printing` -> **Agentes Locais**), crie um agente para a unidade e copie o token exibido uma única vez (`phpa_...`).
2. Execute o instalador no Windows conectado à impressora e informe o token. A URL é obtida do endpoint de bootstrap e da configuração global no banco; o token é protegido pelo DPAPI da conta Windows atual.
3. O agente inicia no logon e fica na área de notificação do Windows, com ações para configurar, reiniciar, abrir logs ou sair. **Configurar agente** altera somente o token; **Desinstalar agente** o remove.
4. Volte à aba **Agentes Locais** no painel e atualize para confirmar o heartbeat; depois use **Testar impressão**.

Cada unidade que imprime localmente precisa de um agente pareado à sua unidade e rodando numa conta Windows com acesso à fila da impressora. Reexecutar uma versão mais nova do instalador preserva o pareamento. A URL global pode ser alterada em **Platform Admin → Configurações da Plataforma**; os agentes consultam o bootstrap a cada 5 minutos. Para trocar o domínio, mantenha o endereço de bootstrap acessível (ou como alias/redirect) para que os agentes já instalados encontrem a nova configuração. O endereço não é um segredo; removê-lo do formulário é uma melhoria de UX, não uma barreira de segurança.

O usuário confirmou que a versão anterior imprimiu localmente na POS58 via USB. A versão modernizada com ícone de bandeja e configuração central ainda precisa ser instalada e validada. O Setup é x64 e não está assinado digitalmente; assinatura e homologação em computadores de lojistas continuam pendentes.

### Gerar o instalador

Em uma máquina de desenvolvimento Windows com Node.js, dependências do workspace instaladas e IExpress disponível:

```powershell
pnpm.cmd --filter @saas/print-agent run build
powershell.exe -ExecutionPolicy Bypass -File apps\print-agent\scripts\build-windows-installer.ps1
```

O script compila o agente, baixa o Node.js oficial v26.13.0 x64 e verifica o SHA-256 fixado antes de empacotar. O instalador e um `LEIA-ME.txt` são gerados por padrão em `Documentos\PedeHub-Print-Agent`.

### Execução manual para desenvolvimento

O CLI não carrega `.env` automaticamente. Para executar manualmente, defina as variáveis na sessão do PowerShell:

```powershell
$env:PRINT_AGENT_API_URL = "https://api2.kigula.dpdns.org"
$env:PRINT_AGENT_TOKEN = "phpa_seu_token_unico"
pnpm.cmd --filter @saas/print-agent run start
```

Para testar a descoberta central manualmente, defina também `PRINT_AGENT_BOOTSTRAP_URL` para o endereço estável de bootstrap.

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
- Detalhes completos do empacotamento Windows x64, bandeja, atualização preservando pareamento, procedimento de migration fora de ordem após o MVP-17.2 e checklist de homologação estão em [MVP14_PRINT_AGENT_WINDOWS_DISTRIBUTION.md](MVP14_PRINT_AGENT_WINDOWS_DISTRIBUTION.md).

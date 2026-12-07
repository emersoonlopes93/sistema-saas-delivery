# MVP-14 — Distribuição Windows do PedeHub Print Agent

**Estado atual:** Implementação concluída e validada localmente em branch dedicada (`feat/mvp14-print-agent-windows-distribution`), baseada na `main` já com o **MVP-17.2 (pizzas fracionadas)** integrado. **Nenhuma migration remota foi aplicada, nenhum deploy remoto foi executado e o instalador ainda não possui assinatura digital comercial.**

---

## 1. Arquitetura e Runtime Incorporado

- **Pacote do agente (`apps/print-agent`):**
  - Código TypeScript compilado para JavaScript (`cli.js`, `agent.js`, `transports.js`) sem dependências npm externas em runtime (usa apenas módulos nativos do Node.js).
  - **Runtime incorporado:** Node.js oficial `v26.13.0` (`node-v26.13.0-win-x64.zip`), verificado por SHA-256 oficial (`dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a`) durante o build do instalador.
  - **Arquitetura suportada:** exclusivamente **Windows 10/11 64 bits (x64 / AMD64)**. Arquiteturas ARM64 e 32 bits não são suportadas nesta entrega.
  - **Zero pré-requisitos para o lojista:** o estabelecimento não precisa instalar Node.js, npm, pnpm, Git, `.env` ou ferramentas de desenvolvimento.

---

## 2. Empacotamento (`PedeHub-Print-Agent-Setup.exe`)

- **Tecnologia:** Windows IExpress (`%WINDIR%\System32\iexpress.exe`) gerando um instalador autoextraível `PedeHub-Print-Agent-Setup.exe` acompanhado de `LEIA-ME.txt`.
- **Script de build:** `apps/print-agent/scripts/build-windows-installer.ps1`.
- **Payload empacotado:** `install.cmd`, `Install-Agent.ps1`, `AgentConfig.ps1`, `Configure-Agent.ps1`, `Run-Agent.ps1`, `Uninstall-Agent.ps1`, `node.exe`, `node-license.txt`, `cli.js`, `agent.js`, `transports.js`.
- **Pipeline CI:** o job `print-agent-windows` em `.github/workflows/ci.yml` executa os testes do agente, valida os scripts PowerShell (`test-windows-installer.ps1`), gera `PedeHub-Print-Agent-Setup.exe`, calcula `SHA256SUMS.txt` e publica o pacote como artefato de CI (`pedehub-print-agent-windows-x64`), evitando versionar binários grandes no histórico Git.

---

## 3. Instalação, Bandeja do Windows e Desinstalação

- **Destino da instalação:** `%LOCALAPPDATA%\PedeHub\PrintAgent` (escopo do usuário atual, sem necessidade de privilégios de administrador).
- **Atalhos e registro:**
  - Menu Iniciar (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\PedeHub Print Agent`): **Configurar agente** e **Desinstalar agente**.
  - Registro em `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PedeHubPrintAgent` para remoção via Configurações/Aplicativos do Windows.
  - Tarefa agendada `PedeHubPrintAgent` (`AtLogOn`, execução oculta `-WindowStyle Hidden`, reinício automático em caso de falha).
- **Bandeja do Windows (`Run-Agent.ps1`):**
  - Prevenção de múltiplas instâncias via `Mutex` nomeado (`Local\PedeHubPrintAgentTray`).
  - Menu contextual com: **Status**, **Versão (`0.1.0`)**, **Configurar agente**, **Abrir logs**, **Reiniciar agente** e **Sair do agente**.
  - Rotação simples de logs em `%LOCALAPPDATA%\PedeHub\PrintAgent\logs` (mantém os 20 arquivos mais recentes de stdout e stderr).

---

## 4. Configuração Centralizada da API, Pareamento e Segurança

- **Endpoint público de bootstrap (`GET /api/print-agent/config`):**
  - Implementado em `PrintAgentBootstrapController` (`Cache-Control: no-store, max-age=0`), lendo `platform_settings.print_agent_api_base_url`.
  - Retorna exclusivamente `{ apiBaseUrl }` — não recebe nem retorna tokens, credenciais ou dados de tenants.
  - Valor padrão DEV: `https://api2.kigula.dpdns.org`.
  - Administrado no **Platform Admin → Configurações da Plataforma** (`apps/platform-admin/src/app/settings/page.tsx`) com validação estrita HTTPS sem credenciais, query string ou fragmento (`updatePlatformSettingsSchema` em `packages/contracts/src/saas-admin.ts` + `CHECK` constraint no PostgreSQL).
- **Atualização em runtime:** o agente consulta `PRINT_AGENT_BOOTSTRAP_URL` no início e a cada 5 minutos (`configRefreshIntervalMs = 300000`). Caso o bootstrap esteja indisponível ou retorne URL inválida, mantém a última URL válida.
- **Pareamento e isolamento multi-tenant:**
  - O lojista cria o agente em `/settings/printing` (**Agentes Locais**) e cola o token único `phpa_...` no instalador.
  - O token é criptografado localmente com **Windows DPAPI** (`ConvertTo-SecureString` / `ConvertFrom-SecureString`) vinculado à conta Windows que instalou o agente, gravado em `settings.json`, descriptografado apenas em memória na inicialização do processo e nunca gravado em logs nem embutido no instalador.
  - No backend, `PrintAgentGuard` valida o hash SHA-256 do token contra `print_agents` e deriva `tenantId` e `storeId` exclusivamente do banco. Tokens revogados são rejeitados imediatamente.

---

## 5. Atualização Preservando Configurações

- Ao executar uma versão mais nova de `PedeHub-Print-Agent-Setup.exe` sobre uma instalação existente:
  1. `Install-Agent.ps1` lê o `settings.json` existente (preservando `protectedToken` e `apiBaseUrl`) e não solicita novamente o token.
  2. `Stop-InstalledAgentProcesses` encerra a tarefa agendada e quaisquer processos `node.exe` / `powershell.exe` em execução a partir de `%LOCALAPPDATA%\PedeHub\PrintAgent`, evitando bloqueios de arquivo e processos duplicados.
  3. Os arquivos do runtime e scripts são atualizados, `settings.json` é preservado e a tarefa agendada é reiniciada.
- **Mecanismo implementado:** atualização manual executando o novo instalador (não há auto-update automático nesta fase).

---

## 6. Impressoras Suportadas e Compatibilidade com MVP-17.2

- **Meios suportados:**
  - `windows_spooler`: impressoras térmicas instaladas no Windows (USB/compartilhada) via `winspool.Drv` RAW. Reporta confirmação `device_handoff`.
  - `tcp_raw`: impressoras de rede via socket TCP `host:porta`, com suporte opcional a sondagem bidirecional `DLE EOT 1` (`hardware_confirmed` quando confirmado online, ou `device_handoff` sem ACK).
  - `simulator`: grava arquivos `.bin` e `.txt` locais para testes offline.
- **Larguras e documentos:** **58 mm** (32 colunas) e **80 mm** (48 colunas), incluindo caracteres acentuados, corte de papel (quando habilitado na impressora) e detecção de indisponibilidade.
- **Compatibilidade com MVP-17.2 (Pizzas Fracionadas):**
  - O agente não recalcula preços nem reinterpreta frações de pizza: ele valida o `payloadSha256` e envia exatamente os bytes ESC/POS gerados pelo backend (`PrintingService` + `@saas/contracts`), que já utilizam `pizzaHistoricalDescription(item.composition_snapshot)` para exibir tamanho, sabores, frações (`3/4 Calabresa`, `1/4 Frango com Catupiry`), borda/adicionais e observações em 58 mm e 80 mm.
  - O proprietário já validou impressão física em impressora térmica **POS-58** na versão anterior do agente.

---

## 7. Migração de Banco de Dados

- **Arquivo:** `supabase/migrations/20261206180000_mvp14_print_agent_api_base_url.sql`
- **Alteração:** adiciona coluna `print_agent_api_base_url text NOT NULL DEFAULT 'https://api2.kigula.dpdns.org'` em `public.platform_settings` com constraint `platform_settings_print_agent_api_base_url_check` (`^https://[^[:space:]?#@]+$`).
- **Ordem cronológica com MVP-17.2:**
  - Como `20261206215855_mvp17_2_fractional_pizzas.sql` já foi integrada à `main` antes desta PR, a migration `20261206180000` possui timestamp anterior e será aplicada **após** a migration de pizzas.
  - **Procedimento oficial (sem renomear a migration):** ao promover no Supabase DEV (ou novo PROD), utilizar `supabase db push --include-all` (ou aplicar o SQL via gate operacional registrando a versão `20261206180000` em `supabase_migrations.schema_migrations`). A compatibilidade nas duas ordens foi validada em PostgreSQL 17.11 descartável (`scripts/mvp14-print-agent-pg-test.cjs` e `scripts/mvp17-2-pizza-pg-test.cjs`).

---

## 8. Assinatura Digital, SmartScreen e Limitações

- **Assinatura digital:** `PedeHub-Print-Agent-Setup.exe` e `node.exe` do pacote não possuem assinatura Authenticode própria do PedeHub (`SignatureStatus: NotSigned`). Em PCs Windows de terceiros, o **Windows SmartScreen** pode exibir aviso de editor desconhecido até que um certificado de Code Signing comercial seja adotado antes da distribuição comercial ampla.
- **Limitações conhecidas:**
  - Garantia de impressão física *at-least-once* (queda de energia/rede após envio ao spooler antes do `POST /complete` pode reimprimir após expiração do lease).
  - Impressoras USB via `windows_spooler` não garantem retorno bidirecional de falta de papel/tampa aberta pelo spooler padrão do Windows.
  - Não emite documentos fiscais (NFC-e / SAT).

---

## 9. Homologação Humana Pendente e Preparação para Produção

- **Validado automaticamente:** build do monorepo, testes do `@saas/print-agent`, contratos `@saas/contracts`, API `PrintingService`/`PrintAgentBootstrapController`, sintaxe e persistência DPAPI PowerShell, empacotamento IExpress x64 e migration em PostgreSQL 17.11 descartável.
- **Pendente de homologação humana em Windows:** instalação do novo Setup com bandeja em PC limpo, pareamento via Platform Admin/Merchant Web, impressão física de pedido comum, combo e pizza fracionada na POS-58, atualização sobre instalação existente preservando pareamento, reinicialização do Windows, reconexão após queda de internet e desinstalação.
- **Produção futura:** configurar a URL pública definitiva da API de produção no **Platform Admin** do ambiente PROD e manter o domínio de bootstrap acessível para futuras migrações de endpoint, além de assinar digitalmente o `.exe` antes de distribuir a clientes comerciais.

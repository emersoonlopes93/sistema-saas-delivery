# MVP-14 — Distribuição Windows do PedeHub Print Agent

**Estado atual:** Integrado na `main@abc9bc83` (PR #67), migration `20261206180000_mvp14_print_agent_api_base_url.sql` aplicada no Supabase Self-Hosted DEV (`60/60`), API (`8T-q46ECeHLkq5pXvJgd6`) e Platform Admin (`dpl_Ap713HYv3YQtzQYeS4KQmhsT7QrE`) publicados em DEV e **homologado em DEV** (homologação Windows `15/15` em `caa69fb` + homologação comercial conjunta **`21/21`** em `abc9bc83`, 08/12/2026). Assinatura digital comercial, testes em PCs Windows limpos de terceiros e impressora física 80 mm permanecem como pendências futuras de PROD/escala comercial (não bloqueiam o MVP-21A). Ver [MVP14_MVP17_3_PUBLICACAO_DEV.md](MVP14_MVP17_3_PUBLICACAO_DEV.md).

---

## 1. Arquitetura e Runtime Incorporado

- **Pacote do agente (`apps/print-agent`):**
  - Código TypeScript compilado para JavaScript (`cli.js`, `agent.js`, `transports.js`) sem dependências npm externas em runtime (usa apenas módulos nativos do Node.js).
  - **Aplicativo gráfico instalado (`PedeHubPrintAgent.exe`):** executável WinForms nativo (`IMAGE_SUBSYSTEM_WINDOWS_GUI`, x64) compilado com o .NET Framework 4.x integrado ao Windows 10/11 (`apps/print-agent/win-host/PedeHubPrintAgent.cs`) e ícone próprio multi-resolução (`apps/print-agent/assets/pedehub-printer.ico`). Elimina completamente janelas CMD/PowerShell/Terminal durante a inicialização, o funcionamento na bandeja e a reabertura pelo usuário.
  - **Runtime incorporado:** Node.js oficial `v26.13.0` (`node-v26.13.0-win-x64.zip`), verificado por SHA-256 oficial (`dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a`) durante o build do instalador.
  - **Arquitetura suportada:** exclusivamente **Windows 10/11 64 bits (x64 / AMD64)**. Arquiteturas ARM64 e 32 bits não são suportadas nesta entrega.
  - **Zero pré-requisitos para o lojista:** o estabelecimento não precisa instalar Node.js, .NET, npm, pnpm, Git, `.env` ou ferramentas de desenvolvimento.

---

## 2. Empacotamento (`PedeHub-Print-Agent-Setup.exe`)

- **Tecnologia:** Windows IExpress (`%WINDIR%\System32\iexpress.exe`) gerando um instalador autoextraível `PedeHub-Print-Agent-Setup.exe` acompanhado de `LEIA-ME.txt`.
- **Script de build:** `apps/print-agent/scripts/build-windows-installer.ps1`.
- **Payload empacotado:** `install.cmd`, `Install-Agent.ps1`, `AgentConfig.ps1`, `Configure-Agent.ps1`, `Run-Agent.ps1`, `Uninstall-Agent.ps1`, `PedeHubPrintAgent.exe`, `pedehub-printer.ico`, `node.exe`, `node-license.txt`, `cli.js`, `agent.js`, `transports.js`. *(Observação: o empacotador IExpress utiliza o ícone padrão de autoextração no `PedeHub-Print-Agent-Setup.exe`; o aplicativo instalado, atalhos, bandeja, janela principal e registro de aplicativos instalados utilizam `pedehub-printer.ico`.)*
- **Pipeline CI:** o job `print-agent-windows` em `.github/workflows/ci.yml` executa os testes do agente, valida os scripts PowerShell e o ciclo de vida isolado (`test-windows-installer.ps1`), gera `PedeHub-Print-Agent-Setup.exe`, calcula `SHA256SUMS.txt` e publica o pacote como artefato de CI (`pedehub-print-agent-windows-x64`), evitando versionar binários grandes no histórico Git.

---

## 3. Instalação, Bandeja do Windows e Ciclo de Vida

- **Destino da instalação:** `%LOCALAPPDATA%\PedeHub\PrintAgent` (escopo do usuário atual, sem necessidade de privilégios de administrador).
- **Atalhos e registro:**
  - Menu Iniciar (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\PedeHub Print Agent`): **PedeHub Print Agent** (`PedeHubPrintAgent.exe`), **Configurar PedeHub Print Agent** (`PedeHubPrintAgent.exe --configure`) e **Desinstalar PedeHub Print Agent**, todos com o ícone oficial PedeHub (`pedehub-printer.ico`).
  - Área de Trabalho: atalho **PedeHub Print Agent** (`PedeHubPrintAgent.exe`) selecionável no instalador (marcado por padrão).
  - Registro em `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PedeHubPrintAgent` com `DisplayIcon` próprio para exibição e remoção via Configurações/Aplicativos do Windows.
  - Tarefa agendada `PedeHubPrintAgent` (`AtLogOn`, executando `"%LOCALAPPDATA%\PedeHub\PrintAgent\PedeHubPrintAgent.exe" --minimized`, sem janela de terminal).
- **Janela principal e bandeja (`PedeHubPrintAgent.exe`):**
  - Instância única via `Mutex` e `NamedPipe`: abrir novamente o executável ou atalho restaura a janela da instância ativa sem duplicar workers. Fechar a janela pelo `X` apenas oculta para a bandeja; duplo clique no ícone da bandeja restaura a janela; **Sair do agente** executa encerramento gracioso e remove o ícone.
  - Indicador visual circular no ícone da bandeja sincronizado com `state\agent-status.json`: **Verde** (`Conectado`), **Amarelo** (`Reconectando`), **Vermelho** (`Sem conexão` / `Pareamento inválido`) e **Cinza** (`Iniciando` / `Encerrando`).
  - Exibe logo PedeHub, versão, estado real de conexão, pareamento, estabelecimento/unidade (quando retornados de forma autorizada pelo heartbeat), inicialização automática e impressoras detectadas no spooler Windows (com aviso explícito de que não comprova status físico), além de ações para **Configurar agente**, **Reiniciar agente**, **Abrir logs**, **Abrir painel PedeHub**, **Minimizar para bandeja** e **Sair do agente**.
- **Ciclo de vida unificado e encerramento gracioso (`AgentConfig.ps1` / `Run-Agent.ps1` / `cli.ts`):**
  - Instância única de bandeja via `Mutex` (`Local\PedeHubPrintAgentTray`) e identificação precisa de processos por caminho exato do executável (`%LOCALAPPDATA%\PedeHub\PrintAgent\node.exe`) e scripts do diretório instalado, acompanhada por `state\worker.pid` e `state\tray.pid`.
  - Durante atualização, reconfiguração (`Configure-Agent.ps1`), reinício ou saída, `Stop-InstalledAgentProcesses` grava `state\stop.signal`. O worker `cli.js` interrompe novos claims imediatamente (mesmo se um `heartbeat` estiver em andamento), aguarda até 10s a conclusão de uma impressão já iniciada (`stopAndWait`) e encerra limpo. Somente se exceder o prazo gracioso (`10–12s`) ocorre fallback via `Stop-Process -Force`.
  - Se algum processo pertencente ao agente permanecer ativo mesmo após o fallback forçado, `Stop-InstalledAgentProcesses` aborta com erro recuperável, **não inicia um segundo worker**, **não sobrescreve a instalação** e preserva `settings.json` e o pareamento. Processos externos de `node.exe` não pertencentes à pasta do agente nunca são encerrados.
- **Estados operacionais verdadeiros (`state\agent-status.json`):**
  - Atualizados atomicamente pelo worker sem incluir tokens: **Iniciando**, **Conectado** (somente após `heartbeat` ou `claim` autenticado bem-sucedido), **Reconectando**, **Sem conexão** (após >= 3 falhas consecutivas), **Pareamento inválido** (HTTP `401`/`403` por token inválido ou revogado) e **Encerrando**.
  - A bandeja verifica o `updatedAt` a cada 2s; se estiver obsoleto há mais de 45s ou o worker encerrar, degrada imediatamente o status para **Reconectando**.
- **Logs e rotação:** `logs\tray-host.log` rotaciona ao atingir 1 MB (`tray-host.prev.log`), `logs\agent-*.log` mantém os 20 pares mais recentes e `state\agent-journal.jsonl` rotaciona ao atingir 2 MB (`agent-journal.prev.jsonl`). Abertura da pasta de logs trata caminhos com espaços corretamente.

---

## 4. Política de Confiança da API, Persistência, Timeout e Segurança

- **Política explícita de confiança (`validateApiBaseUrl`):**
  - Valida URL inicial (`apiBaseUrl`), URL de bootstrap (`bootstrapApiUrl`) e URL recebida centralmente (`GET /api/print-agent/config`).
  - Exige **HTTPS** sem credenciais, query string ou fragmentos, e restringe o destino às origens confiáveis configuradas independentemente em `PRINT_AGENT_TRUSTED_ORIGINS` (padrão DEV: `https://api2.kigula.dpdns.org`).
  - HTTP loopback (`localhost`, `127.0.0.1`, `[::1]`) é bloqueado na distribuição Windows (`PRINT_AGENT_ALLOW_LOOPBACK_HTTP=false`) e aceito apenas em desenvolvimento local explícito (`PRINT_AGENT_ALLOW_LOOPBACK_HTTP=true`).
  - **Proteção contra redirecionamentos:** requisições de bootstrap e autenticadas usam `redirect: 'manual'` e rejeitam respostas `3xx` / `opaqueredirect` antes de enviar `Authorization: Bearer phpa_...`.
- **Persistência atômica da última URL confiável (`state\trusted-api-config.json`):**
  - Ao receber uma URL válida e confiável do bootstrap, o agente persiste-a atomicamente em `state\trusted-api-config.json`. Em reinicializações futuras, mesmo que o bootstrap esteja temporariamente indisponível, o agente recupera a última URL confiável persistida.
- **Timeout explícito:** todas as requisições (`heartbeat`, `claim`, `renew`, `complete`, `fail` e bootstrap) utilizam `AbortSignal.timeout(requestTimeoutMs)` (padrão `15000` ms).
- **Estratégia DEV/PROD:** o endereço inicial de bootstrap precisa permanecer estável (ou com alias HTTPS listado em `PRINT_AGENT_TRUSTED_ORIGINS`) para distribuir migrações de endpoint configuradas no **Platform Admin → Configurações da Plataforma**. Novas origens de infraestrutura devem ser provisionadas por configuração confiável (`PRINT_AGENT_TRUSTED_ORIGINS`) ou por nova distribuição do instalador — nunca aceitas apenas por resposta não autenticada do bootstrap. Para o futuro ambiente PROD, o pacote PROD deverá incluir a origem HTTPS oficial de produção em `PRINT_AGENT_TRUSTED_ORIGINS` e `bootstrapApiUrl`.
- **Pareamento e isolamento multi-tenant:** o token `phpa_...` é protegido com **Windows DPAPI** em `settings.json`, descriptografado apenas em memória ao iniciar o worker e nunca gravado em logs nem em `agent-status.json`. No backend, `PrintAgentGuard` valida o hash SHA-256 e deriva `tenantId` e `storeId` exclusivamente do banco.

---

## 5. Atualização Preservando Configurações

- Ao executar uma versão mais nova de `PedeHub-Print-Agent-Setup.exe` sobre uma instalação existente:
  1. `Install-Agent.ps1` lê `settings.json` existente (preservando `protectedToken` e `apiBaseUrl`) e não solicita novamente o token.
  2. `Stop-InstalledAgentProcesses` solicita parada graciosa (`stop.signal`), aguarda confirmação de saída do worker anterior (com fallback forçado após 12s) e preserva `settings.json` e `state\trusted-api-config.json`.
  3. Os arquivos do runtime e scripts são atualizados e a tarefa agendada é reiniciada.
- **Mecanismo implementado:** atualização manual executando o novo instalador (não há auto-update automático nesta fase).

---

## 6. Impressoras Suportadas e Compatibilidade com MVP-17.2

- **Meios suportados:** `windows_spooler` (Win32 `winspool.Drv` RAW, confirmação `device_handoff`), `tcp_raw` (`host:porta` com `DLE EOT 1` opcional para `hardware_confirmed`) e `simulator`.
- **Larguras e documentos:** **58 mm** (32 colunas) e **80 mm** (48 colunas).
- **Compatibilidade com MVP-17.2 (Pizzas Fracionadas):** o agente valida `payloadSha256` e entrega exatamente os bytes ESC/POS gerados pelo backend (`PrintingService` + `@saas/contracts` com `pizzaHistoricalDescription`), sem recalcular preços ou reinterpretar frações.

---

## 7. Migração de Banco de Dados

- **Arquivo:** `supabase/migrations/20261206180000_mvp14_print_agent_api_base_url.sql` (`992` bytes LF no Git, SHA-256 `3effbdda5080890f347283272dba05892bd53c1d61d26bcdcefb8e6bf6333a3f`).
- **Alteração:** adiciona coluna `print_agent_api_base_url text NOT NULL DEFAULT 'https://api2.kigula.dpdns.org'` em `public.platform_settings` com constraint `platform_settings_print_agent_api_base_url_check` (`^https://[^[:space:]?#@]+$`).
- **Ordem cronológica com MVP-17.2:** como `20261206215855_mvp17_2_fractional_pizzas.sql` já foi integrada à `main`, aplicar `20261206180000` após ela sem renomear o arquivo (`supabase db push --include-all` ou gate operacional registrando `20261206180000` em `supabase_migrations.schema_migrations`). Compatibilidade validada em PostgreSQL 17.11 descartável (`scripts/mvp14-print-agent-pg-test.cjs`).

---

## 8. Assinatura Digital, Limitações e Homologação Humana

- **Assinatura digital:** `PedeHub-Print-Agent-Setup.exe` não possui assinatura Authenticode comercial (`SignatureStatus: NotSigned`), podendo acionar o Windows SmartScreen até a adoção de certificado de Code Signing.
- **Limitações conhecidas:**
  - Semântica física *at-least-once*: se houver queda de energia/rede ou timeout de `POST /complete` após envio dos bytes ao spooler/impressora, o lease expirará e o trabalho poderá ser reimpresso; o agente nunca assume que uma impressão não ocorreu em caso de timeout após entrega física.
  - Se uma impressão física travar o spooler por mais de 10–12s durante um encerramento, o fallback forçado finalizará o worker e o lease expirará normalmente no servidor.
  - `windows_spooler` não garante retorno bidirecional de falta de papel/tampa aberta; não emite NFC-e/SAT.
- **Testes automatizados executados:** `@saas/print-agent` (política de confiança, redirects, persistência `trusted-api-config.json`, estados operacionais, `401`/`403`, timeout explícito, `stopAndWait`, `stopRequested` durante heartbeat e impressão em andamento, SHA-256, TCP e concorrência), `@saas/contracts`, `@saas/api`, `test-windows-installer.ps1` (AST PowerShell, DPAPI, `PedeHubPrintAgent.exe` GUI subsystem `2`, `AgentUiStateEvaluator`, instância única e ciclo de vida isolado de processos Windows com caminhos contendo espaços), `mvp14-print-agent-pg-test.cjs` (PostgreSQL 17.11) e CI completa (`build-and-test` + `print-agent-windows`).
- **Homologação humana concluída em DEV (`caa69fb` — 15/15 critérios aprovados):**
  - **Instalação (4/4):** execução do instalador, preservação do pareamento, ausência de janela PowerShell aberta e localização no Menu Iniciar aprovados.
  - **Interface (6/6):** janela principal, aparência/fontes/ícones/espaçamentos, indicador verde na bandeja, ocultar pelo `X` mantendo ativo, restaurar com duplo clique e abertura única sem duplicação aprovados.
  - **Operação (5/5):** perda/recuperação de internet com atualização do indicador, impressão física na **POS-58**, saída pela bandeja com reabertura pelo atalho e inicialização automática após reinicialização do Windows aprovados.
- **Correções residuais pós-homologação (versão final desta PR):**
  - `RefreshUiFromState()` (`AgentUiStateEvaluator`) agora exige worker efetivamente ativo e confirmação recente pertencente à execução atual (`updatedAt >= _workerStartedAtUtc`), impedindo reutilização de estado `Conectado` de execução anterior e preservando erros de inicialização.
  - `ExitApplication()` verifica explicitamente o retorno de `StopWorkerAndConfirm(10)`; se o worker não encerrar, aborta a saída com erro recuperável e mantém a interface/bandeja abertas para nova tentativa.
- **Pendências futuras:** homologação de impressão conjunta com o **MVP-17.3** publicado e aquisição de certificado de assinatura digital comercial antes da distribuição ampla em PROD.

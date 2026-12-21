# Redesign Completo do PedeHub Gestor Mobile + Separação de Impressão Desktop/Mobile

**Data:** 21/12/2026  
**Branch:** `feat/merchant-mobile-redesign` (baseada em `main@a89110e`)  
**Escopo alterado:** exclusivamente `apps/merchant-mobile/**` e documentação técnica (`docs/REDESIGN_MERCHANT_MOBILE.md`, `STATUS_DO_PROJETO.md`, `docs/ROADMAP.md`, `docs/MATRIZ_FUNCIONALIDADES.md`).  
**Estágio atual:** **Implementado e validado localmente (em Draft PR para revisão técnica e visual)**. Sem merge, sem deploy em DEV/PROD, sem migrations SQL, sem alterações de API/contratos e sem distribuição de APK.

---

## 1. Resumo das Fases e Commits

| Commit | Escopo |
| --- | --- |
| `7fbe791` | **Fase 1 — Fundação Visual e Design System:** `src/ui/tokens.css` (Light/Dark projetados), `src/ui/brand.tsx` (vetor oficial de `ic_pedehub_launcher.xml`), `src/ui/toast.tsx`, `src/ui/domain.tsx`, `src/ui/redesign-helpers.ts` + testes, evolução de `src/ui/kit.tsx` (`useKeyboardOpen` via `@capacitor/keyboard` + `visualViewport`) e `kit.css`, `style.css`, `main.tsx`, `theme.ts`, `index.html`, `src/assets/login-hero.jpg`. |
| `7742395` | **Fases 2, 3 e 4.2/4.3 — Redesign de Telas:** `capacitor.config.ts` (`KeyboardResize.Body`), `shell-screens.tsx` (AppHeader compacto, UnitSwitcher, StoreStatusControls, ThemeQuickToggle, AlertBell, Menu Mais agrupado e Vendas com `/orders/dashboard` + `/payments`), `screens.tsx` (Login, Recuperação, ContextPicker, Dashboard, Pedidos 3 abas + Histórico, Detalhes com stepper e hierarquia de ações, Alertas, Minha Conta), `deliveries/DeliveriesScreen.tsx`, `deliveries/FleetRadarMap.tsx`, `catalog/components.tsx`, `catalog/unified-screen.tsx`, `catalog-advanced/catalog-advanced.css`, `settings/index.tsx`, `settings/SettingsShell.tsx`, `settings/settings.css`. |
| `7a658a1` | **Fase 4.1 (Commit Dedicado) — Separação Impressão Desktop vs. Mobile:** `src/printing-logic.ts` + `src/printing.test.ts`, `src/printing.ts` (`bluetoothPrintGateway`), `src/printing-screen.tsx` (3 abas exclusivamente Bluetooth: `Impressoras`, `Configurações`, `Atividade`) e atualização de `OrderDetail`/`Account` em `src/screens.tsx`. |
| `9517ef7` | **Polimento pós-auditoria visual e guarda defensiva:** guarda `paymentsQ.data?.metrics` em `Sales` (corrigindo crash quando `/payments` retorna resposta parcial sem `.metrics`), copy Bluetooth-específico em `Atividade` (removendo rótulo `"Spooler/Socket"`), toast + aviso inline ao tentar imprimir sem impressora Bluetooth, ajuste de peso tipográfico (`800 → 700`), quebra em 2 linhas no nome de produtos, respiro em `<select>` e posição do badge na barra inferior. |
| `37fe773` | **Suítes E2E e Auditoria Visual:** atualização de `e2e/mobile-e2e.mjs` (navegação `/sales` via Mais + seleção automática da unidade) e criação de `e2e/mobile-redesign-visual.mjs`. |

---

## 2. Componentes Criados e Evoluídos

### Novos
- `src/ui/tokens.css`: paleta oficial Light (`#16815E`, `#192533`, `#F4F6F9`, `#FFFFFF`, `#E3E8EF`, `#64748B`) e Dark dedicado (`#0F1722`, `#182330`, `#1E2B3B`, `#2A3A4B`, `#F1F5F9`, `#94A3B8`, destaque `#34D399`), semânticas AA, raios `8–24px`, sombras discretas, `tabular-nums` e ocultação de `.bottom-nav`/`.fab`/foto de login sob `html.keyboard-open`.
- `src/ui/brand.tsx`: `PedeHubMark` (geometria vetorial exata de `apps/merchant-mobile/android/app/src/main/res/drawable/ic_pedehub_launcher.xml`) e `PedeHubLogo` (`PedeHub Gestor` + pill discreta `DEV` somente fora de produção).
- `src/ui/toast.tsx`: `ToastProvider` e `useToast()` (`aria-live="polite"`), posicionado acima da barra inferior respeitando safe areas.
- `src/ui/domain.tsx`: `ChannelBadge` (Cardápio digital, iFood, 99Food, WhatsApp, PDV, Manual — ícone + texto, sem depender apenas de cor), `HeroMetricCard` (`.hero`), `MetricCard`, `OrderProgressStepper` (fluxo real Entrega vs. Retirada), `SectionHeader`, `SettingsGroup`, `SettingsItem`.
- `src/ui/redesign-helpers.ts` (+ `redesign-helpers.test.ts`): formatação de data pt-BR, resolução de canal, cálculo de etapas do stepper, escala do gráfico `dailySeries`, barras proporcionais de pagamentos diretos e iniciais.
- `src/printing-logic.ts` (+ `printing.test.ts`): `isBluetoothPrinter`, `resolveTargetBluetoothPrinter`, `buildBluetoothOrderPrintPayload` e `filterBluetoothOnlyJobs`.

### Evoluídos
- `src/ui/kit.tsx` / `kit.css`: adicionados `useKeyboardOpen` (`@capacitor/keyboard@9.0.0` já presente no `package.json` + fallback `visualViewport`), `PageHeader`, `Button`, `IconButton`, `SearchInput`, `PasswordInput`, `StatusBadge`, `TabBar`, `SegmentedControl`, `FilterChip`, `BottomSheet` (`Sheet` com alça visual), `ConfirmationDialog`, `LoadingState`, `ErrorState` e `OfflineState`. Todos os exports legados preservados.

---

## 3. Separação Estrutural e Funcional da Impressão Desktop vs. Mobile

### O que foi removido do escopo mobile
- Consulta `GET /printing/agents` (`agentsQ`) e contagem de agentes desktop da loja.
- Seção `"Impressoras da unidade no Windows"` (`showWindowsPrinters`, `winPrintersAll`).
- Filtro `"Toda a unidade (inclui Windows)"` e badges `"Windows"` na fila.
- Textos e instruções referentes ao Print Agent Windows (em `printing-screen.tsx`, `OrderDetail` e `Account`).
- Rótulo `"Entregue ao dispositivo (Spooler/Socket)"` substituído por `"Enviado à impressora Bluetooth (sem confirmação mecânica de papel)"`.

### Garantias de isolamento e prevenção de duplicidade
- **Gateway exclusivo:** `bluetoothPrintGateway` (`src/printing.ts`) atende exclusivamente operações vinculadas a impressoras `bluetooth_classic`.
- **Sem fallback para Print Agent:** `resolveTargetBluetoothPrinter` retorna `null` quando existem apenas impressoras `windows_spooler`, `tcp_raw` ou `simulator`, ou quando a impressora Bluetooth está inativa. Em `OrderDetail`, tocar em `"Imprimir pedido"` sem impressora Bluetooth ativa exibe toast + alerta inline com botão `"Configurar Bluetooth"` → `/printing`.
- **Idempotência isolada:** `buildBluetoothOrderPrintPayload` gera `{ printerId: printer.id, idempotencyKey: 'mobile-bt-order-<orderId>-<printerId>' }`, impedindo colisão ou duplicidade acidental entre o Print Agent desktop e o Android.
- **Atividade estritamente Bluetooth:** `filterBluetoothOnlyJobs` oculta jobs de impressoras Windows/TCP/Simulador ou removidas.
- **Preservação integral do desktop/web:** `apps/print-agent`, `apps/merchant-web`, `apps/api` e `packages/contracts` não foram alterados (`@saas/print-agent`: `4/4` testes aprovados).

> **Diferenciação explícita:** todos os cenários de lógica, ausência de fallback, bloqueio de `/printing/agents`, filtragem de jobs Windows e build Android foram **validados de forma automatizada**. A **homologação com impressora Bluetooth física pareada** (incluindo reconexão real após Bluetooth desligado, permissão negada no SO e impressão simultânea Gestor Web + Gestor Android) permanece pendente em aparelho físico.

---

## 4. Critérios Financeiros Reais na Tela de Vendas

Sem alterar `apps/api` ou `packages/contracts`, a tela de **Vendas** diferencia explicitamente dois endpoints já existentes:

1. **Cartão principal (`Faturamento`), `Pedidos`, `Ticket médio` e gráfico `Por dia`:** origem `GET /api/orders/dashboard?period=today|7d|30d` (fuso da loja; `eligibleTotalCents` considera todos os pedidos não cancelados no período, pagos ou pendentes).
2. **Barras `Pagamentos diretos confirmados` (Pix / Cartão / Dinheiro):** origem `GET /api/payments?limit=1&offset=0&period=today|7d|30d`, consultado **somente** quando o usuário possui `Permissions.CASH_VIEW` e módulo `catalog` ativo. Refere-se exclusivamente a recebimentos diretos já pagos pela loja (exclui pendentes e pagamentos online de marketplaces). Quando o papel não possui `CASH_VIEW` (ou `/payments` não está disponível), é exibido o fallback `dashboard.financial` (`Recebido / Pendente / Estornado`) **nunca** sob rótulos de Pix/Cartão/Dinheiro.
3. **Quando `period === "today"`:** exibe `"Pedidos de hoje por etapa"` com contagens reais de `byStatus`, sem inventar séries históricas.

> **Observação de fuso/janela (limitação conhecida da API existente):** `/orders/dashboard` calcula `today`/`7d`/`30d` pelo fuso da loja, enquanto `/payments` usa o início do dia local do servidor (`today`) e janelas móveis de `7×24h`/`30×24h`. Essa diferença está sinalizada textualmente na legenda do cartão em Vendas; alinhar ambos no backend exigirá autorização específica em incremento futuro.

---

## 5. Divergências Justificadas em Relação às Referências Visuais

1. **Ativo fotográfico do Login (`src/assets/login-hero.jpg`, 26,55 kB):** o gerador de imagens (`gemini-nano-banana-3`) retornou erro transitório HTTP 503 de capacidade indisponível. Para preservar fidelidade visual, conformidade estrita com CSP (`img-src 'self'`) e funcionamento offline no Android, foi utilizado recorte limpo e otimizado da fotografia presente na própria prancha de referência enviada pelo proprietário. Caso desejado para distribuição comercial, basta substituir `apps/merchant-mobile/src/assets/login-hero.jpg` por foto licenciada equivalente.
2. **Sub-abas do Catálogo:** além das abas principais `Todos / Produtos / Combos / Pizzas`, foram preservados os chips superiores de acesso a `Categorias`, `Complementos`, `Etiquetas`, `Vitrines` e `Conversão` para não remover nenhuma funcionalidade existente.
3. **Ações rápidas no cabeçalho de Pedidos:** preservado o botão `Rota` (`DispatchDialog`) ao lado de `Histórico` para usuários com `Permissions.DELIVERIES_DISPATCH`.
4. **Badge `DEV`:** exibida discretamente no cabeçalho autenticado e rodapé do login apenas quando `VITE_APP_ENV !== "production"`; ocultada automaticamente em produção.
5. **Fallback de mapa em `FleetRadarMap`:** quando o provedor MapLibre não está configurado no ambiente local de teste ou quando falha o carregamento, exibe estado explícito `"Mapa temporariamente indisponível"` mantendo a lista operacional intacta. Quando há trajeto sem rota viária Geoapify, a linha tracejada é explicitamente identificada como `"Linha reta aproximada — não representa rota viária nem ETA"`.

---

## 6. Resultados de Testes, Builds e Validação Android

| Verificação | Comando | Resultado |
| --- | --- | --- |
| Testes unitários `@saas/merchant-mobile` | `pnpm.cmd --filter @saas/merchant-mobile test` | **78/78 aprovados** (68 existentes + 6 `redesign-helpers` + 4 `printing-logic`) |
| Regressão `@saas/print-agent` | `pnpm.cmd --filter @saas/print-agent test` | **4/4 aprovados** |
| Typecheck + Build produção mobile | `pnpm.cmd --filter @saas/merchant-mobile run build` | **Aprovado** (`tsc --noEmit && vite build`, 4,00 s) |
| E2E funcional existente | `node apps/merchant-mobile/e2e/mobile-e2e.mjs` | **Aprovado** (`E2E_MOBILE_PASS: 8 jornadas/viewports validados sem overflow horizontal`, incl. decodificação QR `jsQR` e filtro `99food` >30 ativos) |
| Auditoria visual, temas, RBAC e impressão | `node apps/merchant-mobile/e2e/mobile-redesign-visual.mjs` | **Aprovado** (`VISUAL_REDESIGN_PASS`: Light/Dark, 0 overflow em `320 / 360 / 390 / 412 / 430 / 768 / 844×390`, 0 `pageerror`, 0 chamadas `/printing/agents`, exclusão de jobs Windows, guarda sem impressora Bluetooth, `keyboard-open`, offline, RBAC restrito `kitchen`, loading/erro/vazio) |
| Empacotamento Capacitor + Gradle Android | `cap sync android` + `.\gradlew.bat testDevDebugUnitTest assembleDevDebug lintDevDebug` | **Aprovado** (`BUILD SUCCESSFUL in 1m 30s`; `lintDevDebug`: `0 errors, 24 warnings` pré-existentes de ícones/splash) |
| Higiene Git | `git diff --check` | A verificar antes do push |

---

## 7. Limitações, Riscos e Gates Pendentes

- **Homologação física Android:** validar em aparelho real o comportamento do teclado virtual (`@capacitor/keyboard`), safe areas/gesture bar, barra de status/navegação em Light/Dark, MapLibre com chave Geoapify aprovada e impressão Bluetooth ESC/POS física simultânea ao Gestor Web.
- **Substituição opcional da foto de login:** recomenda-se trocar `src/assets/login-hero.jpg` por foto licenciada própria antes de lançamento comercial, caso aplicável.
- **Code-splitting futuro:** o bundle Vite manteve chunk único de ~2,2 MB (596 kB gzip, incluindo `maplibre-gl`), com aviso informativo não bloqueante — otimizável em incremento próprio de performance.
- **Gates independentes pendentes:** revisão técnica e visual da Draft PR, CI do GitHub Actions, merge na `main`, build/publicação de APK DEV/PROD e homologação física pelo proprietário.

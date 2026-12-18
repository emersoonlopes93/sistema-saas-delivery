# MVP-21C — Autonomia Operacional Mobile

## 1. Baseline Utilizada

- **Repositório:** `emersoonlopes93/sistema-saas-delivery`
- **Branch base:** `main` (`54c2cfabc660f261132a63df75fb2d6e89ec4890`)
- **Git Tree base:** `8864d7863e8258e785b85b4908a720aea9ed8f33`
- **Branch de entrega:** `feat/mvp21c-mobile-operational-autonomy`
- **Supabase Self-Hosted DEV:** `71/71` migrations (preservado sem alterações)
- **Fora de escopo preservado:** PR #20 (fundação iFood), divergência `pedehub.vercel.app`, APK PR #90/PR #92, 15 worktrees preservadas.
- **Evidência de infraestrutura (consulta somente leitura na Vercel confirmada na revisão da PR #94):**
  - Alias: `pedehub.vercel.app` · Projeto: `sistema-saas-delivery` (`prj_pDtbOBzE7f5l9wdNrk7lUmnetA4e`)
  - Deployment associado: `dpl_2jUj2cP5DzkN15mHQbZAfPNWgy7C` · Estado: `READY` · Target Vercel: `production` (não confundir com confirmação de backend comercial PROD)
  - Branch: `main` · SHA associado: `e31e6fcda21ccd32ae1095e9cc1c9aca93d5d613` (MVP-18E, PR #87), enquanto a `main` oficial está em `54c2cfabc660f261132a63df75fb2d6e89ec4890`
  - Correspondência efetiva do domínio com o Merchant Web DEV permanecerá pendente de comprovação no gate de publicação e homologação.

---

## 2. Diagnóstico Objetivo

A inspeção das rotas do `apps/merchant-web` e `apps/merchant-mobile` identificou:

1. **Shell e Header (`merchant-admin-shell.tsx`):** Em larguras de 320 px a 379 px, o cabeçalho concentrava menu, seletores de empresa/loja, pílula operacional, sino, alternância de tema e menu de usuário com risco de compressão excessiva; havia também texto de carregamento com acentuação corrompida (`Abrindo p?gina?`).
2. **Onboarding (`onboarding/page.tsx`):** Layout já responsivo, porém sem preservação de rascunho em recarregamentos e sem redirecionamento automático quando o usuário já possui empresa ativa.
3. **PDV (`pos/page.tsx`):** Grade `lg:grid-cols-[1fr_420px]` empilhava o carrinho abaixo de todo o catálogo em celulares, exigindo rolagem longa após cada seleção; filtros de categoria e botões `-`/`+` precisavam de melhor ergonomia touch.
4. **Caixa e Pagamentos (`cash/page.tsx`, `payments/page.tsx`):** Modais já usavam padrão bottom-sheet, mas movimentações, histórico e listagem de pagamentos usavam apenas `<table>` com rolagem horizontal no celular.
5. **KDS (`kds/page.tsx`):** As 3 colunas (`Na fila`, `Em preparo`, `Prontos`) empilhavam verticalmente sem filtro rápido por etapa em telas pequenas.
6. **Áreas de Entrega (`area-map.tsx`):** Durante desenho/edição de polígonos no mapa por toque, faltava `touch-none` no contêiner e botão explícito de cancelamento para dispositivos sem tecla `Escape`.
7. **Gestor Android (`shell-screens.tsx`):** Faltavam atalhos organizados no menu `Mais` para os módulos avançados operados via Merchant Web responsivo (`/pos`, `/cash`, `/kds`, `/settings/team`, `/integrations`, `/support`).
8. **Governança:** Necessidade de incorporar a política permanente de ciclo de vida das worktrees ao `AGENTS.md`.

---

## 3. Alterações Implementadas por Módulo

### 3.1. `apps/merchant-web`
- **Shell e Autenticação (`merchant-admin-shell.tsx`, `login/page.tsx`, `signup/page.tsx`, `onboarding/page.tsx`):**
  - Header ajustado para `320px+` com alvos de toque `h-9/h-10`, ocultação visual apenas do texto da pílula abaixo de `380px` (mantendo `sr-only` e `aria-label`), `min-h-dvh` e `env(safe-area-inset-bottom)`.
  - Correção da mensagem `Abrindo página…`.
  - Onboarding com rascunho não sensível persistido em `sessionStorage` (`pedehub_onboarding_draft_v1`), verificação de tenant ativo para retomada segura e botões empilhados em telas pequenas.
- **PDV Responsivo (`pos/page.tsx`):**
  - Barra inferior fixa (`lg:hidden`) com contagem de itens, total efetivo e botão para abrir o carrinho/checkout em bottom sheet (`max-h-[92dvh]`).
  - Categorias com rolagem horizontal no celular e botões de quantidade ampliados (`h-9 w-9` no mobile).
  - Preservação integral dos cálculos autoritativos, cupons, cashback, recompensas, pizzas fracionadas e fluxo de impressão.
- **Caixa e Pagamentos (`cash/page.tsx`, `payments/page.tsx`):**
  - Visão dedicada em cartões (`md:hidden`) para movimentações de caixa, histórico de fechamentos e pagamentos, mantendo as tabelas originais em `md+`.
- **KDS (`kds/page.tsx`):**
  - Barra de abas mobile (`lg:hidden`) para alternar entre `Todas`, `Na fila`, `Em preparo` e `Prontos` mantendo as 3 colunas simultâneas no desktop/tablet largo.
- **Áreas de Entrega (`settings/delivery-areas/area-map.tsx`):**
  - Adicionado `touch-none` durante modo de desenho/edição, altura adaptativa (`h-[300px] sm:h-[380px]`) e botão explícito `Cancelar desenho`.

### 3.2. `apps/merchant-mobile`
- **Menu Mais (`shell-screens.tsx`, `ui-refinement.ts`, `ui-refinement.test.ts`):**
  - Nova seção `Painel Web (Recursos avançados)` com links HTTPS seguros (`buildMerchantWebUrl`/`tryBuildMerchantWebUrl`, origem configurável `VITE_MERCHANT_WEB_URL` validada por ambiente, allowlist estrita de caminhos e bloqueio de tokens/credenciais em URL) para PDV, Caixa e Pagamentos, KDS, Equipe e Permissões, Integrações e Ajuda e Suporte.
  - Transferência de contexto não secreto (`expectedTenantId`, `expectedStoreId`, `expectedUserId`) validada contra a sessão autenticada, vínculos e lojas autorizadas no `merchant-admin-shell.tsx` (`web-context-guard`), com preservação segura através do redirecionamento de login (`callback-redirect.ts`, `middleware.ts`, `login/page.tsx`) e bloqueio explícito em divergência de conta, empresa, unidade ou vínculo não autorizado (sem fallback silencioso).
  - Checagem `hasEntitledModule` fail-closed para atalhos dependentes de módulo (incluindo exigência de `catalog` para `/cash`) e mensagem compreensível quando `/entitlements` falhar ou estiver indisponível.

### 3.3. Correções Consolidadas R01–R06 e Residuais B01–B04 (Revisão da PR #94)
- **B01 (`scripts/mvp21a-mobile-e2e.cjs`):** Adicionada fixture realista de `/entitlements` (`activeModules: ["catalog", "orders", "pos", "kds", "integrations"]`) mantendo rejeição explícita para endpoints desconhecidos (`95` requisições, PASS); verificado também `scripts/mvp21b-mobile-real-api.cjs` (proxy direto para API real).
- **B02 (Contexto Android → Web + Entitlements):** Implementada passagem não secreta e validação autoritativa no `merchant-admin-shell.tsx` (`web-context-guard`), preservação segura em `middleware.ts`/`login/page.tsx`/`callback-redirect.ts` e comportamento fail-closed em `shell-screens.tsx`.
- **B03 (`apps/merchant-web/src/app/onboarding/page.tsx`):** Ciclo de vida corrigido com `authState` explícito (`checking`, `ready`, `error`, `redirecting`, `unauthenticated`), reset de `isLoading` e `completedRef` em troca de usuário/logout, tratamento de falha transitória em `/onboarding/user-tenants` com botão `Tentar novamente` (sem submissão com contexto indefinido e preservando minimização sem telefone/documento no `sessionStorage`).
- **B04 (`apps/merchant-web/src/app/settings/delivery-areas/area-map.tsx` e `page.tsx`):** Snapshot integral da geometria anterior (`polygon`, `radius`, `distance_band` ou ausência) restaurado no cancelamento tanto em modo `polygon` quanto em modo `select`, com botões separados `Concluir desenho`/`Concluir edição` e `Cancelar desenho`/`Descartar alterações`.
  - *Limitação de teste registrada:* o teste automatizado em `scripts/mvp21c-responsive-e2e.cjs` ignora a interação de desenho quando WebGL não está disponível no Chromium headless e não cobre todas as operações de alteração de vértices; a validação completa de desenho e edição de vértices permanece no checklist de homologação física.

### 3.4. Ajustes Finais da Revisão Incremental R3 (F01–F02)
- **F01 (`apps/merchant-web/src/components/merchant-admin-shell.tsx`):** Removida a limpeza prematura de URL e `expectedContext` em `confirmExpectedContextSwitch`. A guarda (`web-context-guard`) permanece ativa durante a troca de empresa/unidade e só é limpa pelo `useEffect` após confirmação autoritativa (`expectedContextResolution?.kind === 'matched'`), mantendo o bloqueio se a empresa/unidade perder autorização ou falhar durante a revalidação/troca.
- **F02 (`apps/merchant-web/src/app/onboarding/page.tsx` e `scripts/mvp21c-responsive-e2e.cjs`):** Adicionados `latestSignedInUserRef` e revalidação de identidade ao retomar foco/visibilidade (`focus`/`visibilitychange`, cobrindo troca de sessão em cookie `@supabase/ssr` entre abas) para detectar mudança de identidade inclusive durante a resolução inicial antes de `activeUserRef` ser preenchido. Suíte E2E ampliada com cenários determinísticos na mesma página montada (`F02-A` com `/onboarding/user-tenants` pendente para A durante login de B e liberação tardia da resposta de A; `F02-B` com troca durante `getUser()` inicial pendente antes de `activeUserRef`).

### 3.3. Governança
- **`AGENTS.md`:** Incorporada a seção `5. Política Permanente de Gerenciamento do Ciclo de Vida das Worktrees`.

---

## 4. Rotas Afetadas

- `/login`, `/signup`, `/onboarding`
- `/pos`, `/cash`, `/payments`, `/kds`
- `/settings/delivery-areas`
- Shell global do `merchant-web` (todas as rotas autenticadas)
- Tela `Mais` do `apps/merchant-mobile`

---

## 5. Decisões Arquiteturais e Reutilização

- Mantida a arquitetura única: mesma API NestJS, mesmos contratos (`@saas/contracts`), mesmas permissões (`@saas/permissions`), mesmo banco PostgreSQL/RLS e mesma fila autoritativa de impressão (`PrintActionButton`, `PrintServiceCoordinator`, `PrintAgentVault`).
- Nenhuma nova dependência, nenhum novo gateway de pagamento e nenhuma duplicação de motor de pedidos/PDV/KDS.

---

## 6. Impacto em Banco, API, Contratos e Migrations

- **Migrations criadas:** Nenhuma (`0` migrations; Self-Hosted DEV permanece em `71/71`).
- **API (`apps/api`):** Sem alterações.
- **Contratos (`packages/contracts`) e Permissões (`packages/permissions`):** Sem alterações.
- **Print Agent Windows (`apps/print-agent`):** Sem alterações.

---

## 7. Classificação das Evidências e Validação Local

| Camada | Estado | Escopo e Detalhes |
| --- | --- | --- |
| **Implementação realizada** | Concluída | `apps/merchant-web` (shell com guarda `web-context-guard` preservada até `matched`, login/middleware com preservação de contexto seguro, onboarding resiliente com minimização, reset por época e proteção contra troca antes de `activeUserRef`, `<dialog>` acessível no PDV, caixa, pagamentos, KDS, áreas de entrega com restauração de geometria no cancelamento), `apps/merchant-mobile` (inalterado no incremento F01–F02; Menu Mais fail-closed com contexto esperado não secreto e origem `VITE_MERCHANT_WEB_URL`), ícones PedeHub e `AGENTS.md` (política de worktrees). |
| **Teste unitário aprovado** | Aprovado | `pnpm.cmd --filter @saas/merchant-mobile test` (**68/68** testes, reutilizado sem alterações no `merchant-mobile`) e `node --experimental-strip-types --test apps/merchant-web/src/app/auth/callback/callback-redirect.test.ts` (**1/1**). Nota: `@saas/merchant-web` não possui suíte unitária separada no script `test` de `package.json`. |
| **Teste de layout aprovado** | Aprovado | `node scripts/mvp21c-responsive-e2e.cjs` (**15 rotas** com conteúdo/títulos reais renderizados: `coreRoutes` em `320, 360, 390, 412, 768, 1280` px em Light Mode; `settingsRoutes` em `320, 390` px em Light Mode; Dark Mode verificado especificamente em `/pos` a `360` px). |
| **Teste funcional com mock aprovado** | Aprovado | `node scripts/mvp21a-mobile-e2e.cjs` (**95** requisições, PASS reutilizado sem alterações mobile) e `node scripts/mvp21c-responsive-e2e.cjs` com sessão RS256 e API simulada: contexto Android→Web (coincidente, troca de unidade com escopo `x-tenant-id`/`x-store-id`, troca entre empresas, perda de autorização durante troca mantendo bloqueio do PDV, vínculo não autorizado e divergência de conta), onboarding (erro transitório 503 + retry, concorrência determinística `F02-A` e `F02-B` na mesma página montada com resposta tardia descartada e conclusão por B), PDV (`<dialog>` acessível com `Escape` e retry idempotente após HTTP 500), caixa (abertura e fechamento), KDS, equipe, suporte e áreas de entrega (limitado quando WebGL está indisponível). |
| **Teste integrado com backend real** | Não reexecutado neste incremento | Regras de negócio, API NestJS, contratos, RBAC, banco PostgreSQL (`71/71`) e motor de impressão não foram alterados; regressões de backend dos MVPs anteriores permanecem válidas no baseline. |
| **Teste físico pendente** | Pendente | Jornada ponta a ponta em aparelho celular real, entrega real de e-mail SMTP (cadastro/convite) e impressão térmica Bluetooth física a partir de venda originada no PDV responsivo. |
| **Homologação humana pendente** | Pendente | Aprovação do proprietário para C01–C14 em ambiente DEV após publicação. |

### Builds e Checks Adicionais Executados
- `node scripts/mvp21a-mobile-e2e.cjs` — **Aprovado** (`{"result":"PASS","requests":95}`).
- `pnpm.cmd --filter @saas/merchant-mobile test` — **Aprovado** (**68/68**).
- `node --experimental-strip-types --test apps/merchant-web/src/app/auth/callback/callback-redirect.test.ts` — **Aprovado** (**1/1**).
- `node scripts/mvp21c-responsive-e2e.cjs` — **Aprovado** (`widths=320,360,390,412,768,1280`, `routes=15`).
- `pnpm.cmd --filter @saas/merchant-mobile android:build` — **Reutilizado do R3** (nenhuma alteração em `apps/merchant-mobile`, contratos compartilhados ou dependências Android no incremento F01–F02; APK R3 preservado).
- `pnpm.cmd --filter @saas/merchant-web build` — **Aprovado** (`next build`, **69/69** rotas).
- `git diff --check` e `node scripts/check-env-docs.cjs` (`files=6 dynamic_accesses=0`) — **Aprovados**.

---

## 8. Artefato Android Oficialmente Homologado (DEV)

- **Arquivo DEV homologado (R3 — 14/14 aprovados):** `C:\Projetos\PedeHub-Artefatos\Android\MVP-21C\pedehub-gestor-dev-mvp21c-r3-candidato.apk`
- **Candidatos anteriores preservados separadamente:**
  - `C:\Projetos\PedeHub-Artefatos\Android\MVP-21C\pedehub-gestor-dev-mvp21c-r2-candidato.apk` (SHA-256 `0503C9E84878FC9DF18C8C15D5802ED48530B517529D63105BEF3718EC629E8C`)
  - `C:\Projetos\PedeHub-Artefatos\Android\MVP-21C\pedehub-gestor-dev-mvp21c-candidato.apk` (SHA-256 `F530730633F0A98BBB7EE826CFF7CBA40FAF6079AA51BDE9BFDBE9019017E79F`)
- **Estado:** **Homologado oficialmente em DEV pelo proprietário (C01–C14: 14/14)** (APKs homologados anteriores e APK da PR #92 preservados separadamente; APK original da PR #90 permanece não localizado).
- **Package ID / Versão:** `com.pedehub.gestor.dev` · `versionCode=1` · `versionName=0.1.0-dev`
- **Tamanho:** `7.147.084` bytes
- **SHA-256:** `FC562184841D15BE4C46DEBB0540786C66E1DB675A7D9BC0620B4F13963459A6`
- **Certificado DEV (SHA-256):** `d2a8729c9c55b7c004f3912e2b3230b1744d3deb33a9cd48022b27e4ecc6fd8f` (compatível com atualização sem desinstalar)
- **Assets verificados:** `build-info.json` (`{"environment":"dev","configured":true,"browserTest":false}`), presença dos parâmetros de contexto esperado (`expectedTenantId`) no bundle empacotado (`assets/index-*.js`) e novos ícones `ic_launcher`/`ic_launcher_round`/`ic_launcher_foreground` no Android e `apps/merchant-web/public/icons/*.png`.

---

## 9. Publicação DEV, Smoke Tests e Checklist de Homologação Humana

- [x] Commit consolidado na branch `feat/mvp21c-mobile-operational-autonomy` (`e79fd6a1e023a4182899361835abee4e480d7582`).
- [x] PR #94 convertida para Ready for Review e integrada via squash merge na `main` (`0a51728374f8d850a559926f99f7f2756118d087`, Git Tree idêntica `510108f4f8840b12bfb17ad055bff9ca93ac62b5`).
- [x] CI pós-merge na `main` aprovada (`50174215697` — `completed` / `success`).
- [x] Publicação DEV concluída na Vercel:
  - **Merchant Web (`prj_pDtbOBzE7f5l9wdNrk7lUmnetA4e`):** `https://pedehub.vercel.app` associado a `dpl_9MP2fbSrFcTHs8LoNWHidh35ropg` (deployment anterior `dpl_2jUj2cP5DzkN15mHQbZAfPNWgy7C` preservado para rollback). Smoke tests aprovados: `/login` (`200`, `supabase-dev.kigula.dpdns.org` e `api2.kigula.dpdns.org` no bundle), `/manifest.webmanifest` (`200`, `607` bytes), `/icons/icon-192.png` (`200`, `48.169` bytes), `/icons/icon-512.png` (`200`, `265.185` bytes), `/icons/apple-touch-icon.png` (`200`, `42.843` bytes), `api2.kigula.dpdns.org/api/health` (`200`) e `/api/health/ready` (`200`).
  - **Storefront (`prj_NjjeTdPLkQju6eIJfR6h3vo7JHXg`):** `https://cardapio-pedehub.vercel.app` (`/manifest.webmanifest` → `200`, deployment `GsG2MnbVr5EcWhhsbP3rUCLne9oX` em `0a51728`).
  - **Platform Admin (`prj_gYtPvyAPmwQKtkah7gYXSFDCzYRL`):** `https://pedehub-admin.vercel.app` (`/login` → `302` para `vercel.com/sso-api` com proteção Vercel SSO preservada, deployment `ABLb8pvSBBUpGVz99gsn6uLNwdjq` em `0a51728`).
- [x] **Resolução da divergência do domínio `pedehub.vercel.app`:** alias atualizado para `dpl_9MP2fbSrFcTHs8LoNWHidh35ropg` (`main@0a51728374f8d850a559926f99f7f2756118d087`), com novos ícones PWA e endpoints DEV confirmados.
- [x] **Homologação física e funcional completa aprovada pelo proprietário (14/14 cenários C01–C14):** incluindo confirmação real por e-mail SMTP, impressão Bluetooth integrada ao PDV, proteção de contexto entre empresas e unidades, RBAC, isolamento multi-tenant, jornada operacional completa pelo celular e os 4 cenários do editor geográfico:
  - [x] Desenhar um novo polígono e cancelar.
  - [x] Editar vértices de um polígono existente e descartar.
  - [x] Restaurar raio/faixa de distância anterior.
  - [x] Concluir uma edição e salvar explicitamente.
- [ ] Remoção de worktrees encerradas permanece bloqueada até autorização humana explícita.

---

## 10. Backlog Pós-Lançamento Comercial — Expansão Futura do Gestor Android

Itens registrados para evolução futura após o lançamento comercial (não bloqueiam o lançamento nem constituem pendência do MVP-21C):

- PDV integrado diretamente ao Gestor Android.
- KDS integrado diretamente ao Gestor Android.
- Caixa e pagamentos presenciais integrados ao aplicativo.
- Expansão gradual dos demais módulos atualmente acessados pelo Merchant Web.
- Respeito integral ao RBAC, entitlements, isolamento multi-tenant e escopo por unidade.
- Reutilização da API, contratos, regras de negócio e motor de impressão existentes, sem criar backend paralelo.

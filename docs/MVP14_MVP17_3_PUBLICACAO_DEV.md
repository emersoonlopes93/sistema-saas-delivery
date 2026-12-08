# Publicação Coordenada no DEV — MVP-14 (Print Agent Windows) e MVP-17.3 (Catálogo Unificado & UX de Pizzarias) (08/12/2026)

**Status:** **Integrado na `main`, migrado no Supabase Self-Hosted DEV (`60/60`), publicado nos 4 serviços oficiais e homologado em DEV (`21/21` critérios aprovados em 08/12/2026).**

> **Nota sobre SHA documental vs SHA publicado:** os serviços oficiais publicados (Dokploy API + 3 frontends Vercel) executam exatamente o código funcional do SHA consolidado **`abc9bc8309aff44b3e2fa58ccb56b0ddfb250a23`**. Este relatório e as atualizações documentais pós-publicação foram registrados em branch documental separada (`docs/mvp14-mvp17-3-dev-closeout`) para não disparar recompilações/deploys desnecessários.

---

## 1. Integração Git e CI Consolidada

- **Main oficial anterior:** `1ed0e1396e35b705262ab7237a2b6e7a92a65b85` (árvore `648624196eff7e2e7b906a2f67583d794caf7243`, MVP-17.2 / PR #66).
- **PR #67 (MVP-14 — Print Agent Windows):**
  - Branch: `feat/mvp14-print-agent-windows-distribution`
  - HEAD aprovado: `aaa3852ef22f52bdef944b9528e37e08ed214c70` (árvore `c587e627a597645eaf3a83d113693410472c62ed`, CI [`47958189109`](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47958189109))
  - Retirada de Draft e integrada por squash em `6f53801d2b437025dfd20529973fa8fb17e63ba9`.
- **PR #68 (MVP-17.3 — Catálogo Unificado, UX de Pizzarias e Correções de Homologação):**
  - Branch: `feat/mvp17.3-unified-catalog-pizza-ux`
  - HEAD original aprovado: `75c1ed141ef19c9e5b357c0d5a96de6ea496f0cf`
  - Atualizada com `main@6f53801d` → `2cf04493fb85b2185dba29741537c82101919fcb`
  - CI integrada pré-merge: [`47980647799`](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47980647799) (`build-and-test`: `success`, `print-agent-windows`: `success`)
  - Retirada de Draft e integrada por squash em **`abc9bc8309aff44b3e2fa58ccb56b0ddfb250a23`**
- **Árvore Git consolidada na `main`:** `1dafec62163301103ad4e91bf7b25fdbfc7b8c28`
- **CI consolidada da `main`:** [`47983176767`](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47983176767) (`build-and-test`: `success`, `print-agent-windows`: `success`)
- **Worktrees preservadas:** `C:\Projetos\Sistema-SaaS`, `C:\Projetos\Sistema-SaaS-MVP17D1_1`, `C:\Projetos\Sistema-SaaS-MVP17.2`, `C:\Projetos\Sistema-SaaS-MVP17.3` e `C:\Projetos\Sistema-SaaS-PrintAgent`.

---

## 2. Acesso SSH, Backup Pré-Migration e Migrations (Self-Hosted DEV)

- **Identidade do ambiente:** Supabase Self-Hosted DEV (`https://supabase-dev.kigula.dpdns.org`), servidor `dokploy.kigula.dpdns.org` (`cp-net`), container `projeto-saas-delivery-dev-supabase-swbhsd-db-1` (`supabase/postgres:17.6.1.136`, `PostgreSQL 17.6 on aarch64-unknown-linux-gnu`).
- **Acesso SSH restaurado:** `BatchMode=yes` e `StrictHostKeyChecking=yes` com chave autorizada carregada no SSH Agent do Windows (`C:\Users\emers\.ssh\pedehub_dev` + `C:\Users\emers\.ssh\pedehub_known_hosts`).
- **Backup lógico pré-migration (`pedehub-infra-dev01-backup.service`):**
  - Arquivo R2: `infra-dev01_20261208T040105Z.tar.gz.gpg`
  - Tamanho: `4.735.034` bytes
  - SHA-256: `4ee7a167a860e31b1176857210af79b2f3a57448a60c7c891989c096e711668c`
  - Status: `verified` (`2026-12-08T04:01:07.276184+00:00`, prefixo `pedehub/supabase-dev/`)
- **Migrations aplicadas transacionalmente (`58 → 60`):**
  1. `20261206180000_mvp14_print_agent_api_base_url.sql` (`992` bytes LF, SHA-256 `3effbdda5080890f347283272dba05892bd53c1d61d26bcdcefb8e6bf6333a3f`, blob Git `8de24d8e9c9d9af1cf84f4caf656da8e69856cf4`) — aplicada após `20261206215855_mvp17_2_fractional_pizzas.sql` sem renomeação ou edição artificial de histórico (`58 → 59`).
  2. `20261207064000_mvp17_3_unified_catalog_pizza_ux.sql` (`40.629` bytes LF, SHA-256 `160cddabef6d7e9585c82b4e0f7bde656c77cebca4415a549fa233ae22670ffd`, blob Git `62281a0738231f998153424d091ff3bf146df0bc`) — (`59 → 60`).
- **PostgREST & Gate:** `NOTIFY pgrst, 'reload schema'` executado; `node scripts/migration-gate.cjs --target=self-hosted-dev --json` retornou `totalLocal: 60`, `totalApplied: 60`, `isSynchronized: true`, `pendingCount: 0`, `untrackedCount: 0`.
- **Verificações pós-migration:** `platform_settings.print_agent_api_base_url` (`NOT NULL`, default `'https://api2.kigula.dpdns.org'`, RLS `t`), `catalog_categories.default_product_kind` (`NOT NULL`, default `'simple'`), e as 4 RPCs (`catalog_categories_overview`, `catalog_unified_search`, `pizza_public_menu`, `pizza_validate_definition`) com `SECURITY DEFINER` (`t`) e `search_path=""`.

---

## 3. Deploy Coordenado (Dokploy + Vercel)

- **Controle de promoção automática:**
  - Dokploy `backend API` (`76gZMzgNE91jL716Qo9hk`) mantinha `autoDeploy: false`.
  - Nos três projetos Vercel (`sistema-saas-delivery`, `sistema-saas-delivery-storefront` e `pedehub-platform-admin`), o **ChatGPT** desabilitou temporariamente `autoAssignCustomDomains: false` antes do primeiro merge, preservando os deployments anteriores (`1ed0e139`) nos domínios oficiais durante a janela de migrations e deploy da API.
  - Após a conclusão da API saudável, o **ChatGPT** promoveu diretamente os três deployments consolidados e solicitou a restauração `autoAssignCustomDomains: true` (aceita pela API da Vercel; confirmação visual recomendada ao proprietário).

| Serviço | Plataforma | Identificação | Deployment ID | SHA publicado | URL oficial DEV | Estado |
| --- | --- | --- | --- | --- | --- | --- |
| **Backend API** | Dokploy | `76gZMzgNE91jL716Qo9hk` | `8T-q46ECeHLkq5pXvJgd6` | `abc9bc83` | https://api2.kigula.dpdns.org | `done` / `healthy` |
| **Merchant Web** | Vercel | `prj_pDtbOBzE7f5l9wdNrk7lUmnetA4e` | `dpl_6omc6KjeQtR4Ntyh6oBk6JKwpH6K` | `abc9bc83` | https://pedehub.vercel.app | `READY` |
| **Storefront** | Vercel | `prj_NjjeTdPLkQju6eIJfR6h3vo7JHXg` | `dpl_An6e2xnB878Yc5eSuPuBLfAEvw5L` | `abc9bc83` | https://cardapio-pedehub.vercel.app | `READY` |
| **Platform Admin** | Vercel | `prj_gYtPvyAPmwQKtkah7gYXSFDCzYRL` | `dpl_Ap713HYv3YQtzQYeS4KQmhsT7QrE` | `abc9bc83` | https://pedehub-admin.vercel.app | `READY` |

---

## 4. Smoke Tests Publicados e Print Agent

- **Validado automaticamente no ambiente publicado:**
  - `GET https://api2.kigula.dpdns.org/api/health/live` → `200` (`{"status":"ok"}`)
  - `GET https://api2.kigula.dpdns.org/api/health/ready` → `200` (`{"status":"ready","checks":{"config":"ok","database":"ok","shuttingDown":false}}`)
  - `GET https://api2.kigula.dpdns.org/api/print-agent/config` → `200` (`{"apiBaseUrl":"https://api2.kigula.dpdns.org"}`, sem segredos)
  - `POST https://api2.kigula.dpdns.org/api/print-agent/heartbeat` (sem token) → `401` (`PrintAgentGuard` ativo)
  - `GET https://api2.kigula.dpdns.org/api/public/menu/xeque-mate/xeque-mate` → `200` (`store=Xeque mate`, `categories=2`, `products=3`, `pizzas=1`)
  - Playwright em `https://cardapio-pedehub.vercel.app/menu/xeque-mate/xeque-mate`: renderização ok, `0` erros de página, `0` chamadas para `supabase.co`, sem overflow horizontal em `390px`.
  - Playwright em `https://pedehub.vercel.app/login`: carregamento da casca autenticada com `0` erros de página e `0` chamadas para `supabase.co`.
  - `https://pedehub-admin.vercel.app/login`: proteção Vercel SSO preservada (`0` erros de página).
- **Print Agent Windows (preservado sem regeneração desnecessária):**
  - Caminho local: `C:\Users\emers\Documents\PedeHub-Print-Agent\PedeHub-Print-Agent-Setup.exe` (`v0.1.0`, `28.61 MB`, SHA-256 `42850B06F0015178D1E2EFA2513730D61A630C6AA29C69154235B2EBA01518FC`).
  - Homologação Windows anterior de `15/15` critérios aprovada na versão `caa69fb` (com correções residuais posteriores em `1d3a78b`).
- **Cenários dependentes de homologação humana autenticada / física:**
  - Sessão autenticada no Merchant Web (`/catalog/products`, editor de pizzas em 4 abas, sabores pausados, complementos inline, PDV, Gestor de Pedidos, KDS) e Platform Admin (`/settings`), configurador interativo no Storefront, atualização preservando pareamento com o instalador final, heartbeat autenticado e impressão física conjunta na POS-58 permanecem para homologação humana do proprietário.

---

## 5. Trello, Limites, Preservação e Próximos Passos

- **Trello sincronizado pelo ChatGPT (quadro oficial https://trello.com/b/ZFza4VJC/):**
  - Cartão **MVP-14** (https://trello.com/c/bW5aLPyK/): atualizado com integração da PR #67 (`main@abc9bc83`), migration `20261206180000` aplicada (`60/60`), API/Platform Admin publicados, homologação Windows `15/15` preservada em `caa69fb` (ajustes em `1d3a78b`) e pendência de homologação conjunta + assinatura comercial/80 mm futuras.
  - Cartão **MVP-17.3** (https://trello.com/c/Ig5mUQLW/): atualizado com integração da PR #68 (`main@abc9bc83`), CI `47983176767` verde, migration `20261207064000` aplicada (`60/60`), API e 3 frontends publicados, smokes públicos aprovados e pendência de homologação humana conjunta antes do **MVP-21A**.
- **Preservado integralmente:** nenhuma limpeza remota, nenhuma alteração de credenciais, nenhuma operação em PROD, nenhuma ativação financeira (`ONLINE_PIX_CHECKOUT_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`, workers desligados), nenhuma migration adicional e nenhum descarte de worktrees.
- **Próximo passo:** homologação comercial conjunta pelo proprietário, seguida pelo início planejado do **MVP-21A — Aplicativo Android do Gestor de Pedidos**.

---

## 6. Homologação Comercial Conjunta Aprovada (21/21 — 08/12/2026)

Em **08/12/2026**, o proprietário concluiu a homologação comercial conjunta do **MVP-14** e **MVP-17.3** no ambiente oficial DEV, sobre o SHA funcional `abc9bc8309aff44b3e2fa58ccb56b0ddfb250a23`, com **21/21 critérios aprovados, sem observações**:

- **Vercel — 1/1:** promoção automática restaurada nos três projetos, confirmada visualmente.
- **Print Agent Windows — 3/3:** instalador final atualizado sem perder o pareamento; indicador verde e estabelecimento/unidade corretos; reinicialização e reconexão automática funcionando.
- **Catálogo administrativo — 6/6:** catálogo unificado e filtros por categoria; cadastro e edição de produtos simples e combos; editor de pizzas em quatro abas; biblioteca de sabores e matriz de preços; salvamento e publicação com sabores pausados; complementos inline sem duplicações.
- **Storefront e PDV — 6/6:** configurador visual de pizzas sem `<select>`; preview SVG e divisão de sabores; cálculo proporcional de preços; busca e seleção de sabores/bordas; adição ao carrinho e finalização no Storefront; lançamento no PDV.
- **Gestor, KDS e Impressão POS-58 — 5/5:** recebimento e avanço de pedidos no Gestor; exibição no KDS; impressão térmica automática na impressora POS-58; layout e legibilidade dos cupons (incluindo sabores e observações); ausência de erros bloqueantes no fluxo completo.

**Classificação final em DEV:** **Estágio 7 — Homologada** para MVP-14 e MVP-17.3 (no escopo validado).
**Próximo passo planejado:** **MVP-21A**.
**Pendências futuras de PROD / escala comercial (não bloqueantes para o MVP-21A):** assinatura digital comercial do instalador Windows, testes em PCs Windows limpos de terceiros, validação física em impressora térmica 80 mm, promoção independente para PROD e ativação comercial/financeira.

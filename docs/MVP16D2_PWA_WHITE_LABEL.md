# MVP-16D.2 — Correção PWA White-label (Ícone, Manifest e Cache por Loja)

> **Estado:** **Implementado, corrigido (revisão P1/P2) e validado localmente** na branch `fix/mvp16d2-pwa-white-label` (worktree isolada `C:\Projetos\Sistema-SaaS-MVP16D2`, baseline `main@e504e6b006bf7ea44df8122ad09623cf8701654a`, Draft PR `#76`). Aguarda revisão independente, gate de configuração na Vercel, merge, publicação e homologação física em Android/iOS pelo proprietário.

---

## 1. Diagnóstico e Causa Raiz

### Comportamento observado (somente leitura no ambiente publicado)
- Consulta em `https://cardapio-pedehub.vercel.app/menu/kigula-delivery/kigula-delivery` e `https://api2.kigula.dpdns.org/api/public/menu/kigula-delivery/kigula-delivery/branding` confirmou que o HTML da rota `/menu/[tenantSlug]/[storeSlug]` já emitia `<link rel="manifest">`, `<link rel="icon">` e `<link rel="apple-touch-icon">` específicos da loja, e que `kigula-delivery/kigula-delivery` não possuía logo/ícone cadastrado (`hasCustomBranding: false`).
- Porém, a auditoria do fluxo no `apps/storefront` revelou **causas reais** que faziam lojas **com** branding personalizado receberem o ícone genérico do PedeHub ou versão desatualizada/distorcida ao instalar o PWA:

1. **Bloqueio silencioso da origem do Storage em produção (`apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/pwa-icon/[kind]/route.ts`):**
   - `resolveAllowedStorageOrigins()` exigia em produção (`NODE_ENV === 'production'`) que a URL retornada pela API coincidisse apenas com `NEXT_PUBLIC_SUPABASE_URL`.
   - Após `INFRA-DEV-01` (Self-Hosted Supabase), quando `NEXT_PUBLIC_SUPABASE_URL` está ausente na Vercel ou aponta para outra instância (ex.: Cloud vs Self-Hosted), `isAuthorizedBrandingAssetUrl()` retornava `false` silenciosamente e entregava `/public/icons/icon-*.png`.
2. **Ausência de fallback entre `pwaIconUrls` e `appIconUrl`/`logoUrl`:**
   - Se a variante pré-gerada (`pwaIconUrls[kind]`) falhasse no fetch, a rota caía direto no ícone padrão do PedeHub em vez de tentar `appIconUrl` ou `logoUrl`.
3. **Dupla margem em `maskable` e `apple` pré-gerados:**
   - Quando `pwaIconUrls.maskable` (512×512) ou `pwaIconUrls.apple` (180×180) já vinham pré-gerados pelo backend com área segura e fundo, `renderExactPngIcon()` aplicava o padding novamente.
4. **Versionamento e cache do `manifest.webmanifest`:**
   - `<link rel="manifest">` em `page.tsx` não possuía `?v=<updatedAt>`, e `manifest.webmanifest/route.ts` respondia com `Cache-Control: public, max-age=300`, mantendo manifest e ícones antigos em cache após atualização de branding.
   - Além disso, `page.tsx` declarava `type: branding.appIconMime || 'image/png'` nos metadados de ícone, embora `/pwa-icon/*` sempre entregue `image/png`.
5. **Variável `STOREFRONT_INTERNAL_API_URL` ignorada no SSR:**
   - `resolveStorefrontApiBase()` em `apps/storefront/src/lib/storefront-ssr.ts` lia apenas `NEXT_PUBLIC_API_URL`.

---

## 2. Correções Implementadas (Escopo `apps/storefront` + CI)

Nenhuma alteração foi feita em `packages/contracts`, `apps/api`, migrations ou na branch da PR #75.

- **`apps/storefront/src/lib/pwa-branding.ts`:**
  - **Allowlist estrita de origens (sem bypass):** `isAuthorizedBrandingAssetUrl()` exige explicitamente `allowedOrigins.size > 0 && allowedOrigins.has(u.origin)` (construída a partir de `NEXT_PUBLIC_SUPABASE_URL` e `STOREFRONT_BRANDING_STORAGE_ORIGIN`; em não-produção inclui também `STOREFRONT_INTERNAL_API_URL`/`NEXT_PUBLIC_API_URL`). `SUPABASE_URL` não é aceito no Storefront.
  - **Proteções SSRF e de isolamento:** exige `https:` e host não privado/loopback em produção, rejeita credenciais na URL, valida o caminho estrito `/storage/v1/object/public/store-branding/<tenantUuid>/<storeUuid>/(logo|app_icon|pwa)/<arquivo>` e compara **exatamente o segmento da loja** (`match[2] === expectedStoreId`, rejeitando `expectedStoreId` ausente/inválido ou UUID no segmento de tenant).
  - Centraliza `resolveBrandingVersionParam`, `buildStoreBasePath` e `resolveBrandingIconCandidates` (`pwaIconUrls[kind]` → `appIconUrl` → `logoUrl`).
- **`apps/storefront/src/lib/storefront-ssr.ts`:**
  - `resolveStorefrontApiBase()` prioriza `STOREFRONT_INTERNAL_API_URL` antes de `NEXT_PUBLIC_API_URL`.
  - `fetchStoreIdentitySSR()` valida `UUID_RE` em `store.id` no endpoint `/branding` e valida correspondência de `tenantSlug`/`slug` quando presentes; no endpoint legado `/public/menu/:t/:s`, recupera a identidade apenas quando os slugs coincidem, mantendo `store.id = ''` caso não seja um UUID válido.
- **`apps/storefront/src/lib/pwa-icon-service.ts` e `apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/pwa-icon/[kind]/route.ts`:**
  - Exige identidade verificada (`resolvedFromApi && UUID_RE.test(identity.store.id)` e slugs compatíveis) antes de buscar qualquer asset externo; caso não comprovada, não busca imagem externa e devolve fallback temporário com `Cache-Control: no-store`.
  - Distingue ausência legítima de branding (`hasVerifiedIdentity && candidates.length === 0` → `public, max-age=0, must-revalidate`) de falhas transitórias (`no-store`).
  - Mantém fallback encadeado entre variantes e evita duplo padding em `maskable`/`apple` pré-gerados com dimensões exatas.
- **`apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/page.tsx` e `manifest.webmanifest/route.ts`:**
  - `<link rel="manifest">` versionado (`?v=`), ícone `512x512` e `type: 'image/png'`; `Cache-Control: public, max-age=0, must-revalidate` (ou `no-store` quando `resolvedFromApi === false`).
- **`.github/workflows/ci.yml`:**
  - Integra os testes unitários/rota (`pwa-branding.test.ts`, `pwa-icon-route.test.ts`, `operating-status.test.ts`) e o E2E `scripts/mvp16d2-pwa-whitelabel-e2e.cjs` na CI existente.

---

## 3. Configuração Obrigatória de Ambiente (Gate Independente na Vercel)

Para que o proxy `/menu/[tenantSlug]/[storeSlug]/pwa-icon/[kind]` autorize e busque os ícones personalizados em produção (`NODE_ENV=production`):

- **`NEXT_PUBLIC_SUPABASE_URL`:** origem pública HTTPS do projeto Supabase ativo (ex.: `https://<projeto-supabase>`).
- **`STOREFRONT_BRANDING_STORAGE_ORIGIN` (server-only, opcional; obrigatória se o Storage divergir de `NEXT_PUBLIC_SUPABASE_URL`):** origem HTTPS explícita (ou lista separada por vírgula) do Supabase Storage onde ficam os objetos de `store-branding` (ex.: instância Self-Hosted `INFRA-DEV-01` quando `NEXT_PUBLIC_SUPABASE_URL` ainda aponta para Cloud).
- **Comportamento quando ausentes ou divergentes (fail-closed):** se nenhuma origem autorizada corresponder à URL retornada pela API (ou se ambas estiverem vazias), `/pwa-icon/*` bloqueia a busca externa e devolve o ícone padrão com `Cache-Control: no-store` (sem vazar SSRF e sem cachear fallback transitório).
- **Ação necessária no deploy (Gate independente):** validar na Vercel (`apps/storefront`) se `NEXT_PUBLIC_SUPABASE_URL` ou `STOREFRONT_BRANDING_STORAGE_ORIGIN` corresponde à origem HTTPS real do Storage usado pela `apps/api` antes de promover a produção.

---

## 4. Testes Automatizados vs. Homologação Física

### Testes Automatizados
- `apps/storefront/src/lib/pwa-branding.test.ts`:
  - Testa explicitamente `NODE_ENV=production`: allowlist ausente, origem conhecida vs desconhecida, Self-Hosted autorizado via `STOREFRONT_BRANDING_STORAGE_ORIGIN` com `NEXT_PUBLIC_SUPABASE_URL` Cloud divergente, bloqueio de HTTP/loopback/credenciais, rejeição de `store.id` ausente e rejeição de UUID da loja no segmento de tenant.
- `apps/storefront/src/lib/pwa-icon-route.test.ts`:
  - Multi-loja com `sharp` real (`loja-alfa/matriz`, `loja-beta/filial-2`, `sem-marca/unidade-1`), troca/atualização de branding com preservação de dimensões, identidade sem `store.id` (legado → sem fetch ao Storage + `no-store`), resposta com slug de outra unidade (`no-store`), falha do ícone pré-gerado seguida de sucesso via `appIconUrl` e falha transitória da API/Storage (`no-store`).
- `scripts/mvp16d2-pwa-whitelabel-e2e.cjs`:
  - Sobe o servidor compilado do `apps/storefront` (`next start`), valida HTML SSR (`<link rel="manifest">`, `<link rel="icon">`, `<link rel="apple-touch-icon">`), `manifest.webmanifest` por loja (`id`, `name`, `short_name`, `start_url`, `scope`, `Cache-Control`), fallback padrão e invalidação `?v=` após update de branding.

### Homologação Física (pendente — a ser executada pelo proprietário após publicação e validação de env na Vercel)
1. **Android (Chrome):** instalar 2 lojas com ícones distintos, confirmar ícones/nomes independentes na tela inicial, atualizar ícone no painel e confirmar atualização, e validar fallback em loja sem ícone próprio.
2. **iOS (Safari):** "Adicionar à Tela de Início" e confirmar `apple-touch-icon` 180×180 personalizado e nome curto da loja.
3. **Regressão funcional:** navegar no cardápio, adicionar ao carrinho e concluir pedido no checkout sem regressão.

---

## 5. Snippets Preparados para Reconciliação Pós-Merge

> Para evitar conflitos com a PR #75, `STATUS_DO_PROJETO.md`, `docs/ROADMAP.md` e `docs/MATRIZ_FUNCIONALIDADES.md` não foram alterados nesta branch.

### `STATUS_DO_PROJETO.md`
```markdown
> **11/12/2026 — MVP-16D.2 (PWA White-label) implementado localmente (`fix/mvp16d2-pwa-white-label`):** corrigido o fluxo de manifest e ícones PWA no `apps/storefront` com allowlist estrita de origens (`NEXT_PUBLIC_SUPABASE_URL` e `STOREFRONT_BRANDING_STORAGE_ORIGIN`, fail-closed), validação obrigatória de `store.id`/slugs e segmento exato no Storage, fallback encadeado (`pwaIconUrls` → `appIconUrl` → `logoUrl`), remoção de duplo padding em `maskable`/`apple` pré-gerados, versionamento `?v=` no link do manifest com `must-revalidate` (`no-store` em falhas transitórias) e suporte a `STOREFRONT_INTERNAL_API_URL` no SSR. Validado com build completo, testes unitários/rota, E2E multi-loja (`scripts/mvp16d2-pwa-whitelabel-e2e.cjs`) e integração na CI. Aguarda revisão, validação de origem Storage na Vercel, publicação e homologação física Android/iOS. Ver [docs/MVP16D2_PWA_WHITE_LABEL.md](docs/MVP16D2_PWA_WHITE_LABEL.md).
```

### `docs/ROADMAP.md` / `docs/MATRIZ_FUNCIONALIDADES.md`
- Atualizar o item **PWA White-label por loja (manifest e ícones dinâmicos)** registrando a correção **MVP-16D.2** (autonomia completa pelo celular sem duplicação administrativa nativa obrigatória; validação automatizada multi-loja concluída e integrada à CI, homologação física Android/iOS pendente pós-deploy).

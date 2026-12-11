# MVP-16D.2 — Correção PWA White-label (Ícone, Manifest e Cache por Loja)

> **Estado:** **Implementado e validado localmente** na branch `fix/mvp16d2-pwa-white-label` (worktree isolada `C:\Projetos\Sistema-SaaS-MVP16D2`, baseline `main@e504e6b006bf7ea44df8122ad09623cf8701654a`). Aguarda revisão independente, merge, publicação e homologação física em Android/iOS pelo proprietário.

---

## 1. Diagnóstico e Causa Raiz

### Comportamento observado (somente leitura no ambiente publicado)
- Consulta em `https://cardapio-pedehub.vercel.app/menu/kigula-delivery/kigula-delivery` e `https://api2.kigula.dpdns.org/api/public/menu/kigula-delivery/kigula-delivery/branding` confirmou que o HTML da rota `/menu/[tenantSlug]/[storeSlug]` já emitia `<link rel="manifest">`, `<link rel="icon">` e `<link rel="apple-touch-icon">` específicos da loja, e que `kigula-delivery/kigula-delivery` estava sem logo/ícone configurado (`hasCustomBranding: false`).
- Porém, a auditoria do fluxo no `apps/storefront` revelou **causas reais** que faziam lojas **com** branding personalizado receberem o ícone genérico do PedeHub ou versão desatualizada/distorcida ao instalar o PWA:

1. **Bloqueio silencioso da origem do Storage em produção (`apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/pwa-icon/[kind]/route.ts`):**
   - `resolveAllowedStorageOrigins()` exigia em produção (`NODE_ENV === 'production'`) que a URL retornada pela API coincidisse estritamente com `NEXT_PUBLIC_SUPABASE_URL`.
   - Em `docs/AMBIENTE_E_VARIAVEIS.md`, `NEXT_PUBLIC_SUPABASE_URL` no `storefront` é marcada como *opcional/recomendada*, e após a migração `INFRA-DEV-01` (Self-Hosted Supabase), quando `NEXT_PUBLIC_SUPABASE_URL` está ausente na Vercel ou aponta para outra instância (ex.: Cloud vs Self-Hosted), `isAuthorizedBrandingAssetUrl()` retornava `false` silenciosamente e entregava `/public/icons/icon-*.png` (ícone padrão do PedeHub).
2. **Ausência de fallback entre `pwaIconUrls` e `appIconUrl`/`logoUrl`:**
   - Se a variante pré-gerada (`pwaIconUrls[kind]`) falhasse no fetch, a rota caía direto no ícone padrão do PedeHub em vez de tentar `appIconUrl` ou `logoUrl`.
3. **Dupla margem em ícones `maskable` e `apple` pré-gerados:**
   - Quando `pwaIconUrls.maskable` (512×512) ou `pwaIconUrls.apple` (180×180) já vinham pré-gerados pelo backend com área segura e fundo, `renderExactPngIcon()` aplicava o padding novamente.
4. **Versionamento e cache do `manifest.webmanifest`:**
   - `<link rel="manifest">` em `page.tsx` não incluía `?v=<updatedAt>`, e `manifest.webmanifest/route.ts` respondia com `Cache-Control: public, max-age=300`, mantendo manifest e ícones antigos em cache após atualização de branding.
   - Além disso, `page.tsx` declarava `type: branding.appIconMime || 'image/png'` nos metadados de ícone, embora `/pwa-icon/*` sempre entregue `image/png`.
5. **Variável `STOREFRONT_INTERNAL_API_URL` ignorada no SSR:**
   - `resolveStorefrontApiBase()` em `apps/storefront/src/lib/storefront-ssr.ts` lia apenas `NEXT_PUBLIC_API_URL`, ignorando `STOREFRONT_INTERNAL_API_URL`.

---

## 2. Correções Implementadas (Escopo `apps/storefront`)

Nenhuma alteração foi feita em `packages/contracts`, `apps/api`, migrations ou na branch da PR #75.

- **`apps/storefront/src/lib/pwa-branding.ts` (novo):**
  - Centraliza `resolveBrandingVersionParam`, `buildStoreBasePath`, `resolveBrandingIconCandidates` (`pwaIconUrls[kind]` → `appIconUrl` → `logoUrl`) e `isAuthorizedBrandingAssetUrl`.
  - Preserva todas as proteções SSRF e de isolamento: exige `https:` e host público não privado/loopback em produção, rejeita credenciais na URL, valida o caminho estrito `/storage/v1/object/public/store-branding/<tenantUuid>/<storeUuid>/(logo|app_icon|pwa)/<arquivo>` e exige correspondência com `store.id`. Passa a aceitar URLs retornadas diretamente pela API confiável (`trustedFromApi: true`) mesmo quando `NEXT_PUBLIC_SUPABASE_URL` na Vercel está ausente ou diverge do Supabase Self-Hosted.
- **`apps/storefront/src/lib/pwa-icon-service.ts` (novo) e `apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/pwa-icon/[kind]/route.ts`:**
  - Tenta a cadeia ordenada de candidatos antes do fallback estático; evita duplo padding em `maskable`/`apple` pré-gerados com dimensões exatas; ajusta `Cache-Control` (`no-store` em falha transitória, `must-revalidate` em fallback legítimo ou resposta versionada).
- **`apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/page.tsx`:**
  - Inclui `?v=` no `<link rel="manifest">`, adiciona ícone `512x512` nos metadados e fixa `type: 'image/png'` coerente com o endpoint `/pwa-icon/*`.
- **`apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/manifest.webmanifest/route.ts`:**
  - Atualiza `Cache-Control` para `public, max-age=0, must-revalidate` (ou `no-store` quando a API estiver indisponível) e usa `resolveBrandingVersionParam` para invalidar ícones após troca de branding.
- **`apps/storefront/src/lib/storefront-ssr.ts`:**
  - `resolveStorefrontApiBase()` passa a priorizar `STOREFRONT_INTERNAL_API_URL` antes de `NEXT_PUBLIC_API_URL`.

---

## 3. Testes Automatizados vs. Homologação Física

### Testes Automatizados (executados localmente com mocks de API/Storage)
- `apps/storefront/src/lib/pwa-branding.test.ts`:
  - Valida autorização de URLs Self-Hosted retornadas pela API confiável mesmo com `NEXT_PUBLIC_SUPABASE_URL` ausente/divergente.
  - Valida bloqueio em produção de `http:`, IPs privados/loopback (`127.0.0.1`, `10.x`), buckets incorretos e `storeId` de outra loja.
  - Valida geração de versão (`updatedAt` ou hash determinístico dos ícones) e ordenação de candidatos.
- `apps/storefront/src/lib/pwa-icon-route.test.ts`:
  - Exercita `resolvePwaIconPayload` com `sharp` real para 2 lojas com identidades distintas (`loja-alfa/matriz` e `loja-beta/filial-2`) + 1 loja sem branding (`sem-marca/unidade-1`).
  - Comprova PNGs válidos (`192x192`, `512x512`, `512x512` maskable, `180x180` apple), `Content-Type: image/png`, hashes distintos entre lojas e contra o fallback padrão, fallback correto para loja sem ícone e invalidação após atualização de branding.
- `scripts/mvp16d2-pwa-whitelabel-e2e.cjs`:
  - Sobe o servidor compilado do `apps/storefront` (`next start`) com 2 lojas customizadas e 1 loja sem branding, validando HTML SSR (`<link rel="manifest">`, `<link rel="icon">`, `<link rel="apple-touch-icon">`), `manifest.webmanifest` (`id`, `name`, `short_name`, `start_url`, `scope`, `Cache-Control`), fallback padrão e invalidação de `?v=` após update de branding.

### Homologação Física (pendente — a ser executada pelo proprietário após publicação)
1. **Android (Chrome):**
   - Acessar `/menu/<tenant>/<store>` de uma loja com `app_icon` ou `logo` configurado.
   - Instalar o app ("Adicionar à tela inicial" / "Instalar app") e confirmar que o ícone na tela inicial e o nome curto são os da loja (não o ícone padrão PedeHub).
   - Repetir para uma segunda loja/unidade e confirmar dois ícones e apps independentes na tela inicial.
   - Alterar o ícone no painel (`/settings/branding`), reabrir o cardápio e confirmar que o manifest/ícone atualizado reflete a nova imagem.
   - Acessar uma loja **sem** logo/ícone próprio e confirmar o fallback padrão PedeHub.
2. **iOS (Safari):**
   - Acessar `/menu/<tenant>/<store>` → Compartilhar → "Adicionar à Tela de Início".
   - Confirmar `apple-touch-icon` 180×180 personalizado da loja e nome curto na tela inicial.
3. **Regressão funcional:**
   - Navegar pelo cardápio, adicionar itens ao carrinho e concluir pedido no checkout sem impacto do banner/SW.

---

## 4. Snippets Preparados para Reconciliação Pós-Merge

> Para evitar conflitos com a PR #75, os arquivos `STATUS_DO_PROJETO.md`, `docs/ROADMAP.md` e `docs/MATRIZ_FUNCIONALIDADES.md` não foram alterados nesta branch. Abaixo estão os registros prontos para reconciliação após o merge:

### `STATUS_DO_PROJETO.md`
```markdown
> **11/12/2026 — MVP-16D.2 (PWA White-label) implementado localmente (`fix/mvp16d2-pwa-white-label`):** corrigido o fallback indevido para o ícone genérico do PedeHub no `apps/storefront` quando `NEXT_PUBLIC_SUPABASE_URL` não coincide com a origem do Storage retornada pela API (ex.: Self-Hosted `INFRA-DEV-01`), adicionado fallback encadeado (`pwaIconUrls` → `appIconUrl` → `logoUrl`), removido duplo padding em `maskable`/`apple` pré-gerados, adicionado versionamento `?v=` no link do `manifest.webmanifest` com `Cache-Control: public, max-age=0, must-revalidate` e suporte a `STOREFRONT_INTERNAL_API_URL` no SSR. Validado com build completo, testes unitários/rota e E2E multi-loja (`scripts/mvp16d2-pwa-whitelabel-e2e.cjs`). Aguarda revisão, publicação e homologação física em Android/iOS. Ver [docs/MVP16D2_PWA_WHITE_LABEL.md](docs/MVP16D2_PWA_WHITE_LABEL.md).
```

### `docs/ROADMAP.md` / `docs/MATRIZ_FUNCIONALIDADES.md`
- Atualizar o item **PWA White-label por loja (manifest e ícones dinâmicos)** registrando a correção **MVP-16D.2** (autonomia completa pelo celular sem duplicação administrativa nativa obrigatória; validação automatizada multi-loja concluída, homologação física Android/iOS pendente pós-deploy).

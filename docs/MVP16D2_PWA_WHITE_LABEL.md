# MVP-16D.2 — Correção PWA White-label (Ícone, Manifest e Cache por Loja)

> **Estado em 11/12/2026:** **Integrado, publicado exclusivamente no Storefront e homologado funcionalmente em DEV.** PR #76 encerrada por squash; CI verde. Homologação Chrome de duas lojas relatada pelo proprietário; confirmação explícita do dispositivo iOS permanece uma ressalva. Sem ativação comercial. Fechamento documental em branch separada, sem merge.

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

### Roteiro de homologação física originalmente planejado (histórico; resultado efetivo na seção 6)
1. **Android (Chrome):** instalar 2 lojas com ícones distintos, confirmar ícones/nomes independentes na tela inicial, atualizar ícone no painel e confirmar atualização, e validar fallback em loja sem ícone próprio.
2. **iOS (Safari):** "Adicionar à Tela de Início" e confirmar `apple-touch-icon` 180×180 personalizado e nome curto da loja.
3. **Regressão funcional:** navegar no cardápio, adicionar ao carrinho e concluir pedido no checkout sem regressão.

---

## 5. Snippets históricos preparados antes do merge (substituídos pelo encerramento da seção 6)

> Para evitar conflitos com a PR #75, `STATUS_DO_PROJETO.md`, `docs/ROADMAP.md` e `docs/MATRIZ_FUNCIONALIDADES.md` não foram alterados nesta branch.

### `STATUS_DO_PROJETO.md`
```markdown
> **11/12/2026 — MVP-16D.2 (PWA White-label) implementado localmente (`fix/mvp16d2-pwa-white-label`):** corrigido o fluxo de manifest e ícones PWA no `apps/storefront` com allowlist estrita de origens (`NEXT_PUBLIC_SUPABASE_URL` e `STOREFRONT_BRANDING_STORAGE_ORIGIN`, fail-closed), validação obrigatória de `store.id`/slugs e segmento exato no Storage, fallback encadeado (`pwaIconUrls` → `appIconUrl` → `logoUrl`), remoção de duplo padding em `maskable`/`apple` pré-gerados, versionamento `?v=` no link do manifest com `must-revalidate` (`no-store` em falhas transitórias) e suporte a `STOREFRONT_INTERNAL_API_URL` no SSR. Validado com build completo, testes unitários/rota, E2E multi-loja (`scripts/mvp16d2-pwa-whitelabel-e2e.cjs`) e integração na CI. Aguarda revisão, validação de origem Storage na Vercel, publicação e homologação física Android/iOS. Ver [docs/MVP16D2_PWA_WHITE_LABEL.md](docs/MVP16D2_PWA_WHITE_LABEL.md).
```

### `docs/ROADMAP.md` / `docs/MATRIZ_FUNCIONALIDADES.md`
- Atualizar o item **PWA White-label por loja (manifest e ícones dinâmicos)** registrando a correção **MVP-16D.2** (autonomia completa pelo celular sem duplicação administrativa nativa obrigatória; validação automatizada multi-loja concluída e integrada à CI, homologação física Android/iOS pendente pós-deploy).

---

## 6. Encerramento funcional e evidências — 11/12/2026

### Git, revisão e CI

| Evidência | Resultado |
|---|---|
| PR funcional | [#76](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/76) — MERGED |
| HEAD aprovado | `960678af2c08dc4774a01fd9cd3143f889f2fe63` |
| Main funcional | `85aae5246978f1ba04cbabf4271ad79caf763ec9` |
| Árvore Git idêntica ao HEAD aprovado | `48aeae456103ec46725543a1a408310bfde6a884` |
| CI PR | [48740325775](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/48740325775) — SUCCESS, tentativa 2 |
| CI pós-merge | [48746400444](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/48746400444) — SUCCESS |
| Migration | Nenhuma nova; baseline DEV 63/63 de MVP-21A não reauditada neste incremento |
| PR #75 | Draft, HEAD `11947779de3fc30d38595b417714137e292c7f31` preservado |

Revisão independente residual aprovou P1 (allowlist estrita sem bypass; identidade e segmento exato da loja) e P2 (testes incorporados à CI). Primeira tentativa da CI PR falhou apenas no instalador Windows: o script registrou geração do EXE, mas `Get-FileHash` não encontrou o arquivo segundos depois. Reexecução exclusiva do job Windows foi aprovada, sem alteração de código; a causa exata não foi comprovada. Build Linux e regressão MVP-16D.2 aprovados; CI pós-merge integralmente verde. A revisão foi estática, com consulta aos resultados/logs da CI, não uma nova execução local.

### Configuração e publicação autorizadas

- Vercel: projeto `sistema-saas-delivery-storefront`, target Production do ambiente DEV do produto, `STOREFRONT_BRANDING_STORAGE_ORIGIN=https://supabase-dev.kigula.dpdns.org` (origem confirmada em `SUPABASE_URL` e `EXPECTED_SUPABASE_URL` do backend e nas URLs públicas de branding da Xeque Mate). Não incluir tokens ou chaves nesta documentação. A variável existente foi atualizada preservando seu tipo sensível e escopo Production. `NEXT_PUBLIC_SUPABASE_URL` apareceu posteriormente na listagem do projeto; alteração externa à ação autorizada, valor não verificado. Nenhuma outra variável foi alterada por esta operação.
- Merge realizado com promoção automática bloqueada após alterações aceitas pela Vercel; os três domínios oficiais permaneceram no SHA anterior após os builds automáticos. O conector não expôs o valor persistido de `autoAssignCustomDomains`; a retenção efetiva dos domínios foi verificada.
- Novo build exclusivo do Storefront com configuração atualizada: `dpl_7Mto9U1y8HeADRu6T2Yw33HJcC4z` em `85aae5246978f1ba04cbabf4271ad79caf763ec9`, READY, promovido ao domínio oficial [cardapio-pedehub.vercel.app](https://cardapio-pedehub.vercel.app) após pré-checks. Confirmação do domínio pelo ID e SHA após promoção.
- Merchant Web (`dpl_Cbp1cjwu8tEipWox4G6mhhNJDi7t`) e Platform Admin (`dpl_NHSzfL7C5ZqBcmdrhFrLSs1GjYhR`) permaneceram em `e504e6b006bf7ea44df8122ad09623cf8701654a`; API Dokploy `autoDeploy=false`, estado done, sem novo deploy. Nenhuma migration, alteração de banco, credenciais ou ativação comercial.
- Deployment anterior do Storefront, para referência de rollback sujeito a autorização própria: `dpl_EUa6DqMkz3iC7wLmemVo6r1WDs8D` em `e504e6b`. Não foi solicitado rollback.

### Verificação HTTP no ambiente real

| Verificação | Kigula Delivery | Xeque Mate |
|---|---|---|
| Página pública e manifest, antes/depois da promoção | HTTP 200 | HTTP 200 |
| Identidade do manifest | id/start_url/scope próprios | id/start_url/scope próprios |
| Ícones 192/512/maskable/apple antes da promoção | HTTP 200 PNG, padrão legítimo | HTTP 200 PNG, personalizados e diferentes do fallback |
| Ícone 192 após promoção | HTTP 200 PNG | HTTP 200 PNG |
| Cache do manifest | `public, max-age=0, must-revalidate` | `public, max-age=0, must-revalidate` |
| Cache do ícone | `public, max-age=0, must-revalidate` | `public, max-age=300, must-revalidate`, URL versionada |

Os testes HTTP foram somente leitura. O conector retorna corpo PNG convertido em texto; foram comparadas respostas e cabeçalhos, não uma inspeção binária independente de todas as dimensões. Testes automatizados verificam dimensões e atualização de branding. Não houve criação de pedidos reais.

### Homologação física pelo proprietário

Em 11/12/2026 o responsável informou **8/8 itens do checklist como APROVADO**, abrangendo remoção do PWA antigo, acesso via Chrome, instalação de Xeque Mate, nome e ícone personalizado, abertura do cardápio correto, repetição em Kigula Delivery e duas instalações independentes. O oitavo item era “Repetir no Safari do iPhone, quando disponível”; não houve identificação explícita de iPhone ou versão de iOS. Portanto, registrar aprovação humana do checklist e confirmação de Android/Chrome no escopo relatado, sem afirmar execução iOS inequívoca. Confirmação física iOS fica como ressalva de compatibilidade pré-piloto, quando aparelho disponível. Atualização de ícone já instalado e checkout real não foram explicitamente reportados nesse checklist; as respectivas regressões automatizadas anteriores continuam válidas no escopo coberto.

### Encerramento administrativo e limites

Fechamento exclusivamente documental na branch `docs/mvp16d2-pwa-closeout`, baseada no SHA funcional, com histórico preservado. STATUS, ROADMAP, MATRIZ e inventário de ambiente reconciliados neste escopo; integração documental à main não autorizada. Não repetir build/testes locais nesta operação via conector; validações funcionais são as já executadas e o diff documental é verificado separadamente. Trello deve registrar as evidências no cartão MVP-16D e no roadmap mestre sem encerrar as demais prioridades. MVP-21B continua na PR #75; não iniciar MVP-14B neste fechamento. Promoção automática dos demais projetos permanece sob controle temporário e eventual restauração exige autorização específica. Nenhuma liberação comercial ou de PROD do produto decorre desta entrega.

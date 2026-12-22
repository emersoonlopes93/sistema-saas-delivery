# INFRA-PROD.2 — Domínios, ambientes e publicação coordenada

**21/12/2026 — candidata de código**, base `main@a89110e9c40a2a8ba61c369c28702675308bf9eb` (árvore `0f2aae9310e7a1c480f8a3350d0d2f00a840f428`). O proprietário relatou a instalação de 79/79 migrations em PROD, backup restaurado e RLS em 230/230 tabelas. Esta etapa não repete migrations nem altera dados/credenciais/flags remotos.

## 1. Roteamento

| Host | Projeto Vercel | Escopo |
| --- | --- | --- |
| `pedehub.com` | `sistema-saas-delivery` | página pública `/` |
| `www.pedehub.com` | `sistema-saas-delivery` | redirecionamento canônico para a raiz sem `www` |
| `app.pedehub.com` | `sistema-saas-delivery` | autenticação, painel, BFFs e PWA |
| `cardapio.pedehub.com` | `sistema-saas-delivery-storefront` | menu e acompanhamento |
| `entregador.pedehub.com` | `pedehub-entregador` | portal web do entregador (vínculo já existente) |
| `pedehub-admin.vercel.app` | `pedehub-platform-admin` | administração SaaS (manter até decisão de domínio específico) |

O gate `PEDEHUB_CANONICAL_DOMAINS_ENABLED=true` é server-only e só age com `VERCEL_ENV=production`. Os hosts explícitos são comparados de forma exata. A raiz comercial não renova sessão do gestor; seus CTAs apontam diretamente para o domínio do painel. A raiz de `app` redireciona para login, mantendo a sessão autenticada e o fluxo de claims existente (login → dashboard). Links GET/HEAD legados de páginas, convite e callback preservam path/query em destino fixo. Operações mutáveis, API, callback nativo e recursos PWA não são encaminhados do site público. Associação de app Android DEV não é publicada nos hosts PROD quando o gate está ativo. Preview/Development e hosts não mapeados mantêm o comportamento local; aliases DEV conhecidos (`pedehub.vercel.app` e `pedehub-pv.vercel.app`) falham fechados (404) em Production quando o gate estiver ativo; o código não confia em `X-Forwarded-Host`. Redirects são temporários (307), `no-store`, `no-referrer`, para facilitar rollback.

**Não habilitar antes de remover o redirecionamento Vercel antigo `pedehub.com → www.pedehub.com`**: a direção desejada é a inversa. O `www` pode redirecionar para o apex na Vercel, ou usar middleware (não configurar dois redirecionamentos opostos).

## 2. Vercel: inventário e valores esperados

Reutilizar os quatro projetos atuais. Auditoria de 21/12: `NEXT_PUBLIC_API_URL` ainda tem escopos mistos no gestor, cardápio e admin; `NEXT_PUBLIC_STOREFRONT_URL` e `ASSISTANCE_*` compartilham escopos no gestor; o entregador só tem variáveis Production. Separar por ambiente **antes** do build. Não alterar valores compartilhados in-place para PROD: preservar os valores DEV nos escopos Preview/Development e criar/editar registros exclusivamente Production. Não registrar valores de chaves ou tokens.

| Frontend | Variável | Production | Preview/Development |
| --- | --- | --- | --- |
| Gestor, Cardápio, Admin | `NEXT_PUBLIC_API_URL` | `https://api.pedehub.com/api` | `https://api2.kigula.dpdns.org/api` |
| Gestor, Cardápio, Admin | `NEXT_PUBLIC_SUPABASE_URL` | `https://supabase.pedehub.com` | `https://supabase-dev.kigula.dpdns.org` |
| Gestor, Admin | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | publishable/anon exclusivo PROD | publishable/anon DEV |
| Gestor | `NEXT_PUBLIC_STOREFRONT_URL` | `https://cardapio.pedehub.com` | alias estável DEV do cardápio |
| Gestor | `NEXT_PUBLIC_DRIVER_APP_URL` | `https://entregador.pedehub.com` | alias estável DEV do entregador |
| Gestor | `PEDEHUB_CANONICAL_DOMAINS_ENABLED` | `true` somente na virada autorizada | `false` |
| Gestor | `ASSISTANCE_GATEWAY_SECRET` | segredo server-only próprio PROD, igual ao backend PROD | segredo DEV independente |
| Gestor | `ASSISTANCE_API_URL` | `https://api.pedehub.com/api` | `https://api2.kigula.dpdns.org/api` |
| Gestor | `ASSISTANCE_PLATFORM_ORIGIN` | `https://pedehub-admin.vercel.app` (se mantido em PROD) | alias estável DEV do Admin |
| Cardápio | `STOREFRONT_BRANDING_STORAGE_ORIGIN` | `https://supabase.pedehub.com` | `https://supabase-dev.kigula.dpdns.org` |
| Admin | `NEXT_PUBLIC_MERCHANT_WEB_URL` | `https://app.pedehub.com` | alias estável DEV do gestor |
| Entregador | `VITE_APP_ENV` | `production` | `dev` |
| Entregador | `VITE_API_URL` | `https://api.pedehub.com/api` | `https://api2.kigula.dpdns.org/api` |
| Entregador | `VITE_SUPABASE_URL` | `https://supabase.pedehub.com` | `https://supabase-dev.kigula.dpdns.org` |
| Entregador | `VITE_SUPABASE_PUBLISHABLE_KEY` | publishable/anon exclusivo PROD | publishable/anon DEV |

Manter flags financeiras e de integração nos estados autorizados. Mapas: separar restrições de referrer, style URLs públicas e credenciais privadas por ambiente; manter provider personalizado desativado enquanto não homologado. O cardápio não precisa de chave service_role nem secret. Não habilitar a assistência usando segredo DEV compartilhado em PROD.

### Bloqueio de aliases e APKs existentes

- `pedehub.vercel.app` e `cardapio-pedehub.vercel.app` estão hoje como Production dos respectivos projetos, embora sirvam ao ambiente DEV. `pedehub-pv.vercel.app` aponta para a branch histórica `feat/mvp18a-inventory-opening-foundation`, portanto **não é** uma prévia DEV atualizada.
- Antes de promover Production para PROD, preparar branch DEV estável/Preview e aliases DEV fixos, inclusive para entregador e admin; verificar se Vercel permite preservar os aliases antigos como Preview; se não, aprovar novos aliases e atualizar os clientes de teste antes da virada. Não permitir que um APK DEV abra páginas vinculadas ao banco PROD. O domínio default Production não é evidência de isolamento.
- O Gestor Android DEV atual tem callback hardcoded `https://pedehub.vercel.app/mobile/auth/callback`, Android App Link e certificado DEV. O allowlist de origens do Gestor Android ainda não contém PROD, e o Print Agent Windows contém link fixo DEV. APKs/instaladores **não promovidos neste incremento**; primeiro homologar endereços PROD e assinatura/App Links próprios (sem publicar certificados antes da aprovação), manter callbacks DEV funcionando e preservar artefatos homologados. A associação DEV estática permanece disponível nos hosts DEV legados, mas não em `app.pedehub.com` quando o gate está ativo.

## 3. Backend, Auth e cross-origin

- API PROD: `APP_ENV=production`, `SUPABASE_HOSTING=self-hosted`, `SUPABASE_URL` e `EXPECTED_SUPABASE_URL` com `https://supabase.pedehub.com`, `EXPECTED_SUPABASE_PROJECT_REF` vazio, `ENV_GUARD_STRICT=true` após validação. Confirmar `PUBLIC_API_URL`/URLs públicas no projeto e `STOREFRONT_URL=https://cardapio.pedehub.com`; `MERCHANT_WEB_URL=https://app.pedehub.com` quando consumida. Chaves privadas exclusivas PROD; preservar flags externas e financeiras.
- `CORS_ORIGINS`: lista exata `https://app.pedehub.com,https://cardapio.pedehub.com,https://entregador.pedehub.com,https://pedehub-admin.vercel.app` (admin enquanto for origem PROD); não incluir o site comercial sem necessidade, nem origens DEV ou wildcard. API DEV mantém apenas origens DEV conhecidas. Apps nativos requerem avaliação separada de seus origins/runtime.
- Supabase Auth PROD: Site URL `https://app.pedehub.com`; permitir redirects exatos de callback Web (`https://app.pedehub.com/auth/callback`, com os parâmetros de fluxo necessários) e revisar recuperação do consumidor no cardápio conforme implementação. Validar SMTP, templates, signup, confirmação e recuperação com conta sintética controlada mediante autorização. Não permitir wildcard que contemple Preview/DEV. Não cadastrar callback Android PROD antes de sua homologação. Revogar/redirecionar aliases antigos somente depois do teste e preservação de DEV. O root da API gateway pode retornar 404; validar os endpoints reais (Auth, REST, Storage) com a chave pública de PROD sem imprimir a chave.
- Verificar SDKs/provedores: restrições de mapas, Firebase, Mercado Pago callback e webhook, WhatsApp/transacional (o piloto de conexão ainda possui gate DEV), push, integrações, billing e workers — integração financeira/comercial não habilitada por esta fase.

## 4. Gates e rollback

1. Revisão + CI da candidata. Testes locais sem conexões remotas. Merge separado e somente com autorização (verificar triggers automáticos antes do merge).
2. Registrar aliases e escopos atuais e preservar cada deployment Production anterior (IDs de rollback), manter projetos legados. Configurar DEV/Preview isolado e confirmar que APK DEV continua funcional antes de apontar a produção nova.
3. Gate de configuração: aplicações e chaves PROD, Auth, CORS, TLS, SMTP, storage, sem ativação comercial. Validar health e autenticação; usar ambiente controlado, sem contas/pedidos reais.
4. Gate de deploy coordenado: build dos quatro frontends com Production correta; verificar origem, resposta e isolamento. Os `NEXT_PUBLIC_*`/`VITE_*` são embutidos no build; editar configuração sem rebuild não muda o deploy antigo.
5. Gate de domínios: remover redirect apex antigo e transferir `pedehub.com`, `www`, `app` dos projetos legados somente após confirmação de prontidão, adicionar `cardapio`, manter `entregador`. DNS/TLS: seguir valores exatos apresentados pela Vercel (Cloudflare DNS autoritativo; não presumir IP/CNAME). Validar www → apex, app → login/dashboard, URLs de convite e recuperação, imagens storage, menu e tracking, entregador web e CORS. Reverter alias/redirect/deployment anterior se houver falha. Não alterar a base PROD nem copiar DEV como rollback de frontend.
6. Só após homologação, documentar fechamento INFRA-PROD.2 e liberar próxima autorização. APKs/Print Agent PROD e integração comercial têm gates próprios. Nenhum merge, deploy manual, alteração remota de configuração ou transferência de domínio foi feito nesta candidata.

## 5. Validação local da candidata

- Árvore base conferida com GitHub: `0f2aae9310e7a1c480f8a3350d0d2f00a840f428`. Worktree isolada, mudanças locais anteriores intactas.
- Build dos pacotes compartilhados e Merchant Web aprovado; build final Next.js 15.5.28 e tipagem aprovados.
- Testes direcionados: 9/9 (roteamento, callback, PWA e App Links); 15/15 (documentação de ambiente, classificação de CI, App Links — um teste compartilhado entre as baterias).
- Smoke HTTP sobre build real local: 19/19 (15 Production, 4 Preview), sem banco remoto; inclui ausência de manifesto/sessão no site comercial, bloqueio de BFFs/recursos privados, redirects fixos e manutenção da associação DEV em Preview. CI passa a executar essa regressão após o build.
- `node scripts/check-env-docs.cjs` e `git diff --check` aprovados. A publicação de uma PR pode disparar Preview automático conforme configuração existente; isso não constitui homologação de PROD nem autoriza promoção.

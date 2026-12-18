# Arquitetura Web, PWA e Aplicativos Móveis — PedeHub

> **17/12/2026 — atualização MVP-20 + MVP-22 (implementação local em revisão):** Adicionado `apps/driver-mobile` (`com.pedehub.entregador` / `.dev`, React + Vite + Tailwind + Capacitor Android) isolado do Gestor Android R3 (`com.pedehub.gestor`), com Keystore próprio, FCM segregado por `app_kind='driver_mobile'` e `DriverLocationForegroundService` nativo com consentimento explícito e TTL curto (`120s`). Ver [MVP20_MVP22_LOGISTICA_ENTREGADOR.md](MVP20_MVP22_LOGISTICA_ENTREGADOR.md).

> **17/12/2026 — atualização MVP-21C (implementação local em revisão):** `apps/merchant-web` recebe adequações responsivas para autonomia operacional mobile (shell/header compacto, retomada segura de onboarding, PDV com barra sticky e sheet de carrinho/checkout, cartões mobile em Caixa e Pagamentos, filtro de estágio no KDS e suporte touch no editor de áreas de entrega) e `apps/merchant-mobile` adiciona atalhos HTTPS seguros no menu `Mais` para os recursos avançados do Painel Web sem transporte de JWT/tokens em URLs. Preserva integralmente o mesmo backend NestJS (`apps/api`), contratos, banco e fluxo de impressão compartilhado.

> **08/12/2026 — atualização MVP-21A:** `apps/merchant-mobile` implementa o Gestor Android próprio com assets locais, React/Vite/Capacitor, Supabase JS com Android Keystore, Query em memória, polling foreground e transporte FCM independente do Web Push. Esta atualização substitui o estado exclusivamente planejado do Gestor Android nos registros históricos abaixo; iOS e entregador continuam fora do escopo. Estado local, sem publicação ou ativação remota. [Arquitetura efetiva](MVP21A_MERCHANT_MOBILE_ANDROID.md).

> **Revisão independente da PR #71:** contexto cifrado com revalidação, consentimento por usuário, alertas globais em foreground mesmo sem Firebase e deduplicação atômica compartilhada com FCM. Registro inalterado preserva geração e bound_at; logout recupera revogação por capability sem manter JWT. PKCE cobre launch URL e appUrlOpen uma vez. Android API 26 requer WebView 109+; sem nova dependência de runtime. Configuração externa e homologação física permanecem pendentes.

> **Escopo deste documento:** arquitetura web, PWA e aplicativos móveis. A fundação PWA/Web Push (`MVP-16B`) e a evolução white-label/Portal do Cliente (`MVP-16D`) preservam o Service Worker sem cache de PII/APIs. O **MVP-21A Android está implementado em branch, sem publicação nem FCM ativado**, conforme relatório próprio; iOS e o aplicativo entregador (`MVP-22`) permanecem planejados. Os registros históricos abaixo não representam promoção dos gates do Android.

---

## 1. Arquitetura Atual (Implementada no Monorepo)

O sistema atual é um monorepo `pnpm` com os seguintes aplicativos e serviços:

| Componente | Stack atual | Função |
| --- | --- | --- |
| `apps/api` | NestJS + TypeScript + Supabase (`service_role` / RLS) | Backend único multi-tenant, RBAC, webhooks, RPCs transacionais e Control Plane |
| `apps/merchant-web` | Next.js 15 (App Router) | Painel operacional do restaurante (Dashboard, Catálogo, Pedidos, PDV, KDS, Caixa, Estoque, Financeiro, Marketing, Suporte) |
| `apps/storefront` | Next.js 15 (App Router) | Cardápio digital público, carrinho, checkout e rastreamento de pedido |
| `apps/platform-admin` | Next.js 15 (App Router) | Super Admin SaaS (Control Plane, MFA AAL2, tenants, planos, billing, auditoria e assistência) |
| `apps/print-agent` | Node.js / Windows | Agente local de impressão térmica ESC/POS (58mm/80mm) |
| `packages/*` | TypeScript (`@saas/contracts`, `@saas/permissions`, `@saas/ui`, `@saas/auth`, `@saas/tenant`, `@saas/database`, `@saas/config`, `@saas/utils`) | Contratos Zod, regras de domínio, RBAC, UI e helpers compartilhados |

---

## 2. Arquitetura-Alvo (Planejada para MVP-16B, MVP-21 e MVP-22)

A evolução para experiência móvel preserva **um único backend (`apps/api`) e um único banco (`Supabase PostgreSQL`)**, evitando duplicação de regras de negócio:

| Frente | Stack-alvo | Etapa prevista | Objetivo |
| --- | --- | --- | --- |
| **PWA Progressiva (`merchant-web` e `storefront`)** | Next.js 15 + Web App Manifest + Service Worker estrito | **MVP-16B** | Instalação em tela inicial, ícone/splash, resiliência de UI estática e Web Push em etapa própria |
| **Aplicativo Gestor (`apps/merchant-mobile`)** | React + Vite + Capacitor Android | **MVP-21A homologado no DEV · MVP-21B implementado localmente** | Redesign 5 abas, catálogo completo + combos/pizzas + imagens multipart, pedidos multicanal (`source`), configurações da loja, QR Code SVG, áreas SVG touch-first e APK DEV. Homologação física do 21B pendente; iOS fora do incremento |
| **Aplicativo Entregador (`apps/driver-mobile`)** | React + Vite + Capacitor (Android/iOS) | **MVP-22** | Aceite/entrega de corridas, confirmação de entrega, notificações nativas e GPS em segundo plano controlado |

### Reutilização de Pacotes Compartilhados
- **`@saas/contracts`:** schemas Zod, tipos de domínio, estados operacionais, cálculos de centavos e contratos de API reutilizados integralmente por web e mobile.
- **`@saas/permissions`:** matriz de papéis e permissões RBAC compartilhada no frontend (defesa em profundidade; autorização autoritativa sempre na API/PostgreSQL).
- **`@saas/utils` e lógica pura:** formatação monetária, validadores (`CPF`, `CNPJ`, `CEP`, telefone) e helpers puros.
- **`@saas/ui`:** tokens visuais e componentes compatíveis com React/Tailwind para manter consistência visual entre `Next.js` e `React + Vite`.

---

## 3. Web Push e Notificações Nativas (Etapas Separadas)

1. **Web Push (MVP-16B — PWA):**
   - Baseado em VAPID + Service Worker, associado explicitamente ao usuário autenticado e ao `(tenant_id, store_id)` autorizado.
   - Deve respeitar consentimento do navegador e nunca incluir dados pessoais sensíveis (PII) ou tokens no payload visível da notificação em tela bloqueada.
2. **Notificações Nativas (MVP-21 / MVP-22 — Capacitor):**
   - Integração via FCM (Android) / APNs (iOS) com registro de device token em tabela dedicada, vinculada a `auth.users.id`, `tenant_id` e vínculo ativo (`tenant_memberships` / `store_memberships` / `drivers`).
   - Revogação automática de device token no logout, desativação do usuário, troca de vínculo ou `session_revoked_after`.

---

## 4. Política Obrigatória de Segurança, Cache, Logout e Multi-Tenancy

1. **Cache estrito no Service Worker / WebView:**
   - **Proibido** cachear em Service Worker ou armazenamento offline: respostas de `/api/*`, JWTs, cookies de sessão assistida (`__Host-pedehub_assisted`), dados financeiros, pedidos com PII ou endpoints `Cache-Control: private, no-store`.
   - Apenas assets estáticos versionados (JS/CSS/fontes/ícones) podem usar cache de app shell.
2. **Logout, revogação e troca de conta:**
   - Ao executar logout ou detectar sessão revogada (`401`/`403` ou `session_revoked_after`), limpar integralmente storage local, caches do Service Worker, estado em memória e cancelar/desvincular subscriptions de push do dispositivo.
3. **Isolamento multi-tenant e modo assistido:**
   - Apps móveis (`merchant-mobile`, `driver-mobile`) atendem apenas usuários reais com membership/vínculo ativo; **não** recebem fluxos privilegiados de `platform_owner` nem sessão assistida.
   - Toda autorização continua sendo validada no servidor (`AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard`, RLS e RPCs).

---

## 5. Rastreamento GPS em Segundo Plano (MVP-22)

- O rastreamento contínuo em segundo plano **não** deve depender de abas web abertas ou hacks de browser.
- Exige solução nativa especializada (plugin Capacitor dedicado com Foreground Service no Android e permissão explícita `Always` / `WhenInUse` conforme necessidade operacional).
- Requer **consentimento explícito** do entregador antes de iniciar a coleta, indicador visual persistente enquanto ativo, encerramento automático ao finalizar turno/entrega, janela mínima de retenção de coordenadas e conformidade LGPD.

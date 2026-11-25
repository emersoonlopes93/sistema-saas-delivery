# ARQUITETURA DO SISTEMA — PLATAFORMA SAAS DE GESTÃO PARA DELIVERY

## Catálogo 02A

O módulo NestJS media as operações usando os guards existentes. O cliente não acessa diretamente tabelas de catálogo: RLS sem policies e privilégios revogados negam esse caminho, enquanto a API usa credencial administrativa após validação de contexto e relações. O bucket `catalog-images` é privado; somente a API autorizada envia/remove e fornece URL assinada de curta duração. O cliente nunca recebe credencial administrativa. A entrega pública de imagens ainda precisa de desenho específico. Ver ADR 011.

---

## 1. VISÃO GERAL DA ARQUITETURA

A plataforma foi concebida como um **Monólito Modular em Monorepo**, otimizado para o modelo SaaS B2B Multi-Tenant com suporte a múltiplos estabelecimentos e unidades (lojas).

A estratégia arquitetural prioriza:
1. **Isolamento de Dados Rígido:** Isolamento multi-tenant garantido em camadas (PostgreSQL Row Level Security + Guards de aplicação no backend).
2. **Alta Coesão e Baixo Acoplamento:** Módulos independentes com contratos de interface claros (`@saas/contracts`), facilitando a evolução e eventual extração para microsserviços apenas quando houver justificativa operacional concreta.
3. **Consistência de Tipos de Ponta a Ponta:** TypeScript unificado em todo o monorepo (Backend NestJS, Frontends Next.js, Schemas Zod e Pacotes Compartilhados).
4. **Experiência de Usuário e Design System Semântico:** Modais como padrão para fluxos de criação/edição rápida, suporte nativo a temas Claro/Escuro (Light/Dark) e componentes acessíveis com Radix UI / Tailwind CSS.

---

## 2. TOPOLOGIA DO MONOREPO

O projeto utiliza **Turborepo** com gerenciador de pacotes **pnpm**, dividindo responsabilidades entre aplicações executáveis (`apps/`) e bibliotecas compartilhadas (`packages/`):

```mermaid
graph TD
    subgraph Apps ["Aplicações (apps/)"]
        ADMIN["platform-admin<br/>(Admin Global SaaS)"]
        MERCHANT["merchant-web<br/>(Painel dos Restaurantes)"]
        STOREFRONT["storefront<br/>(Cardápio Público Web)"]
        OPERATIONS["operations<br/>(PDV / KDS / Cozinha)"]
        DRIVER["driver<br/>(Interface Entregador)"]
        API["api<br/>(NestJS Modular Monolith)"]
        WORKER["worker<br/>(Filas & Jobs Assíncronos)"]
    end

    subgraph Packages ["Pacotes Compartilhados (packages/)"]
        UI["@saas/ui<br/>(Design System, Modais, Light/Dark)"]
        DB["@saas/database<br/>(Migrations, RLS, Schemas)"]
        AUTH["@saas/auth<br/>(Supabase Auth Client & Session)"]
        TENANT["@saas/tenant<br/>(Context Resolution & Resolver)"]
        PERM["@saas/permissions<br/>(RBAC & Granular Policies)"]
        CONTRACTS["@saas/contracts<br/>(Zod Schemas & API DTOs)"]
        CONFIG["@saas/config<br/>(TSConfig, Tailwind, ESLint)"]
        UTILS["@saas/utils<br/>(Helpers, Formatter, Errors)"]
    end

    MERCHANT --> UI
    MERCHANT --> AUTH
    MERCHANT --> TENANT
    MERCHANT --> CONTRACTS
    MERCHANT --> UTILS

    API --> DB
    API --> AUTH
    API --> TENANT
    API --> PERM
    API --> CONTRACTS
    API --> UTILS

    ADMIN -.-> UI
    STOREFRONT -.-> CONTRACTS
```

---

## 3. MODELO MULTI-TENANT HIERÁRQUICO

O ecossistema opera em três níveis fundamentais:

```mermaid
flowchart TD
    SAAS["1. Plataforma SaaS Global<br/>(Super Admin, Planos, Assinaturas, Feature Flags, Auditoria)"]
    TENANT["2. Tenant / Organização<br/>(Empresa Contratante, Faturamento, Membros, Módulos Habilitados)"]
    STORE["3. Lojas / Unidades Operacionais<br/>(Cardápio, Horários, Estoque, Pedidos, Caixa, Entregadores)"]

    SAAS --> TENANT
    TENANT --> STORE
    STORE --> ORDERS["Pedidos, Caixa, Clientes, Mesas"]
```

### 3.1. Resolução e Validação de Contexto
- **Identificação Primária:** O backend nunca confia exclusivamente em cabeçalhos ou parâmetros como `tenant_id` ou `store_id` enviados pelo cliente.
- **Validação Criptográfica de Sessão:** O token JWT emitido pelo Supabase Auth identifica o `user_id`.
- **Membership Check:** Um interceptor/guard (`TenantGuard` e `StoreGuard`) no NestJS valida na tabela `tenant_memberships` e `store_memberships` se o usuário autenticado possui vínculo ativo com o `tenant_id` e `store_id` solicitados.
- **Injeção de Contexto:** O contexto validado (`TenantContext`) é injetado na requisição e repassado para o repositório/serviço, garantindo que qualquer consulta PostgreSQL filtre pelo tenant correto.

---

## 4. ESTRUTURA DO BACKEND MODULAR (NESTJS)

O backend em `apps/api` segue a arquitetura de **Monólito Modular**:

```
apps/api/src/
├── core/
│   ├── auth/              # Guards de autenticação Supabase
│   ├── tenant/            # Middleware/Guards de isolamento multi-tenant
│   ├── permissions/       # Guards de permissão (RBAC + Entitlements)
│   ├── database/          # Conexão com PostgreSQL / Supabase client
│   └── audit/             # Interceptor de logs de auditoria
└── modules/
    ├── onboarding/        # Fluxo de setup inicial (Criar Tenant + Loja)
    ├── tenants/           # Gestão de organizações e membros
    ├── stores/            # Configurações de unidades operacionais
    ├── catalog/           # Categorias, produtos, variações, complementos
    ├── orders/            # Checkout, Kanban de pedidos, status history
    └── entitlements/      # Resolução de planos, módulos e licenças
```

Cada módulo encapsula:
- **Controller:** Ponto de entrada HTTP com validação Zod/class-validator.
- **Service:** Regras de negócio puras, sem vazamento de detalhes de persistência.
- **Repository:** Consultas ao banco com scoping obrigatório de `tenant_id`.
- **DTOs:** Contratos tipados validados compartilhados via `@saas/contracts`.

---

## 5. DESIGN SYSTEM E DIRETRIZES DE UI

1. **Tokens Semânticos:** Uso rigoroso de variáveis CSS HSL compatíveis com Tailwind CSS e shadcn/ui.
2. **Temas Light e Dark:** Nativamente suportados via classe `.dark` e pacote `next-themes`.
3. **Padrão Estrito de Modais:**
   - Botões de cadastro/adição abrem modais (`ModalForm`, `Dialog`).
   - Evita navegações desnecessárias que quebram o fluxo de trabalho do operador do restaurante.
   - Modais possuem tratamento de loading, prevenção de duplo clique, validação em tempo real e acessibilidade via Radix UI Focus Trap.
4. **Estados de Interface:** Todo componente de listagem implementa explicitamente `LoadingState`, `EmptyState` e `ErrorState`.

---

## 6. Autenticação SSR e onboarding transacional (Fase 01)

O `merchant-web` usa `@supabase/ssr`: o cliente do browser mantém a sessão em cookies, `middleware.ts` atualiza tokens e protege `/dashboard`, `/onboarding` e a redefinição de senha. A autorização definitiva continua no NestJS e no PostgreSQL.

O onboarding não distribui uma transação entre chamadas HTTP. A API valida o contrato e chama `complete_onboarding` através de um client Supabase autenticado com o JWT do solicitante. A função SQL cria os relacionamentos críticos de forma atômica e determina o `owner` internamente.

## Navegação administrativa 02A.2

O shell compartilhado envolve dashboard e catálogo, obtém empresa, lojas e entitlements do contexto autenticado e valida seleções armazenadas no navegador contra os vínculos retornados pela API. As rotas de produtos, categorias e complementos reutilizam serviços existentes; `/catalog` redireciona para produtos. A manutenção de Storage exige permissão específica na API. O middleware reside em `src/middleware.ts`, como esperado pelo Next.js para a aplicação com `src`.
## Vitrine pública 02B

`apps/storefront` consulta endpoints anônimos específicos da API; o backend resolve slugs e filtra explicitamente tenant, unidade e publicação. O cálculo usa o serviço de catálogo existente. As respostas não incluem campos internos e usam `no-store`; imagens elegíveis recebem URL temporária de bucket privado. O limite em memória é por processo e exige limitador distribuído na borda em produção.
# Atualização 03A

Pedidos públicos passam exclusivamente pela API NestJS, que recalcula catálogo e preços e chama a RPC transacional; acesso administrativo é protegido por tenant, loja, RBAC e entitlements. Tokens de acompanhamento não retornam dados pessoais.

## Central Financeira, Ledger e Workspaces Especializados (MVP-10.6)

- No `apps/api`, `FinanceModule` incorpora `FinanceLedgerService`, `FinanceRoutingService`, `OrderProjectionAndProfitabilityService` e `FinanceCenterController`, enquanto `IntegrationsModule` expõe auto-autorização financeira self-service da 99Food (`self_authorize_99food_financial_connection`) e `PlatformAdminModule` mantém o controle de bloqueio/revogação de emergência (`admin_set_99food_financial_block`).
- No `apps/merchant-web`, `/finance/reconciliation` atua como central resumida de navegação, delegando workspaces dedicados por domínio (`/finance/accounts`, `/finance/profitability`, `/finance/reconciliation/own-sales`, `/finance/reconciliation/marketplaces/99food`, `/finance/reconciliation/marketplaces/ifood`, `/finance/reconciliation/gateways/mercadopago`, `/finance/reconciliation/statements`, `/finance/reconciliation/settlements` e `/finance/reconciliation/issues`), com carregamento restrito à página/aba ativa e paginação server-side.

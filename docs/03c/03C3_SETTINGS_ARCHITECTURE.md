# ADR 012 — Arquitetura da Central de Configurações Multi-Tenant: Empresa e Unidades (Fase 03C.3)

## 1. Contexto e Diagnóstico

Na transição para a Fase 03C.3, a interface administrativa em `apps/merchant-web` possuía uma rota básica `/settings` contendo apenas a navegação para `/settings/orders` (homologada na Fase 03C.1) e um card de placeholder (*"Mais configurações em breve"*).

### Problemas e Fragilidades Identificados
1. **Ausência de Segregação entre Empresa e Unidade:**
   - Comerciantes multi-unidade necessitam de clareza imediata entre o que é global à organização/empresa (razão social, CNPJ matriz, timezone padrão, branding global) e o que é específico da filial/unidade (nome fantasia da loja, telefone comercial / WhatsApp de atendimento, CNPJ da filial, endereço físico com CEP, logradouro, número, bairro, cidade, UF).
2. **Ausência de Endpoints de Atualização Segura:**
   - A API dispunha apenas de `GET /tenants/current` e `GET /stores` / `GET /stores/:id` / `POST /stores`. Não existiam rotas `PATCH /tenants/current` nem `PATCH /stores/:id`.
3. **Falta de Concorrência Otimista (Optimistic Locking):**
   - Em operações comerciais de delivery, múltiplos operadores e gerentes podem acessar a retaguarda simultaneamente. Sem bloqueio otimista via `expectedUpdatedAt`, modificações concorrentes causariam sobrescrita silenciosa (*last-write-wins* descontrolado).
4. **Risco de Vazamento entre Lojas Irmãs (Store Switching Bleed):**
   - Na troca de loja ativa no seletor global do header (`MerchantAdminShell`), se o formulário mantiver estado em memória (*dirty state*), dados da Loja A poderiam ser submetidos inadvertidamente para a Loja B.
5. **Necessidade de Preservação das Configurações de Atendimento e Entrega:**
   - A tela `/settings/orders` e as regras de zonas de entrega e formas de pagamento da Fase 03C.1 devem ser preservadas integralmente e integradas harmonicamente à nova central.

---

## 2. Matriz Exaustiva de Campos e Escopos

| Campo | Entidade / Tabela | Tipo | Escopo | Existe no Banco? | Existe na API? | Consumido no Sistema? | Permissão RBAC Requerida | Precisa de Migration? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **id** | `tenants` | `UUID` (PK) | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Identificação global) | Somente leitura | Não |
| **name** | `tenants` | `TEXT` | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Header, Contratos) | `tenant:update` (Owner) | Não |
| **slug** | `tenants` | `TEXT` (UNIQUE) | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (URLs públicas, Storefront) | Somente leitura (Imutável) | Não |
| **document** | `tenants` | `TEXT` | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Faturamento, Assinatura) | `tenant:update` (Owner) | Não |
| **status** | `tenants` | `TEXT` | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Guards de Tenant) | Somente leitura (Assinatura) | Não |
| **created_at** | `tenants` | `TIMESTAMPTZ` | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Auditoria) | Somente leitura | Não |
| **updated_at** | `tenants` | `TIMESTAMPTZ` | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Lock otimista) | Automático via trigger/update | Não |
| **id** | `stores` | `UUID` (PK) | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Identificação da loja) | Somente leitura | Não |
| **tenant_id** | `stores` | `UUID` (FK) | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Isolamento multi-tenant) | Somente leitura (Imutável) | Não |
| **name** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Seletor, Storefront) | `store:update` (Owner/Admin) | Não |
| **slug** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (URL da loja no storefront) | Somente leitura (Imutável) | Não |
| **phone** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Contato do cliente, Pedidos) | `store:update` (Owner/Admin) | Não |
| **document** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Identificação fiscal local) | `store:update` (Owner/Admin) | Não |
| **address** | `stores` | `JSONB` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Cálculo de entrega, Local) | `store:update` (Owner/Admin) | Não |
| **address.street** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Logradouro da filial) | `store:update` (Owner/Admin) | Não |
| **address.number** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Número predial) | `store:update` (Owner/Admin) | Não |
| **address.complement**| `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Complemento) | `store:update` (Owner/Admin) | Não |
| **address.neighborhood**| `stores.address`| `TEXT` | Unidade | Sim | Sim | Sim (Bairro) | `store:update` (Owner/Admin) | Não |
| **address.city** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Município) | `store:update` (Owner/Admin) | Não |
| **address.state** | `stores.address` | `VARCHAR(2)` | Unidade | Sim | Sim | Sim (UF) | `store:update` (Owner/Admin) | Não |
| **address.zipCode** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (CEP) | `store:update` (Owner/Admin) | Não |
| **settings** | `stores` | `JSONB` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Timezone, Moeda) | `store:settings_manage` | Não |
| **status** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Guards de Loja, Checkout) | Somente leitura | Não |
| **created_at** | `stores` | `TIMESTAMPTZ` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Auditoria) | Somente leitura | Não |
| **updated_at** | `stores` | `TIMESTAMPTZ` | Unidade | Sim | Sim (`GET /stores/:id`) | Sim (Lock otimista) | Automático via trigger/update | Não |
| **delivery_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout, Cardápio) | `store:settings_manage` | Não |
| **pickup_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout, Cardápio) | `store:settings_manage` | Não |
| **cash_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout) | `store:settings_manage` | Não |
| **card_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout) | `store:settings_manage` | Não |
| **pix_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout) | `store:settings_manage` | Não |
| **delivery_zones** | `delivery_zones` | Tabela | Atendimento | Sim | Sim (`/orders/delivery-zones`) | Sim (Taxas por bairro/zona) | `store:settings_manage` | Não |
| **operating_hours** | Proposta | Tabela Rel. | Unidade | Não | Não | Não | `store:settings_manage` | **Sim (Pendente)** |
| **operating_status** | Proposta | Tabela Rel. | Unidade | Não | Não | Não | `store:settings_manage` | **Sim (Pendente)** |
| **branding_assets** | Proposta | Tabela/Bucket| Híbrido | Não | Não | Não | `tenant:update` / `store:update`| **Sim (Pendente)** |

---

## 3. Decisões Arquiteturais e Segurança

### 3.1. Segregação de Responsabilidades e RBAC
- **Configurações da Empresa (`PATCH /tenants/current`):**
  - **Permissão exigida:** `Permissions.TENANT_UPDATE` (`tenant:update`).
  - **Papéis autorizados:** Exclusivamente `owner` e `super_admin`.
  - **Papéis bloqueados:** `admin`, `manager`, `cashier`, `attendant`, `kitchen`, `driver` recebem `HTTP 403 Forbidden`.
  - **Guards aplicados:** `AuthGuard`, `TenantGuard`, `PermissionsGuard`. O `StoreGuard` **NÃO** é aplicado nesta rota, permitindo ao proprietário gerenciar sua empresa mesmo antes de selecionar ou cadastrar lojas.
- **Configurações da Unidade (`PATCH /stores/:id`):**
  - **Permissão exigida:** `Permissions.STORE_UPDATE` (`store:update`).
  - **Papéis autorizados:** `owner` e `admin`.
  - **Papéis bloqueados:** `manager`, `cashier`, `attendant`, etc., recebem `HTTP 403 Forbidden`.
  - **Isolamento de Escopo:** O `:id` informado na rota **obrigatoriamente** deve pertencer ao `tenant_id` validado pelo `TenantGuard`. Se o usuário tentar atualizar uma loja pertencente a outro tenant (mesmo que conheça o UUID), a requisição falha com `HTTP 404 Not Found` ou `HTTP 403 Forbidden`.
- **Configurações de Atendimento e Entrega (`/orders/settings`, `/orders/delivery-zones`):**
  - **Permissão exigida:** `Permissions.STORE_SETTINGS_MANAGE` (`store:settings_manage`).
  - **Papéis autorizados:** `owner`, `admin`, `manager`.
  - **Guards aplicados:** `AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard`, `EntitlementsGuard`.

### 3.2. Whitelist Estrita de Payloads (Proteção contra Mass Assignment)
Nenhum endpoint de atualização aceita campos fora do contrato Zod estrito:
- **`updateTenantSchema`:**
  - `name`: string (2 a 120 caracteres).
  - `document`: string opcional (CPF ou CNPJ formatado ou apenas dígitos, normalizado).
  - `expectedUpdatedAt`: ISO string (opcional para retrocompatibilidade, obrigatório em fluxo com concorrência).
  - **Rejeitados/Ignorados:** `id`, `slug`, `status`, `created_at`, `updated_at`, `subscriptions`, permissões.
- **`updateStoreSchema`:**
  - `name`: string (2 a 120 caracteres).
  - `phone`: string (8 a 20 caracteres, normalizado).
  - `document`: string opcional (CNPJ ou CPF da filial).
  - `address`: objeto estruturado com `street`, `number`, `complement`, `neighborhood`, `city`, `state` (2 letras), `zipCode`.
  - `expectedUpdatedAt`: ISO string.
  - **Rejeitados/Ignorados:** `id`, `tenant_id`, `slug`, `status`, `created_at`, `updated_at`.

### 3.3. Controle de Concorrência Otimista (Optimistic Concurrency Control)
Para prevenir condições de corrida em edições simultâneas:
1. O frontend obtém o registro atual com seu respectivo `updated_at` (ex.: `"2026-11-05T04:30:54.789224+00:00"`).
2. Ao submeter a alteração, o frontend envia `expectedUpdatedAt`.
3. O serviço backend executa a query condicional:
   ```sql
   UPDATE public.tenants
   SET name = $1, document = $2, updated_at = now()
   WHERE id = $3 AND updated_at = $4
   RETURNING *;
   ```
4. Se nenhuma linha for afetada (`count === 0` ou `data === null`):
   - O backend consulta se a entidade ainda existe:
     - Se não existir: lança `HTTP 404 NotFoundException`.
     - Se existir com `updated_at` diferente: lança `HTTP 409 ConflictException` com a mensagem:
       *"Os dados foram atualizados por outro operador. Recarregue a página para obter a versão mais recente."*
5. O frontend captura o status 409, exibe um alerta de conflito em banner visual e oferece o botão para recarregar os dados remotos sem perda de navegação.

---

## 4. Arquitetura do Frontend e Resiliência na Troca de Loja

### 4.1. Estrutura de Rotas e Navegação
- `/settings`: **Hub Central de Configurações**
  - Apresenta cartões de navegação organizados por escopo:
    - **Empresa (Tenant):** Dados cadastrais, razão social, CNPJ matriz e status da conta.
    - **Unidade (Store):** Nome da loja, telefone comercial, endereço físico e dados da filial ativa.
    - **Atendimento e Entrega:** Modalidades (delivery/retirada), formas de pagamento e zonas nominais de entrega (integração direta com `/settings/orders`).
- `/settings/company`: Formulário de Edição da Empresa.
- `/settings/store`: Formulário de Edição da Loja Ativa.
- `/settings/orders`: Gestão Operacional de Atendimento e Entrega (Fase 03C.1 preservada).

### 4.2. Protocolo de Troca de Loja Ativa (Store Switching Resilience)
Quando o usuário altera a loja selecionada no header (`MerchantAdminShell`):
1. O seletor emite o evento `saas:store-change` e atualiza o `storeId` no contexto administrativo.
2. Os componentes em `/settings/store` ou qualquer tela sensível ao escopo de loja escutam o evento e a alteração de `storeId`:
   - Verificam se o formulário possui alterações não salvas (`isDirty`).
   - Abortam requisições pendentes da loja anterior.
   - Limpam o cache local e reiniciam os estados de erro/sucesso.
   - Carregam os dados frescos da nova loja selecionada.
   - **Garantia anti-vazamento:** Nunca enviam dados submetidos para a Loja A utilizando o identificador da Loja B.

### 4.3. Design System e Acessibilidade
- Totalmente compatível com `@saas/ui` (`Card`, `Button`, `Input`, `Badge`, `Alert`, `EmptyState`, `Skeleton`).
- Conformidade com tema Claro e Escuro (Light/Dark mode) sem cores fixas fora dos tokens CSS de variáveis semânticas.
- Responsividade completa testada em 390px (mobile), 768px (tablet) e 1280px (desktop).

---

## 5. Propostas de Migration (Adiantamento Arquitetural — PENDING MIGRATION GATE)

Conforme as diretrizes da Fase 03C.3, **nenhuma migration é aplicada remotamente sem autorização expressa**. As funcionalidades que requerem novas estruturas relacionais estão detalhadas abaixo como propostas DDL versionadas e prontas para validação:

### 5.1. Proposta 1: Horários de Funcionamento Estruturados (`store_operating_hours`)
**Motivação Arquitetural:** Horários de atendimento de restaurantes e delivery possuem alta variabilidade (múltiplos turnos diários, pausas para almoço/troca de equipe, horários especiais de feriados). Armazenar em JSONB dificulta consultas SQL para saber em tempo real se uma loja está aberta, além de impossibilitar índices funcionais de horário.
```sql
-- PROPOSTA DE MIGRATION (PENDING APPROVAL)
CREATE TABLE IF NOT EXISTS public.store_operating_hours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6), -- 0=Domingo, 6=Sábado
  open_time TIME NOT NULL,
  close_time TIME NOT NULL,
  pause_start_time TIME NULL,
  pause_end_time TIME NULL,
  is_closed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_operating_hours_order CHECK (open_time < close_time),
  CONSTRAINT uq_store_day_shift UNIQUE (store_id, day_of_week, open_time)
);

CREATE INDEX IF NOT EXISTS idx_store_operating_hours_lookup
  ON public.store_operating_hours (tenant_id, store_id, day_of_week);
```

### 5.2. Proposta 2: Status Operacional Dinâmico (`store_operating_status`)
**Motivação Arquitetural:** Permite fechamento emergencial da cozinha (chuva, falta de insumos, excesso de pedidos no balcão) sem alterar os horários contratuais regulares de funcionamento.
```sql
-- PROPOSTA DE MIGRATION (PENDING APPROVAL)
CREATE TABLE IF NOT EXISTS public.store_operating_status (
  store_id UUID PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  is_paused BOOLEAN NOT NULL DEFAULT false,
  pause_reason TEXT NULL,
  pause_until TIMESTAMPTZ NULL,
  manual_override_closed BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL
);
```

### 5.3. Proposta 3: Identidade Visual e Branding (`merchant-branding`)
**Motivação Arquitetural:** Logotipos da empresa, banners de fachada das unidades e favicon personalizado exigem bucket próprio com políticas RLS distintas do cardápio (`catalog-images`), garantindo isolamento entre arquivos comerciais corporativos e mídias do cardápio.
```sql
-- PROPOSTA DE MIGRATION (PENDING APPROVAL)
INSERT INTO storage.buckets (id, name, public)
VALUES ('merchant-branding', 'merchant-branding', true)
ON CONFLICT (id) DO NOTHING;
```

---

## 6. Plano de Testes e Homologação

1. **Testes Unitários:**
   - Validação dos contratos Zod (`updateTenantInputSchema`, `updateStoreInputSchema`).
   - Normalização de telefones, CEPs e documentos brasileiros.
   - Simulação de concorrência com rejeição quando `updated_at` difere de `expectedUpdatedAt`.
2. **Testes Conectados (Supabase DEV):**
   - Criação de fixtures isoladas com prefixo único.
   - Atualização de tenant com usuário `owner` (sucesso 200).
   - Bloqueio de atualização de tenant com usuário `admin` (403 Forbidden).
   - Atualização de store com `admin` (sucesso 200).
   - Bloqueio cross-tenant e cross-store (404/403).
   - Disparo intencional de 409 Conflict ao enviar `expectedUpdatedAt` defasado.
   - Teardown com remoção estrita por UUID exato (zero resíduos).
3. **Testes End-to-End (Playwright):**
   - Jornada completa do comerciante navegando entre `/settings`, `/settings/company`, `/settings/store` e `/settings/orders`.
   - Modificação de dados da empresa e validação de persistência real.
   - Modificação de dados da loja e validação de persistência real.
   - Troca de loja ativa no header e verificação do isolamento dos campos.

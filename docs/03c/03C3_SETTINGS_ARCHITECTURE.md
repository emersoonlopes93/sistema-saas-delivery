# ADR 012 — Arquitetura da Central de Configurações Multi-Tenant: Empresa e Unidades (Fase 03C.3)

## 1. Contexto e Diagnóstico

Na transição para a Fase 03C.3, a interface administrativa em `apps/merchant-web` possuía uma rota básica `/settings` contendo apenas a navegação para `/settings/orders` (homologada na Fase 03C.1) e um card de placeholder (*"Mais configurações em breve"*).

### Problemas e Fragilidades Identificados
1. **Ausência de Segregação entre Empresa e Unidade:**
   - Comerciantes multi-unidade necessitam de clareza imediata entre o que é global à organização/empresa (razão social, CNPJ matriz, status da assinatura) e o que é específico da filial/unidade (nome fantasia da loja, telefone comercial / WhatsApp de atendimento, CNPJ da filial, endereço físico com CEP, logradouro, número, complemento, bairro, cidade e UF).
2. **Ausência de Endpoints de Atualização Parcial Segura:**
   - A API dispunha apenas de `GET /tenants/current` e `GET /stores` / `GET /stores/:storeId` / `POST /stores`. Não existiam rotas `PATCH /tenants/current` nem `PATCH /stores/:storeId` com semântica estrita de atualização parcial.
3. **Falta de Concorrência Otimista Obrigatória (Optimistic Locking):**
   - Em operações comerciais de delivery, múltiplos operadores e gerentes podem acessar a retaguarda simultaneamente. Sem bloqueio otimista obrigatório via `expectedUpdatedAt` e `UPDATE ... WHERE updated_at = :expectedUpdatedAt`, modificações concorrentes causariam sobrescrita silenciosa (*lost updates*).
4. **Risco de Vazamento entre Lojas Irmãs e Respostas Fora de Ordem (Store Switching Bleed):**
   - Na troca rápida de loja ativa no seletor global do header (`MerchantAdminShell`), respostas assíncronas antigas da Loja A poderiam chegar após a seleção da Loja B, ou campos não informados (como cidade/UF) poderiam receber defaults artificiais.
5. **Necessidade de Preservação das Configurações de Atendimento e Entrega:**
   - A tela `/settings/orders` e as regras de zonas de entrega e formas de pagamento da Fase 03C.1 devem ser preservadas integralmente e integradas à nova central.

---

## 2. Matriz Exaustiva de Campos e Escopos

| Campo | Entidade / Tabela | Tipo | Escopo | Existe no Banco? | Existe na API? | Consumido no Sistema? | Permissão RBAC Requerida | Precisa de Migration? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **id** | `tenants` | `UUID` (PK) | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Identificação global) | Somente leitura (Imutável) | Não |
| **name** | `tenants` | `TEXT` | Empresa | Sim | Sim (`GET/PATCH /tenants/current`) | Sim (Header, Contratos) | `tenant:update` (Owner) | Não |
| **slug** | `tenants` | `TEXT` (UNIQUE) | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (URLs públicas, Storefront) | Somente leitura (Imutável) | Não |
| **document** | `tenants` | `TEXT` | Empresa | Sim | Sim (`GET/PATCH /tenants/current`) | Sim (Faturamento, Assinatura) | `tenant:update` (Owner) | Não |
| **status** | `tenants` | `TEXT` | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Guards de Tenant) | Somente leitura (Imutável) | Não |
| **created_at** | `tenants` | `TIMESTAMPTZ` | Empresa | Sim | Sim (`GET /tenants/current`) | Sim (Auditoria) | Somente leitura | Não |
| **updated_at** | `tenants` | `TIMESTAMPTZ` | Empresa | Sim | Sim (`GET/PATCH /tenants/current`) | Sim (Lock otimista) | Automático via trigger DB | Não |
| **id** | `stores` | `UUID` (PK) | Unidade | Sim | Sim (`GET /stores/:storeId`) | Sim (Identificação da loja) | Somente leitura (Imutável) | Não |
| **tenant_id** | `stores` | `UUID` (FK) | Unidade | Sim | Sim (`GET /stores/:storeId`) | Sim (Isolamento multi-tenant) | Somente leitura (Imutável) | Não |
| **name** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET/PATCH /stores/:storeId`) | Sim (Seletor, Storefront) | `store:update` (Owner/Admin) | Não |
| **slug** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET /stores/:storeId`) | Sim (URL da loja no storefront) | Somente leitura (Imutável) | Não |
| **phone** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET/PATCH /stores/:storeId`) | Sim (Contato do cliente, Pedidos) | `store:update` (Owner/Admin) | Não |
| **document** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET/PATCH /stores/:storeId`) | Sim (Identificação fiscal local) | `store:update` (Owner/Admin) | Não |
| **address** | `stores` | `JSONB` | Unidade | Sim | Sim (`GET/PATCH /stores/:storeId`) | Sim (Cálculo de entrega, Local) | `store:update` (Owner/Admin) | Não |
| **address.street** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Logradouro da filial) | `store:update` (Owner/Admin) | Não |
| **address.number** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Número predial) | `store:update` (Owner/Admin) | Não |
| **address.complement**| `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Complemento) | `store:update` (Owner/Admin) | Não |
| **address.neighborhood**| `stores.address`| `TEXT` | Unidade | Sim | Sim | Sim (Bairro) | `store:update` (Owner/Admin) | Não |
| **address.city** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (Município) | `store:update` (Owner/Admin) | Não |
| **address.state** | `stores.address` | `VARCHAR(2)` | Unidade | Sim | Sim | Sim (UF) | `store:update` (Owner/Admin) | Não |
| **address.zipCode** | `stores.address` | `TEXT` | Unidade | Sim | Sim | Sim (CEP) | `store:update` (Owner/Admin) | Não |
| **settings** | `stores` | `JSONB` | Unidade | Sim | Sim (`GET /stores/:storeId`) | Sim (Timezone, Moeda) | `store:settings_manage` | Não |
| **status** | `stores` | `TEXT` | Unidade | Sim | Sim (`GET /stores/:storeId`) | Sim (Guards de Loja, Checkout) | Somente leitura (Imutável) | Não |
| **created_at** | `stores` | `TIMESTAMPTZ` | Unidade | Sim | Sim (`GET /stores/:storeId`) | Sim (Auditoria) | Somente leitura | Não |
| **updated_at** | `stores` | `TIMESTAMPTZ` | Unidade | Sim | Sim (`GET/PATCH /stores/:storeId`) | Sim (Lock otimista) | Automático via trigger DB | Não |
| **delivery_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout, Cardápio) | `store:settings_manage` | Não |
| **pickup_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout, Cardápio) | `store:settings_manage` | Não |
| **cash_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout) | `store:settings_manage` | Não |
| **card_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout) | `store:settings_manage` | Não |
| **pix_enabled** | `store_order_settings` | `BOOLEAN` | Atendimento | Sim | Sim (`GET/PUT /orders/settings`) | Sim (Checkout) | `store:settings_manage` | Não |
| **delivery_zones** | `delivery_zones` | Tabela | Atendimento | Sim | Sim (`/orders/delivery-zones`) | Sim (Taxas por bairro/zona) | `store:settings_manage` | Não |
| **operating_hours** | Proposta | Tabela Rel. | Unidade | Não | Não | Não | `store:settings_manage` | **Sim (Pendente)** |
| **operating_exceptions**| Proposta | Tabela Rel. | Unidade | Não | Não | Não | `store:settings_manage` | **Sim (Pendente)** |
| **operating_status** | Proposta | Tabela Rel. | Unidade | Não | Não | Não | `store:settings_manage` | **Sim (Pendente)** |
| **branding_assets** | Proposta | Tabela/Bucket| Híbrido | Não | Não | Não | `tenant:update` / `store:update`| **Sim (Pendente)** |

---

## 3. Decisões Arquiteturais, Semântica de Atualização Parcial e Segurança

### 3.1. Segregação de Responsabilidades, Guards e RBAC
- **Configurações da Empresa (`PATCH /tenants/current`):**
  - **Permissão exigida:** `Permissions.TENANT_UPDATE` (`tenant:update`).
  - **Papéis autorizados:** Exclusivamente `owner` e `super_admin`.
  - **Papéis bloqueados:** `admin`, `manager`, `cashier`, `attendant`, `kitchen`, `driver` recebem `HTTP 403 Forbidden`.
  - **Guards aplicados:** `AuthGuard`, `TenantGuard`, `PermissionsGuard`.
- **Configurações da Unidade (`GET /stores/:storeId` e `PATCH /stores/:storeId`):**
  - **Permissão exigida para escrita:** `Permissions.STORE_UPDATE` (`store:update`), restrita a `owner` e `admin`.
  - **Guards aplicados:** `AuthGuard`, `TenantGuard`, `PermissionsGuard` e `StoreGuard`.
  - **Proteção contra adulteração de parâmetro de URL (`x-store-id` vs `:storeId`):**
    - O `StoreGuard` valida que, se o cabeçalho `x-store-id` e o parâmetro de rota `:storeId` estiverem presentes, ambos **devem ser idênticos**. Qualquer tentativa de editar outra loja apenas alterando o `:storeId` na URL enquanto o contexto ativo (`x-store-id`) aponta para outra unidade é bloqueada imediatamente com `HTTP 403 Forbidden`.
    - Além disso, o `StoreGuard` e o `StoresService` validam `WHERE id = :storeId AND tenant_id = :tenantId`, impedindo leitura ou modificação de lojas de outros tenants.

### 3.2. Semântica de Atualização Parcial, Rejeição de Campos Desconhecidos e Transição de Dados Legados
Os contratos `updateTenantInputSchema` e `updateStoreInputSchema` utilizam `.strict()` do Zod:
- **Rejeição explícita de campos desconhecidos ou imutáveis:** qualquer chave fora da whitelist (como `id`, `slug`, `status`, `tenant_id`, `settings`, `created_at`, `updated_at`) resulta em `HTTP 400 Bad Request` (`unrecognized_keys` exposto em `formErrors`), garantindo que campos proibidos jamais sejam ignorados silenciosamente ou persistidos.
- **Distinção estrita de estado dos campos:**
  - **Campo ausente (`undefined`):** preserva o valor atualmente persistido no banco de dados (não é incluído no objeto `patch` enviado ao PostgreSQL).
  - **Campo explicitamente `null` (ou string vazia convertida para `null` nos campos anuláveis `document`, `address` e subchaves de `address`):** limpa apenas aquele campo específico. O campo `phone` de loja não permite `null` quando informado, pois telefone comercial é requisito operacional da unidade.
  - **Campo válido informado:** valida, normaliza para o formato canônico e atualiza.
  - **Merge parcial de `address` (RFC 7396 JSON Merge Patch) e integridade do endereço resultante:** ao enviar um objeto parcial em `address` (ex.: `{ number: "2000", complement: null }`), a função `mergeAddress` preserva todas as chaves existentes não mencionadas (`street`, `neighborhood`, `city`, `state`, `zipCode`), remove apenas as chaves com `null` e atualiza as chaves informadas. Nenhum dado cadastral (como cidade `"São Paulo"` ou UF `"SP"`) é inventado pelo frontend ou pelo backend. Em seguida, `assertValidMergedAddress` verifica que, se o endereço resultante não for `null`, ele **obrigatoriamente** possui `city` não vazia e `state` (UF brasileira válida de 2 letras); qualquer patch que remova `city` ou `state` deixando outras chaves de endereço órfãs é rejeitado com `HTTP 400 BadRequestException`.
- **Estratégia de transição para dados legados (Frontend e Backend):**
  - As validações estritas de dígitos verificadores de CPF/CNPJ (`isValidCPF`, `isValidCNPJ`), formato de telefone com DDD (`normalizeBrazilianPhone`, 10 ou 11 dígitos) e CEP (`normalizeCEP`, 8 dígitos) incidem **exclusivamente sobre os campos efetivamente modificados e enviados na mutação**.
  - Tanto na API quanto no formulário `/settings/store` (`phoneChanged = trimmedPhone !== (originalStore.phone || '')`), um telefone legado de 8 ou 9 dígitos não modificado permanece preservado e jamais bloqueia atualizações independentes de nome, documento ou endereço. Se o usuário alterar explicitamente o telefone para um valor inválido, a alteração é rejeitada no formulário e na API.

### 3.3. Controle de Concorrência Otimista Obrigatório (`expectedUpdatedAt`)
Como `PATCH /tenants/current` e `PATCH /stores/:storeId` são rotas novas introduzidas na Fase 03C.3 (sem clientes legados dependentes da ausência de versão):
1. O campo `expectedUpdatedAt` é **obrigatório** nos contratos `updateTenantInputSchema` e `updateStoreInputSchema`, validado como timestamp ISO 8601 com offset (`z.string().datetime({ offset: true })`).
2. O serviço executa verificação rápida (*fast-path*) em microssegundos (`versionMatches`) e, em seguida, executa o **UPDATE condicional atômico** no PostgreSQL:
   ```sql
   UPDATE public.tenants
   SET ...
   WHERE id = :tenantId AND updated_at = :expectedUpdatedAt
   RETURNING ...;
   ```
   O timestamp `updated_at` é atualizado de forma autoritativa pelo trigger `BEFORE UPDATE` (`public.handle_updated_at()`) do PostgreSQL.
3. Em caso de duas gravações verdadeiramente concorrentes com a mesma versão inicial, o lock de linha do PostgreSQL serializa o `UPDATE`: a primeira transação atualiza `updated_at` e retorna `200 OK`; a segunda encontra `0` linhas com o `updated_at` antigo (`updated === null`) e lança `HTTP 409 ConflictException`.

### 3.4. Auditoria, Minimização de PII e Fronteira de Atomicidade
1. **Verificação explícita de erro na inserção:**
   - Todas as chamadas a `admin.from('audit_logs').insert(...)` inspecionam `{ error }` e capturam exceções.
   - A resposta de `PATCH /tenants/current` e `PATCH /stores/:storeId` inclui o metadado `audit: { recorded: boolean }`, refletindo fielmente se o registro de auditoria foi gravado (`true`) ou se falhou (`false`). O sistema nunca afirma que uma alteração foi auditada quando a inserção falhou.
2. **Preservação do resultado da mutação:**
   - Como o `UPDATE` na tabela principal (`tenants` ou `stores`) e o `INSERT` em `audit_logs` ocorrem via duas chamadas PostgREST distintas (sem transação compartilhada), se a gravação do log de auditoria falhar após o `UPDATE` já ter sido confirmado, a API **não** retorna erro 500 enganoso (o que faria o cliente acreditar que os dados não foram salvos e provocar falso conflito 409 na tentativa seguinte). Em vez disso, registra o erro estruturado no logger do servidor e retorna o recurso atualizado com `audit: { recorded: false }`.
3. **Proposta para garantia transacional futura (sem aplicar DDL nesta fase):**
   - Caso seja exigida atomicidade estrita entre `UPDATE` e `audit_logs`, a solução arquitetural recomendada para uma fase futura é encapsular a atualização + inserção em `audit_logs` em uma função RPC `SECURITY DEFINER` (`update_tenant_with_audit` / `update_store_with_audit`) ou em um trigger `AFTER UPDATE` no PostgreSQL.
4. **Minimização de dados pessoais (LGPD / PII):**
   - Documentos (CPF/CNPJ) e telefones nunca são gravados em texto claro em `audit_logs`: a função `maskSensitive` preserva apenas os 2 últimos dígitos (`************81`).
   - Para o endereço (`address`), o log de auditoria registra apenas a lista de subchaves modificadas (`address_changed_keys`), sem duplicar logradouros ou números residenciais/comerciais no histórico de auditoria.

---

## 4. Arquitetura do Frontend e Blindagem na Troca de Loja

### 4.1. Estrutura de Rotas e Navegação
- `/settings`: Hub Central de Configurações com cards para **Dados da empresa**, **Dados da unidade** e **Atendimento e entrega** (`/settings/orders`).
- `/settings/company`: Formulário de edição da empresa com bloqueio otimista e modo somente-leitura para papéis sem `tenant:update`.
- `/settings/store`: Formulário de edição da unidade ativa com endereço estruturado opcional (sem preenchimento artificial de cidade ou UF).

### 4.2. Blindagem contra Respostas Antigas e Troca Rápida de Unidade
Em `apps/merchant-web/src/app/settings/store/page.tsx` (e de forma análoga para o tenant em `company/page.tsx`):
1. **Cancelamento imediato (`AbortController`) + Identificador monotônico (`loadSeqRef` / `saveSeqRef`):**
   - Cada carregamento (`loadData`) ou salvamento (`handleSubmit`) instancia um `AbortController` próprio, aborta qualquer requisição anterior em andamento e incrementa um contador monotônico de sequência.
2. **Validação tripla antes de aplicar qualquer resposta ao estado:**
   - Uma resposta de carregamento ou de salvamento só pode alterar o estado do componente se:
     - `!controller.signal.aborted`;
     - `seq === loadSeqRef.current` (ou `saveSeqRef.current`);
     - `targetStoreId === activeStoreIdRef.current` e `data.id === targetStoreId`;
     - `data.tenant_id === activeTenantIdRef.current`.
3. **Barreira de renderização (`isStoreMatched`):**
   - Ao trocar de Loja A para Loja B, `resetFormFields()` limpa imediatamente `originalStore` e os campos em memória, e a guarda de renderização `originalStore?.id === storeId && originalStore?.tenant_id === tenantId` exibe `<LoadingState />` até que os dados da Loja B sejam confirmados. Jamais um formulário carregado para a Loja A é exibido sob a Loja B.

---

## 5. Revisão da Migration Proposta (`20261109000000_store_operating_hours_and_status.sql` — NÃO APLICADA)

O arquivo `supabase/migrations/proposals/20261109000000_store_operating_hours_and_status.sql` permanece estritamente como **proposta não executada** e foi revisado para cobrir integralmente os requisitos operacionais:

1. **Consistência entre `tenant_id` e `store_id`:**
   - Garante `UNIQUE (tenant_id, id)` em `public.stores` e utiliza chaves estrangeiras compostas `FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores (tenant_id, id) ON DELETE CASCADE` em todas as três tabelas propostas (`store_operating_hours`, `store_operating_exceptions`, `store_operating_status`), tornando impossível vincular um horário ou status de uma loja a outro `tenant_id`.
2. **Prevenção de intervalos sobrepostos (intra-semana e virada de sábado para domingo):**
   - Utiliza a extensão `btree_gist` com duas colunas geradas:
     - `weekly_minute_range int4range` (minutos desde domingo 00:00, `0..11520`) com a restrição `excl_store_operating_hours_no_overlap`, impedindo turnos conflitantes no mesmo dia ou na virada de noite de domingo a sábado;
     - `wrapped_weekly_minute_range int4range` (onde `day_of_week = 0` é projetado em `+10080` minutos, `7 * 1440`) com a restrição `excl_store_operating_hours_no_sunday_wrap_overlap`, impedindo sobreposição entre turnos de sábado com `spans_next_day = true` que invadem a madrugada de domingo (ex.: sáb 22:00–dom 02:00 -> `[9960, 10200)`) e turnos iniciados no próprio domingo (ex.: dom 01:00–06:00 -> `[10140, 10440)`).
3. **Horários que atravessam a meia-noite:**
   - Suportados nativamente via `spans_next_day BOOLEAN NOT NULL DEFAULT false`. Quando `spans_next_day = false`, exige `open_time < close_time`; quando `spans_next_day = true` (ex.: 18:00 às 02:00), exige `close_time <= open_time` e projeta o término do intervalo no dia seguinte (`+ 1440` minutos) dentro do `weekly_minute_range` e do `wrapped_weekly_minute_range`.
4. **Dias fechados sem horários artificiais e exclusão mútua com turnos abertos:**
   - `open_time` e `close_time` são anuláveis (`TIME NULL`), com constraint `chk_operating_hours_closed_nulls` exigindo que `is_closed = true` tenha `open_time IS NULL AND close_time IS NULL`, sem necessidade de inventar horários fictícios para dias sem expediente.
   - As restrições `excl_store_operating_hours_closed_vs_open` (`EXCLUDE USING gist (store_id WITH =, day_of_week WITH =, (CASE WHEN is_closed THEN 1 ELSE 0 END) WITH <>)`) e `excl_store_operating_exceptions_closed_vs_open` impedem que um marcador de dia fechado (`is_closed = true`) coexista com turnos abertos (`is_closed = false`) no mesmo dia/data para a mesma loja.
5. **Exceções de calendário:**
   - Tabela `public.store_operating_exceptions` modelada para feriados, fechamentos programados em datas específicas (`exception_date DATE`) ou turnos extraordinários, com a mesma validação de `is_closed` e `spans_next_day`.
6. **Defaults e compatibilidade com lojas existentes:**
   - `store_operating_status` possui `schedule_enforced BOOLEAN NOT NULL DEFAULT false`, backfill idempotente (`INSERT INTO public.store_operating_status (store_id, tenant_id) SELECT id, tenant_id FROM public.stores ON CONFLICT DO NOTHING`) e trigger `provision_store_operating_status_after_insert`. Lojas já existentes continuam operando sem interrupção até que ativem a grade de horários.
7. **RLS e Permissões:**
   - `ENABLE ROW LEVEL SECURITY` combinado com `REVOKE ALL ... FROM PUBLIC, anon, authenticated` e `GRANT ALL ... TO service_role`, mantendo o modelo fail-closed do projeto em que toda leitura/escrita passa pelos guards da API NestJS.
   - O bucket proposto `merchant-branding` é configurado como privado (`public = false`), com limite de 2 MiB, MIME restrito (`image/png`, `image/jpeg`, `image/webp`) e escrita exclusiva via `service_role` na API.
8. **Impacto no Checkout e no Controle Operacional:**
   - Quando a migration for autorizada em fase futura, `PublicCatalogService` (exibição de badge Aberto/Fechado no cardápio) e `OrdersService.createPublicOrder` (bloqueio autoritativo de checkout fora do expediente) avaliarão na seguinte ordem de precedência, usando o fuso horário da unidade (`stores.settings->>'timezone'`, padrão `America/Sao_Paulo`):
     1. `stores.status = 'active'`;
     2. `store_operating_status.manual_override_closed = false` e `(is_paused = false OR pause_until <= now())`;
     3. Se `schedule_enforced = true`: verifica `store_operating_exceptions` para a data local atual (e eventual turno `spans_next_day` iniciado na véspera); na ausência de exceção, verifica `store_operating_hours` para o `day_of_week` atual (e turno `spans_next_day` da véspera).

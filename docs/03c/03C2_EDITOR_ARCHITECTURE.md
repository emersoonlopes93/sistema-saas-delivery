# ADR 011 — Arquitetura do Editor Integrado de Produtos e Gate Transacional (Fase 03C.2)

## 1. Contexto e Diagnóstico

A gestão de catálogo do SaaS Delivery anteriormente dependia de telas fragmentadas:
- O comerciante precisava cadastrar um produto básico em um modal;
- Em seguida, localizar o item na listagem e abrir modais separados para adicionar variantes/tamanhos;
- Navegar para outra tela ou modal para gerenciar imagem de produto;
- Navegar para a tela de complementos ou acionar modais isolados para associar grupos e opções;
- Configurar manualmente a disponibilidade e sobreposição de preços por loja.

Na auditoria independente de integridade, identificou-se que a tentativa anterior de publicação utilizava um fallback não-transacional caso a função de banco não existisse. No PostgREST/Supabase HTTP API, requisições separadas não possuem rollback atômico. Portanto, qualquer falha durante gravações sequenciais (seeding de variantes de loja seguido de update do status) causava estado parcialmente gravado.

## 2. Decisões Arquiteturais e Defesas de Segurança

### 2.1. Eliminação da Falsa Atomicidade (Princípio Fail-Closed)
- **Eliminação de Fallback Silencioso:** Se a função transacional PostgreSQL `publish_catalog_product` não estiver implantada no banco de dados, o backend **não** tenta simular atomicidade com queries independentes. Ele falha de forma controlada e segura (`HTTP 503 ServiceUnavailableException` com a mensagem: *"Publicação atômica indisponível: a função transacional de banco de dados (publish_catalog_product) não está implantada. A publicação foi bloqueada para evitar gravações parciais não atômicas."*).
- **Rollout Controlado:** A execução do fluxo sequencial legado fica estritamente restrita a ambientes onde a variável `ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=true` seja explicitamente configurada (como em testes E2E controlados de desenvolvimento), emitindo alerta de segurança em log.

### 2.2. Proposta de Migração Transacional PostgreSQL
- **Localização:** [`supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql`](file:///C:/Projetos/Sistema-SaaS/supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql) (aguardando autorização para aplicação).
- **Segurança da RPC:**
  - `SECURITY DEFINER` com `SET search_path = ''` (imunidade total a search_path hijack).
  - Execução revogada de `PUBLIC`, `anon` e `authenticated`. Concedida exclusivamente a `service_role`.
  - O NestJS API atua como gateway autoritativo de aplicação, validando JWT (`AuthGuard`), tenant (`TenantGuard`), loja ativa (`StoreGuard`), permissões RBAC (`catalog:update`), entitlements do plano ativo (`RequireModule('catalog')`) e rate limits antes de chamar a RPC com a chave de serviço.
  - Acesso direto de clientes via Data API do Supabase é bloqueado.
- **Ordem Hierárquica de Locks (Prevenção de Deadlocks):**
  1. `catalog_products FOR UPDATE` (lock exclusivo da linha do produto)
  2. `catalog_categories FOR SHARE` (lock compartilhado da categoria para impedir inativação concorrente)
  3. `catalog_variants FOR SHARE` (lock compartilhado das variantes para validação de preços)
  4. `catalog_product_groups FOR SHARE` (lock compartilhado dos grupos para validação de complementos obrigatórios)
  5. `catalog_store_variants ... ON CONFLICT DO NOTHING` (seeding transacional de disponibilidade na loja)
  6. `UPDATE catalog_products SET status = 'active', updated_at = now()` (transição atômica final)
- **Rollback Garantido:** Como a função executa dentro de uma única transação PostgreSQL, qualquer exceção disparada aborta a transação e reverte todas as alterações.

### 2.3. Centralização das Transições de Status
- **Blindagem do Endpoint Legado (`PUT /catalog/products/:id`):**
  - Utiliza `updateProductInputSchema` onde `status` é opcional e **não** possui valor padrão (`default('draft')`). Atualizações que omitem o status preservam rigorosamente o status atual do produto (eliminando rebaixamento involuntário de produtos ativos).
  - Se um cliente tentar passar `status: 'active'`, o endpoint legado redireciona internamente para o mesmo gate autoritativo de publicação (`publishProduct`), impedindo bypass das validações.
  - Produtos arquivados (`status: 'archived'`) têm qualquer alteração rejeitada (`HTTP 400`).

### 2.4. Concorrência Otimista de Ponta a Ponta
- Tanto `PUT /catalog/products/:id` quanto `POST /catalog/products/:id/publish` aceitam `expectedUpdatedAt`.
- O frontend mantém o timestamp da revisão original e envia `expectedUpdatedAt`. Se o registro no banco tiver sido alterado em outra sessão, o backend rejeita com `HTTP 409 ConflictException` antes de realizar qualquer gravação.
- O editor captura o conflito 409 e alerta o usuário sem sobrescrever as alterações remotas nem perder o rascunho local em memória.

### 2.5. Idempotência Verificável na Criação
- `POST /catalog/products` aceita `id: UUID` gerado no cliente (`clientDraftId`).
- Caso o produto já exista com esse ID:
  - Se pertencer a outro tenant: rejeita com `HTTP 409 ConflictException`.
  - Se pertencer ao mesmo tenant e os dados centrais (nome e categoria) coincidirem: reconhece como retry legítimo / idempotente e retorna o produto existente.
  - Se pertencer ao mesmo tenant com dados divergentes (ex.: nome ou categoria diferentes): rejeita com `HTTP 409 ConflictException ('O identificador informado já pertence a outro produto com dados divergentes')`.

### 2.6. Isolamento e Limitações na Edição de Produtos Ativos
- **Status Ativo Preservado:** Edições de produtos ativos nunca rebaixam o produto para rascunho.
- **Fronteira Arquitetural de Staging:** O schema de banco de dados atual não possui tabelas de staging de agregado (`catalog_product_drafts`). Portanto, alterações imediatas em variações ou complementos de um produto ativo aplicam-se diretamente ao catálogo persistido. Essa limitação está documentada e não é simulada como transacional. Uma fase futura (Fase 03D / versionamento de catálogo) poderá introduzir ramificações completas de rascunho.

### 2.7. Modelo de Três Camadas de Rascunho
1. **Camada 1 — Em memória (`isDirty`):** Indica alterações no formulário ainda não salvas no servidor.
2. **Camada 2 — Backup local de recuperação (`localStorage`):**
   - Chave escopada por usuário, empresa, loja e produto: `saas_draft:${userId}:${tenantId}:${storeId}:${productId}`.
   - Debounce de 500ms com cancelamento imediato de timers e anulação de referências ao sincronizar com o servidor (`markServerSynced`), prevenindo regravações tardias de dados já salvos.
   - Armazena dados básicos (nome, categoria, descrição, código interno e clientDraftId).
3. **Camada 3 — Estado Confirmado pelo Servidor:** Estado retornado após confirmação HTTP da API.

---

## 3. Estado Atual de Homologação

| Componente | Estado | Detalhes |
| :--- | :--- | :--- |
| **Editor Visual e UX** | **Implementado e Validado** | Stepper em 5 seções, Preview comercial, Desktop 1280px, Tablet 768px, Mobile 390px, Temas Light e Dark. |
| **Testes Unitários da API** | **Aprovados (43/43)** | Cobertura total de validações, concorrência, idempotência, segurança e blindagem de endpoints legados. |
| **Testes Conectados (DEV)** | **Aprovados** | Validação conectada contra PostgreSQL no Supabase DEV comprovando ausência da RPC e comportamento Fail-Closed. |
| **Testes E2E (Playwright)** | **Aprovados** | Suítes `product-editor.spec.cjs`, `authenticated-flow.spec.cjs` e `public-auth.spec.cjs` passando integralmente. |
| **RPC Transacional PostgreSQL** | **Proposta Revisada** | Arquivo `supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql` pronto para homologação. |
| **Publicação em Produção** | **Bloqueada por Dependência** | Operação em modo Fail-Closed até a aprovação e execução da migração de banco pelo proprietário. |
| **Fase 03C.2** | **Aguardando Aprovação** | Código da branch pronto para PR; aplicação de migration pendente de autorização. |

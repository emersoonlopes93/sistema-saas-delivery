# ADR 011 — Arquitetura do Editor Integrado de Produtos e Gate Transacional (Fase 03C.2)

## 1. Contexto e Diagnóstico

A gestão de catálogo do SaaS Delivery anteriormente dependia de telas fragmentadas:
- O comerciante precisava cadastrar um produto básico em um modal;
- Em seguida, localizar o item na listagem e abrir modais separados para adicionar variantes/tamanhos;
- Navegar para outra tela ou modal para gerenciar imagem de produto;
- Navegar para a tela de complementos ou acionar modais isolados para associar grupos e opções;
- Configurar manualmente a disponibilidade e sobreposição de preços por loja.

Na auditoria independente de integridade, identificou-se que a tentativa anterior de publicação utilizava um fallback não-transacional caso a função de banco não existisse. No PostgREST/Supabase HTTP API, requisições separadas não possuem rollback atômico. Portanto, qualquer falha durante gravações sequenciais causava estado parcialmente gravado.

Além disso, auditorias subsequentes identificaram:
1. Possibilidade de bypass do gate transacional via `POST /catalog/products` ao aceitar `status: active` na criação;
2. Ausência de validação de status de loja ativa na proposta de RPC;
3. Locks determinísticos incompletos sobre variações, grupos e opções;
4. Risco de ativação acidental do fallback legado em ambientes de produção.

---

## 2. Decisões Arquiteturais e Defesas de Segurança

### 2.1. Eliminação da Falsa Atomicidade (Princípio Fail-Closed e Bloqueio em Produção)
- **Eliminação de Fallback Silencioso:** Se a função transacional PostgreSQL `publish_catalog_product` não estiver implantada no banco de dados, o backend **não** tenta simular atomicidade com queries independentes. Ele falha de forma controlada e segura (`HTTP 503 ServiceUnavailableException` com a mensagem: *"Publicação atômica indisponível: a função transacional de banco de dados (publish_catalog_product) não está implantada. A publicação foi bloqueada para evitar gravações parciais não atômicas."*).
- **Bloqueio Incondicional em Produção:** Se `NODE_ENV === 'production'` ou `APP_ENV === 'production'`, o fallback não-transacional é **estritamente proibido** no runtime e falha na inicialização do módulo (`onModuleInit`), mesmo se a flag de override estiver presente.
- **Rollout Restrito a Testes Isolados:** A execução do fluxo sequencial legado fica estritamente restrita a ambientes onde `ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=true` seja explicitamente configurado em desenvolvimento/testes locais, emitindo alerta de segurança em log.

### 2.2. Proposta de Migração Transacional PostgreSQL
- **Localização:** [`supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql`](file:///c:/Projetos/Sistema-SaaS/supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql) (aguardando autorização para aplicação).
- **Status:** **PROPOSTA NÃO APLICADA** (Nenhuma DDL ou migration foi executada no banco de dados DEV ou produção).
- **Segurança da RPC e Posicionamento de Schema:**
  - Posicionada no schema `public` para compatibilidade com o RPC HTTP do PostgREST sob `service_role`.
  - Execução expressamente revogada de `PUBLIC`, `anon` e `authenticated`. Concedida exclusivamente a `service_role`.
  - Tentativas diretas de invocação por clientes PostgREST recebem 401/403/404. O NestJS atua como gateway autoritativo de aplicação, validando JWT (`AuthGuard`), tenant (`TenantGuard`), loja ativa (`StoreGuard`), permissões RBAC (`catalog:update`), entitlements do plano ativo (`RequireModule('catalog')`) e rate limits antes de invocar a RPC.
  - `SECURITY DEFINER` com `SET search_path = ''` (imunidade total a search_path hijack).
- **Significado do Parâmetro `p_actor_id`:**
  - Identificador opcional de metadados de auditoria repassado pelo gateway autenticado. Não é utilizado pelo banco de dados como prova de autorização para RLS, evitando vulnerabilidade de personificação.
- **Validação de Loja Ativa:**
  - A RPC valida `stores.status = 'active'`, impedindo a publicação vinculada a lojas suspensas ou inativas.
- **Ordem Hierárquica de Locks:**
  1. `catalog_products FOR UPDATE` (lock exclusivo da linha do produto)
  2. `catalog_categories FOR SHARE` (lock compartilhado da categoria)
  3. `catalog_variants FOR SHARE ORDER BY id ASC` (locks determinísticos ordenados)
  4. `catalog_product_groups FOR SHARE ORDER BY group_id ASC` (locks ordenados de associações)
  5. `catalog_modifier_groups FOR SHARE ORDER BY id ASC` (locks de grupos de complementos vinculados)
  6. `catalog_modifier_options FOR SHARE ORDER BY id ASC` (locks de opções ativas vinculadas)
  7. `catalog_store_variants ... ON CONFLICT DO NOTHING` (seeding transacional de disponibilidade na loja)
  8. `UPDATE catalog_products SET status = 'active', updated_at = now()` (transição atômica final)
- **Análise de Deadlocks e Concorrência:**
  - A ordenação acima previne deadlocks entre publicações simultâneas.
  - Para concorrência com outros endpoints de escrita direta (ex.: atualização isolada de variantes), o backend NestJS implementa estratégia de retentativa transitória com jitter (até 3 tentativas para `40P01` e `40001`), mapeando falhas persistentes para `HTTP 409 ConflictException`.
- **Coerência de Regras Comerciais com Storefront e Checkout:**
  - A categoria vinculada deve estar ativa (`active = true`).
  - Ao menos 1 variação ativa com preço válido (`price_cents >= 0`). Nenhuma variação com preço nulo ou negativo.
  - Grupos de complementos associados devem estar ativos (`active = true`) com limites consistentes (`min_quantity <= max_quantity`).
  - Se `min_quantity > 0`, a capacidade máxima somada das opções ativas deve ser $\ge min\_quantity$, prevenindo que o produto chegue ao checkout em estado impossível de ser comprado.
  - Todas as opções ativas devem possuir `price_cents >= 0`.
  - Seeding automático de disponibilidade garantido para a loja ativa.

### 2.3. Blindagem de Criação e Transições de Status
- **Bloqueio de Criação com Status Não-Rascunho (`POST /catalog/products`):**
  - O contrato `productInputSchema` e o método `createProduct()` agora exigem estritamente `status: 'draft'`.
  - Tentativas de criar produtos diretamente como `'active'`, `'archived'` ou `'inactive'` são rejeitadas com `HTTP 400 BadRequestException ('Novo produto deve ser criado exclusivamente como rascunho (draft). Para ativá-lo, utilize a rota de publicação.')`.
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

## 3. Estado Atual de Homologação e Matriz Pós-Migration

### 3.1. Quadro de Componentes

| Componente | Estado | Detalhes |
| :--- | :--- | :--- |
| **Editor Visual e UX** | **Implementado e Validado** | Stepper em 5 seções, Preview comercial, Desktop 1280px, Tablet 768px, Mobile 390px, Temas Light e Dark. |
| **Bypass Prevention (POST)** | **Implementado e Validado** | Rejeição estrita de status `active`/`archived`/`inactive` no contrato e no service NestJS. |
| **Testes Unitários da API** | **Aprovados (49/49)** | Cobertura total de validações, concorrência, deadlocks, idempotência, segurança e blindagem de produção. |
| **Testes Conectados (DEV)** | **Aprovados em Fixture Isolada** | Validação conectada contra DEV comprovando ausência da RPC, modo Fail-Closed e integridade de constraints. |
| **Testes E2E (Playwright)** | **Aprovados** | Suítes `product-editor.spec.cjs`, `authenticated-flow.spec.cjs` e `public-auth.spec.cjs` passando integralmente. |
| **RPC Transacional PostgreSQL** | **Proposta Revisada** | Arquivo `supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql` pronto. |
| **Publicação em Produção** | **Bloqueada por Dependência** | Operação em modo Fail-Closed até a aprovação e execução da migração de banco pelo proprietário. |
| **Fase 03C.2** | **Aguardando Autorização da Migration** | Código pronto; aplicação remota aguardando autorização explícita do proprietário. |

### 3.2. Matriz de Homologação Pós-Aplicação da Migration em DEV

Esta matriz de 17 pontos deve ser executada assim que a migration transacional for autorizada e aplicada no ambiente de DEV:

1. **Publicação válida:** Produto completo (categoria ativa, variação com preço $\ge 0$, loja ativa) $\rightarrow$ Retorna 200 com status `'active'` e seeding confirmado em `catalog_store_variants`.
2. **Produto incompleto:** Produto sem variações ativas ou com preço negativo $\rightarrow$ Rejeita com 400 sem modificar status.
3. **Loja inativa:** Loja com `status = 'inactive'` $\rightarrow$ Rejeita com 400 (`'A loja informada não está ativa para publicação de produtos'`).
4. **Tenant cruzado:** Tentativa de publicar produto informando `tenant_id` diferente $\rightarrow$ Rejeita com 403 Forbidden.
5. **Loja cruzada:** Loja pertencente a outro tenant $\rightarrow$ Rejeita com 403 Forbidden.
6. **Chamada direta por usuário comum:** Chamada à RPC via Supabase Data API usando JWT `anon` ou `authenticated` $\rightarrow$ Rejeita com 401/403 (permissão de execução revogada).
7. **Falha após inserção de disponibilidade:** Simulação de erro durante o processo $\rightarrow$ Confirmação de ausência de registros órfãos em `catalog_store_variants`.
8. **Rollback completo:** Violação relacional em qualquer etapa reverte 100% das alterações da transação PostgreSQL.
9. **Duas publicações simultâneas:** Execução concorrente de publicação para o mesmo produto $\rightarrow$ Uma obtém lock exclusivo e vence; a outra recebe 409 Conflict ou é serializada determinística.
10. **Alteração simultânea de categoria:** Desativação da categoria concorrentemente à publicação $\rightarrow$ Lock compartilhado na categoria detecta inativação e aborta publicação com rollback.
11. **Alteração simultânea de variação:** Remoção concorrente da única variação $\rightarrow$ Lock compartilhado detecta ausência de variação ativa e aborta.
12. **Alteração simultânea de grupo de complemento:** Modificação concorrente nos limites do grupo $\rightarrow$ Locks determinísticos garantem avaliação consistente do agregado.
13. **Timeout e retry transitório:** Emissão de erro `40P01` (deadlock) ou `40001` $\rightarrow$ Backend executa retry automático de até 3 tentativas.
14. **Repetição da publicação (Idempotência):** Publicar produto já ativo com payload idêntico $\rightarrow$ Operação idempotente e consistente.
15. **Atualização de produto ativo:** `PUT /catalog/products/:id` em produto ativo preserva o status e valida concorrência otimista.
16. **Verificação do Storefront:** Produto ativo reflete imediatamente na listagem pública do catálogo da loja ativa.
17. **Verificação dos preços no checkout:** Cálculo de checkout (`calculateCatalogPrice`) executa perfeitamente sobre o agregado recém-publicado sem discrepâncias de centavos.

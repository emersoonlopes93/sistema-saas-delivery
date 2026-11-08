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
- **Bloqueio Incondicional em Produção:** Se `NODE_ENV === 'production'` ou `APP_ENV === 'production'`, o fallback não-transacional é **estritamente proibido**; a inicialização do módulo (`onModuleInit`) falha se a flag estiver presente nesse ambiente.
- **Fallback Excepcional de Teste (gate fechado em 03C.2, commit posterior a `d9f193c`):** a execução não transacional fica isolada no método privado `legacyNonTransactionalPublish`, alcançável por **um único caminho**, que exige TODAS as condições:
  1. A RPC está comprovadamente ausente (`PGRST202`, ou `42883` cuja mensagem cite `publish_catalog_product`; um `42883` de função aninhada não conta);
  2. `NODE_ENV === 'test'` (execução de teste isolada; `development` não basta);
  3. `ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH === 'true'` (comparação exata);
  4. Nem `NODE_ENV` nem `APP_ENV` valem `production`;
  5. O motivo é registrado em log (`isolated_test_env_with_flag`), sem dados sensíveis.
  A regra está centralizada em `CatalogService.nonTransactionalFallbackPolicy()`. O E2E (`playwright.config.cjs`) define `NODE_ENV=test` e valida apenas a jornada visual/funcional — **não** é prova de publicação transacional.
- **Resposta inesperada da RPC (falha corrigida):** antes, `{ data: null, error: null }` podia atingir o fallback. Agora, quando a RPC não retorna erro, o payload precisa provar a publicação: objeto (não array), `id === productId`, `tenant_id === tenantId` e `status === 'active'`. Caso contrário → `HTTP 500` ("A publicação não pôde ser confirmada..."), **sem fallback**. Erros de permissão (403), concorrência (409), negócio (400), não encontrado (404) e erros PostgreSQL inesperados (500) também nunca acionam o fallback.

### 2.2. Migração Transacional PostgreSQL Aplicada em DEV
- **Localização:** [`supabase/migrations/20261108151230_publish_catalog_product_atomic_rpc.sql`](file:///c:/Projetos/Sistema-SaaS/supabase/migrations/20261108151230_publish_catalog_product_atomic_rpc.sql).
- **Status:** **APLICADA EM DEV** (Registrada na versão `20261108151230` no Supabase DEV `zuysaglsyixtxszmrlex`).
- **Segurança da RPC e Posicionamento de Schema:**
  - Posicionada no schema `public` para compatibilidade com o RPC HTTP do PostgREST sob `service_role`.
  - Execução expressamente revogada de `PUBLIC`, `anon` e `authenticated`. Concedida exclusivamente a `service_role`.
  - Tentativas diretas de invocação por clientes PostgREST recebem 401/403 (código PostgreSQL 42501). O NestJS atua como gateway autoritativo de aplicação, validando JWT (`AuthGuard`), tenant (`TenantGuard`), loja ativa (`StoreGuard`), permissões RBAC (`catalog:update`), entitlements do plano ativo (`RequireModule('catalog')`) e rate limits antes de invocar a RPC.
  - `SECURITY DEFINER` com `SET search_path = ''` (imunidade total a search_path hijack).
- **Significado do Parâmetro `p_actor_id`:**
  - **Não utilizado nesta fase.** O parâmetro existe na assinatura proposta (com `DEFAULT NULL`), mas o corpo da função não o lê e o backend **não o envia**. Fica reservado para auditoria futura; quando adotado, deverá vir exclusivamente do usuário autenticado no contexto do backend. Nunca é prova de identidade ou autorização.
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
  - Para concorrência com outros endpoints de escrita direta (ex.: atualização isolada de variantes), a ordem de locks **não** previne deadlocks, pois esses fluxos não seguem a mesma ordem. O backend repete a chamada apenas para `40P01` e `40001`: até 3 tentativas no total, com **backoff linear sem jitter** (50 ms após a 1ª, 100 ms após a 2ª). `PT409` (conflito otimista) não é repetido. Falhas persistentes → `HTTP 409 ConflictException`.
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
- **Fronteira Arquitetural de Staging e Limites dos Locks:**
  - Os locks pessimistas (`catalog_products FOR UPDATE`, `catalog_categories FOR SHARE`, `catalog_variants FOR SHARE`, etc.) atuam como barreira estrita de isolamento ACID **durante a execução da transação da RPC**.
  - Uma vez concluída e commitada a transação, os locks são liberados pelo PostgreSQL. Portanto, um lock transacional **não** garante a validade perpétua do agregado caso transações independentes subsequentes alterem suas entidades dependentes (ex.: inativação posterior de uma categoria ou variação).
  - O runtime do sistema compensa essa fronteira através de filtros dinâmicos nas consultas do Storefront (`PublicCatalogService.menu` e `product`), que filtram categorias e variações inativas em tempo de leitura, impedindo a exibição ou compra de produtos cujas dependências foram inativadas.
  - O schema atual não possui tabelas de staging de agregado (`catalog_product_drafts`). Uma fase futura (Fase 03D / versionamento de catálogo) poderá introduzir ramificações completas de rascunho e regras de bloqueio relacional de dependências ativas.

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
| **Testes Unitários da API** | **Aprovados (62/62 na suíte unitária da API)** | 16 testes do gate fail-closed (respostas vazias/incompatíveis, ambientes, erros sem fallback). Validação da lógica autoritativa da API. |
| **Testes Conectados (DEV)** | **Aprovados (17/17 cenários)** | Matriz ADR 011 executada contra a RPC real no Supabase DEV. Fixtures isoladas e limpeza verificada (0 resíduos). |
| **Testes E2E (Playwright)** | **Aprovados sem Fallback** | Suíte `product-editor.spec.cjs` executada com a RPC real no PostgreSQL sem flag de fallback permissivo. |
| **RPC Transacional PostgreSQL** | **Aplicada em DEV** | Migration `20261108151230_publish_catalog_product_atomic_rpc.sql` ativa no banco DEV (`zuysaglsyixtxszmrlex`). |
| **Publicação em Produção** | **Pronta para Migration** | Operação em modo Fail-Closed; migration validada e documentada para aplicação segura em produção. |
| **Fase 03C.2** | **Homologada em DEV** | Todos os gates arquiteturais, transacionais, de segurança e UX aprovados. |

### 3.2. Resultados da Matriz de Homologação (17 Cenários ADR 011 em DEV)

A matriz foi executada integralmente contra o banco Supabase DEV (`zuysaglsyixtxszmrlex`) via [`apps/api/src/catalog-connected.test.ts`](file:///c:/Projetos/Sistema-SaaS/apps/api/src/catalog-connected.test.ts), diferenciando os tipos de teste e documentando rigorosamente o comportamento comprovado:

1. **Publicação válida [CONECTADO_POSTGRES]:** **APROVADO** — Produto completo (categoria ativa, variação com preço $\ge 0$, loja ativa) $\rightarrow$ Retornou 200 com status `'active'` e seeding confirmado em `catalog_store_variants`.
2. **Produto incompleto [CONECTADO_POSTGRES]:** **APROVADO** — Produto sem variações ativas $\rightarrow$ Rejeitado com 400 (`'Produto precisa ter ao menos uma variação ativa para ser publicado'`), status permaneceu `'draft'`.
3. **Loja inativa [CONECTADO_POSTGRES]:** **APROVADO** — Loja com `status = 'inactive'` $\rightarrow$ Rejeitado com 400 (`'A loja informada não está ativa para publicação de produtos'`).
4. **Tenant cruzado [CONECTADO_POSTGRES]:** **APROVADO** — Tentativa de publicar produto informando `tenant_id` divergente $\rightarrow$ Rejeitado com 403 Forbidden / 404 Not Found.
5. **Loja cruzada [CONECTADO_POSTGRES]:** **APROVADO** — Loja pertencente a outro tenant $\rightarrow$ Rejeitado com 403 Forbidden (`'Acesso negado para o tenant ou loja informada'`).
6. **Chamada direta anon e authenticated [CONECTADO_POSTGRES]:** **APROVADO** — Chamada direta à RPC via Data API testada explicitamente tanto com papel `anon` quanto com papel `authenticated` (sessão JWT real criada para usuário descartável). Ambos rejeitados pelo PostgreSQL com código `42501` (*permission denied for function*).
7. **Prevenção de escrita parcial na RPC [CONECTADO_POSTGRES]:** **APROVADO** — A RPC avalia a consistência relacional prévia antes de qualquer mutação. Produto associado a categoria inativa aborta antes do passo de seeding, comprovando **0 registros em `catalog_store_variants`** antes e depois da chamada.
8. **Preservação de status draft no PostgreSQL [CONECTADO_POSTGRES]:** **APROVADO** — Rejeição de publicação por violação de regra relacional mantém o status estritamente como `'draft'` no banco, sem transições parciais ou inconsistências.
9. **Duas publicações simultâneas [CONCORRENCIA_SESSOES]:** **APROVADO** — Duas publicações concorrentes do mesmo produto executadas via `Promise.allSettled`. **Ambas as respostas foram validadas** (ambas retornaram `status: 'active'`), com locks exclusivos `FOR UPDATE` serializando deterministicamente e verificação direta no banco confirmando **zero duplicações** em `catalog_store_variants`.
10. **Alteração simultânea de categoria [CONCORRENCIA_SESSOES]:** **APROVADO** — Concorrência real entre sessões independentes (`adminClient` inativando categoria em paralelo à chamada `publishProduct`). Verificado erro nulo da atualização (`deactResult.value.error === null`), confirmação direta no PostgreSQL de que a categoria ficou `active = false`, inspeção do produto no banco e verificação do runtime do Storefront (produtos com categoria inativa são omitidos da exibição).
11. **Alteração simultânea de variação [CONCORRENCIA_SESSOES]:** **APROVADO** — Concorrência real entre sessões independentes (`adminClient` desativando a variação em paralelo à publicação). Verificado `deactResult.value.error === null`, confirmação no PostgreSQL de `varInDb.active === false`, e confirmação de que o Storefront marca o produto como indisponível quando todas as variações estão inativas.
12. **Alteração simultânea de grupo de complemento [CONCORRENCIA_SESSOES]:** **APROVADO** — Concorrência real entre sessões independentes (`adminClient` inativando opção para reduzir capacidade abaixo do `min_quantity` do grupo em paralelo à publicação). Verificado `deactResult.value.error === null`, confirmação no banco de `optInDb.active === false` e avaliação consistente do agregado pelos locks PostgreSQL.
13. **Execução da rotina de retry transitório [UNITARIO_SERVICO]:** **APROVADO** — Execução real da rotina de retry testada: falha transitória com código `40P01` na 1ª tentativa executa retentativa automática e conclui com sucesso na 2ª tentativa (2 chamadas contabilizadas); persistência de erro por 3 tentativas esgota o teto e lança `ConflictException` (HTTP 409).
14. **Repetição da publicação (Idempotência) [CONECTADO_POSTGRES]:** **APROVADO** — Segunda publicação com produto já ativo $\rightarrow$ Retornou 200 idempotente e preservou integridade.
15. **Atualização de produto ativo [CONECTADO_POSTGRES]:** **APROVADO** — `PUT /catalog/products/:id` em produto ativo preservou status `'active'` e validou concorrência otimista via `expectedUpdatedAt` (rejeitando com HTTP 409 em timestamp defasado).
16. **Consulta ao endpoint público do Storefront [HTTP_STOREFRONT]:** **APROVADO** — Consulta às rotas públicas do storefront (`PublicCatalogService.menu` e `PublicCatalogService.product`). Produto recém-publicado e variações retornados com sucesso com flag `available: true` no menu público da loja.
17. **Precificação no checkout via serviço real [CONECTADO_POSTGRES]:** **APROVADO** — Precificação calculada pelo serviço real do checkout (`CatalogService.price` e `PublicCatalogService.price`) sobre o agregado publicado: Variação de R$ 30,00 (3.000¢) + Adicional de R$ 6,00 (600¢) = **3.600 centavos** (R$ 36,00 exatos).

**Limpeza Rigorosa de Fixtures por Identificadores Exatos:**
- **Suíte Conectada (`catalog-connected.test.ts`):** Exclusão baseada estritamente nos UUIDs gerados na execução (`exactTenantIds`, `exactStoreIds`, `exactCategoryIds`, `createdProductIds`, `createdVariantIds`, `createdGroupIds`, `createdOptionIds`, `createdSubscriptionIds`, `createdUserIds`). Verificação explícita do `error` em cada `DELETE` e em `adminClient.auth.admin.deleteUser`. Verificação residual no banco DEV = 0 produtos e 0 tenants desta execução.
- **Suíte E2E Playwright (`product-editor.spec.cjs`):** Teardown completo implementado no bloco `finally`, identificando o tenant criado para o usuário da execução e removendo ordenadamente `catalog_store_variants`, `catalog_product_groups`, `catalog_modifier_options`, `catalog_modifier_groups`, `catalog_variants`, `catalog_products`, `catalog_categories`, `store_order_settings`, `store_memberships`, `stores`, `tenant_memberships`, `subscriptions`, `tenants` e o usuário Auth com `expect(userDelErr).toBeNull()`. Resíduos no banco DEV após execução = 0.

### 3.3. Inventário de Tenants Históricos de E2E e Proposta de Limpeza

Uma auditoria somente-leitura identificou **11 tenants históricos** gerados por execuções anteriores do Playwright que não dispunham de teardown completo de dependências:

| UUID do Tenant | Nome do Tenant | Data de Criação |
| :--- | :--- | :--- |
| `3516554e-4156-4f38-896f-ad28f79b988f` | `Hamburgueria Premium 4d0482748eff` | 08/11/2026 06:16:43 UTC |
| `a8555101-dc85-4647-b281-ae8b33597c73` | `Hamburgueria Premium 87a832b691b7` | 08/11/2026 06:18:08 UTC |
| `fe58ad74-29cf-4aa0-916e-af87d3c9a338` | `Hamburgueria Premium 51666ee86988` | 08/11/2026 06:19:58 UTC |
| `0bdcb5d3-806d-429b-b3e8-7416c7ee43f9` | `Hamburgueria Premium 167e3306bff5` | 08/11/2026 06:25:18 UTC |
| `eceb281d-f226-40c2-a0df-e07dcfd468c5` | `Hamburgueria Premium b25771705524` | 08/11/2026 06:51:42 UTC |
| `50b16b79-1e12-42a9-8b69-0dd3123f4373` | `Hamburgueria Premium ffa1dcf35181` | 08/11/2026 07:25:33 UTC |
| `7b0c4cf4-59e9-4276-8889-c98f35f23e84` | `Hamburgueria Premium f82bd408198e` | 08/11/2026 07:32:34 UTC |
| `a43ab165-ba69-4996-80a8-00132ac602ae` | `Hamburgueria Premium 7537a3d8b5d1` | 08/11/2026 07:57:48 UTC |
| `9c3f7024-0aa0-41dc-ae07-3761a3a709fc` | `Hamburgueria Premium 58de933661ef` | 08/11/2026 14:47:53 UTC |
| `3dba3651-5ab1-4bb6-bd8f-8bc22f80281a` | `Hamburgueria Premium 55a680dcb313` | 08/11/2026 15:29:55 UTC |
| `6ea37609-38c1-4f5e-af53-89ccc496d06f` | `Hamburgueria Premium 27f7f6c3d45e` | 08/11/2026 15:51:49 UTC |

**Garantia de Não-Interferência:** Nenhum destes 11 registros foi alterado ou excluído.
**Proposta de Limpeza Separada para Autorização:** Criar script administrativo isolado de deleção referencial restrito a esta lista exata de 11 UUIDs, mediante aprovação prévia do proprietário.

### 3.4. Teardown Rigoroso de Imagens e Validação de Upload Ponta a Ponta

A auditoria identificou referências legadas a tabelas inexistentes (`image_cleanup_queue` e `catalog_images`) no teardown do Playwright. A correção foi implementada em conformidade com o schema real do Supabase DEV:

1. **Contrato Real da Tabela `public.catalog_image_cleanup`:**
   - Criada na migration `20261105162150_catalog_storage_cleanup.sql`.
   - Colunas: `tenant_id` (com FK `REFERENCES public.tenants(id) ON DELETE RESTRICT`), `object_path` (`UNIQUE`), `state` (`'pending' | 'completed' | 'failed'`), `attempts`, `next_attempt_at`, `last_error`.
   - O teardown do E2E agora remove as entradas de `public.catalog_image_cleanup` filtrando estritamente por `tenant_id = createdTenantId`, com verificação explícita de `{ error }` nulo e confirmação residual de 0 registros antes de excluir o tenant.
2. **Limpeza do Bucket Privado `catalog-images` no Supabase Storage:**
   - Eliminação de qualquer chamada `.catch(() => {})` silenciosa.
   - O teardown realiza coleta tríplice de caminhos: caminhos em `catalog_products.image_path`, caminhos em `catalog_image_cleanup.object_path`, e varredura paginada e recursiva de objetos em `catalog-images` pelo prefixo `${createdTenantId}/` (com suporte a lotes de 100 itens).
   - Chamada `admin.storage.from('catalog-images').remove(paths)` com asserção estrita `expect(removeErr).toBeNull()`.
   - Varredura pós-limpeza confirma **0 objetos residuais** no bucket privado para o prefixo da execução.
3. **Upload de Imagem Válida na Jornada E2E:**
   - O teste gera dinamicamente uma imagem PNG descartável de 1x1 pixel (`test-product-<unique>.png`) no diretório temporário do sistema operacional, com magic bytes válidos (`[137, 80, 78, 71, 13, 10, 26, 10]`).
   - O upload é acionado via input de arquivo (`input[type="file"]`) no editor integrado.
   - O teste intercepta e valida `POST /catalog/products/:id/image` (200/201, `uploaded: true`) e `GET /catalog/products/:id/image` (200, URL assinada Supabase).
   - A interface reage exibindo a imagem, o botão "Substituir foto" e o status "Foto cadastrada".
   - O teste comprova a decodificação real de pixels pelo navegador através da asserção `naturalWidth > 0`.
   - O checklist de qualidade autoritativo valida `Foto do produto` com mensagem `Foto cadastrada.`.
   - A prévia comercial renderiza a imagem real nos viewports desktop e mobile.
4. **Sincronização de Concorrência Otimista (`updated_at`):**
   - Os métodos `CatalogService.uploadImage` e `CatalogService.removeImage` agora retornam o `updated_at` atualizado da linha modificada em `catalog_products`.
   - O componente `SectionBasics` propaga o novo `updated_at` para `ProductEditor`, sincronizando `lastUpdatedAtRef.current` e evitando conflitos otimistas falsos (`409 Conflict`) no salvamento e publicação subsequentes.
5. **Auditoria da Fila de Limpeza e Isolamento Sem Dependência Frágil:**
   - **Auditoria de `catalog_image_cleanup`:** Consulta direta ao PostgreSQL DEV confirmou que os 143 registros existentes na tabela pertencem a outros tenants ativos do ambiente de desenvolvimento. Zero registros são órfãos (todos os `tenant_id` existem em `tenants`) e **zero registros pertencem aos 11 tenants históricos**. Essas 143 linhas foram integralmente preservadas, não havendo qualquer motivo ou autorização para sua exclusão.
   - **Desacoplamento do E2E:** A asserção frágil que exigia a existência perpétua de exatamente 11 tenants pré-existentes (`expect(historicalTenants).toBe(11)`) foi removida do teardown. A suíte agora valida estritamente a ausência de resíduos das entidades criadas pela própria execução (`remProds === 0`, `remTenants === 0`, `remCleanup === 0`, `remainingStorageFiles.length === 0`), garantindo que a suíte passe em qualquer ambiente (DEV, Staging, CI) mesmo após a higienização dos tenants legados.

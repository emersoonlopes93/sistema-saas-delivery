# ADR 011 — Arquitetura do Editor Integrado de Produtos (Fase 03C.2)

## 1. Contexto

A gestão de catálogo do SaaS Delivery anteriormente dependia de telas fragmentadas:
- O comerciante precisava cadastrar um produto básico em um modal;
- Em seguida, localizar o item na listagem e abrir modais separados para adicionar variantes/tamanhos;
- Navegar para outra tela ou modal para gerenciar imagem de produto;
- Navegar para a tela de complementos ou acionar modais isolados para associar grupos e opções;
- Configurar manualmente a disponibilidade e sobreposição de preços por loja.

Esse fluxo fragmentado gerava atrito operacional, aumentava o risco de produtos serem disponibilizados incompletos (sem variantes ou sem preço válido) e não oferecia visão comercial prévia do item no cardápio.

## 2. Decisão Arquitetural

Implementar uma experiência integrada e unificada de cadastro e edição de produtos, estruturada em:

1. **Páginas dedicadas de editor:** `/catalog/products/new` (criação) e `/catalog/products/[id]/edit` (edição), integradas ao `MerchantAdminShell` e respeitando RBAC (`catalog:create`, `catalog:update`, `catalog:manage_modifiers`) e entitlements de plano (`catalog`).
2. **Jornada em 5 seções progressivas:**
   - **Seção 1 — Informações Básicas:** Foto (upload com validação MIME/tamanho, preview e remoção com fila de limpeza), Nome, Descrição e Categoria com criação contextual inline via modal sem perder o formulário em andamento.
   - **Seção 2 — Tamanhos e Preços:** Gestão de múltiplas variantes (ex.: P, M, G ou Individual), preços canônicos em centavos de BRL com máscara monetária na UI, SKU opcional e status ativo.
   - **Seção 3 — Complementos:** Associação de grupos existentes e criação contextual de novos grupos e opções em modal sem sair do fluxo.
   - **Seção 4 — Disponibilidade por Loja:** Matriz de ativação por loja e sobreposição opcional de preços (price override em centavos).
   - **Seção 5 — Revisão e Publicação:** Checklist de prontidão em tempo real, prévia comercial realista e ações de salvar rascunho ou publicação atômica.
3. **Validação e Publicação Atômica no Servidor:**
   - Novo endpoint `POST /catalog/products/:id/publish`: valida o agregado completo no backend antes de alterar o status para `active`:
     - Existência e pertencimento ao `tenant_id` autenticado;
     - Categoria válida e ativa;
     - Pelo menos uma variação ativa com preço válido (`price_cents >= 0`);
     - Grupos de complementos associados íntegros (se `min_quantity > 0`, deve possuir opções ativas);
     - Seeding automático de disponibilidade na loja ativa se ainda não configurada;
   - Suporte a bloqueio otimista de concorrência (`expectedUpdatedAt`): previne sobreposição de edições simultâneas, retornando HTTP 409 Conflict em caso de dessincronização;
   - Proposta de RPC PostgreSQL transacional atômica preparada em `supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql` (`publish_catalog_product` com row-level lock `FOR UPDATE` e checagens agregadas).
   - Endpoint `GET /catalog/products/:id/readiness`: retorna avaliação estruturada dos critérios de publicação (bloqueantes, alertas e conformidade) para o checklist da UI.
4. **Blindagem de Endpoints Legados e Preservação de Status:**
   - `PUT /catalog/products/:id`: impede a ativação direta (`status: 'active'`) contornando as regras de prontidão (executa validação de prontidão antes de aceitar ativação);
   - Rejeição estrita de alterações em produtos arquivados (`status: 'archived'`);
   - Preservação de status de produtos ativos durante a edição: produtos ativos nunca sofrem demote temporário para `draft` ao salvar ou publicar.
5. **Modelo de Três Camadas para Rascunhos e Autosave:**
   - Distinção estrita entre:
     - `isDirty`: alterações locais em memória pendentes de envio ao servidor;
     - `localStorage` (`saas_draft:${tenantId}:${storeId}:${productId}`): cache local exclusivo para recuperação de desastres do navegador, com debounce e detecção de conflitos entre abas;
     - Estado confirmado pelo servidor: confirmado após resposta HTTP 200/201.
   - Idempotência na criação de produtos via UUID gerado pelo cliente (`clientDraftId`), prevenindo duplicações em cliques duplos, retentativas de rede ou reloads.
6. **Apresentação Comercial em Tempo Real:**
   - Componente `CommercialPreview` simula com fidelidade o card de item do cardápio público:
     - Foto real ou placeholder gastronômico estilizado;
     - Preço "A partir de R$ XX,XX" ou valor exato quando variante única;
     - Badge da categoria e indicativo de complementos;
     - Badge de disponibilidade na loja ativa.
7. **Design Mobile-First e Acessibilidade:**
   - Desktop: Layout fluido de duas colunas com formulário à esquerda e prévia fixa à direita.
   - Mobile e Tablet (390px, 768px): Stepper/abas com visualização focada por seção, ações de rodapé fixas e prévia acessível.
   - Suporte completo aos temas Light e Dark via tokens do `@saas/ui`.
   - Marcação semântica com `role="region"`, `aria-current="step"`, `role="status"` e acessibilidade via teclado.

## 3. Conformidade com Banco de Dados e Contratos

- **Nenhuma migração foi aplicada ao ambiente de desenvolvimento sem autorização:** Todas as entidades reutilizam as tabelas canônicas existentes (`catalog_products`, `catalog_categories`, `catalog_variants`, `catalog_product_groups`, `catalog_modifier_groups`, `catalog_modifier_options`, `catalog_store_variants`). Uma proposta de migração RPC transacional foi isolada em `supabase/migrations/proposals/` para avaliação futura.
- **Valores monetários:** Sempre persistidos e calculados como números inteiros em centavos (`price_cents`, `price_override_cents`), eliminando erros de arredondamento de ponto flutuante.
- **Isolamento Multi-Tenant:** Todas as operações impõem filtros `tenant_id` e `store_id` inferidos exclusivamente dos guards autenticados da API.

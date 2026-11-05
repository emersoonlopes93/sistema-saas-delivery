# REQUISITOS DO SISTEMA — PLATAFORMA SAAS DE GESTÃO PARA DELIVERY

---

## 1. REQUISITOS OBRIGATÓRIOS DA FUNDAÇÃO (FASE 00)

### 1.1. Multi-Tenancy & Segurança
- **[RF-001]** O sistema deve isolar dados no nível de Tenant (empresa/organização) e Store (unidade/loja).
- **[RF-002]** O backend deve validar e resolver o contexto do Tenant e da Loja ativa a partir do token de sessão autenticado (Supabase Auth) e das tabelas de associação (`tenant_memberships` e `store_memberships`).
- **[RF-003]** Todas as tabelas comerciais devem conter a coluna `tenant_id` e, quando relativas à operação local, `store_id`.
- **[RF-004]** O PostgreSQL deve aplicar Row Level Security (RLS) para impedir acesso indevido ou cruzamento de dados entre diferentes empresas.
- **[RF-005]** O frontend nunca deve utilizar chaves administrativas (`service_role`) do Supabase; apenas chave anônima pública (`anon_key`).

### 1.2. Autenticação & Usuários
- **[RF-006]** Suporte a cadastro de usuário (`signup`), autenticação (`login`) e logout via Supabase Auth.
- **[RF-007]** Perfis de usuário com vínculo único a um ID de autenticação (`profiles.id = auth.users.id`).
- **[RF-008]** Suporte para que um mesmo usuário pertença a mais de um Tenant ou Loja com diferentes funções (`roles`).

### 1.3. Onboarding Obrigatório
- **[RF-009]** Ao se cadastrar pela primeira vez, se o usuário não possuir vínculo com nenhum Tenant, ele deve ser conduzido ao fluxo de onboarding:
  1. Criação do Tenant (Nome da empresa, slug único, documento fiscal).
  2. Criação da primeira Loja (Nome da loja, slug, telefone, endereço básico).
  3. Criação da associação com papel de `owner` (Proprietário).
  4. Redirecionamento para o dashboard com o contexto da nova loja carregado.

### 1.4. Design System & Interface
- **[RF-010]** Suporte total a temas Light e Dark com persistência e alternância instantânea.
- **[RF-011]** **Regra Fundamental de Modais:** Todo formulário de criação/cadastro rápido (ex: cadastro de loja, categorias, produtos) deve abrir como um Modal padronizado (`ModalForm` / `Dialog`), mantendo o operador na mesma tela.
- **[RF-012]** Estados padronizados para todas as telas e listagens: `LoadingState`, `EmptyState` e `ErrorState`.
- **[RF-013]** Design responsivo com suporte a desktop, notebooks, tablets e smartphones.

---

## 2. REQUISITOS DO MVP COMERCIAL (FASE 01)

- **[RF-020]** Gestão de Cardápio: Categorias, Produtos, Variações (tamanhos) e Grupos de Complementos/Opcionais (com limites mínimos e máximos).
- **[RF-021]** Cardápio Digital Público (`storefront`): visualização por categorias, busca, seleção de complementos e cálculo de valor.
- **[RF-022]** Carrinho de Compras e Checkout: entrega a domicílio ou retirada no balcão, taxas de entrega por bairro/distância.
- **[RF-023]** Gestão de Pedidos (Kanban): colunas 'Novo', 'Em Preparo', 'Pronto para Entrega', 'Saiu para Entrega', 'Concluído' e 'Cancelado'.
- **[RF-024]** Alertas sonoros e visuais em tempo real no recebimento de novos pedidos.
- **[RF-025]** Dashboard comercial básico: total de vendas do dia, quantidade de pedidos, ticket médio e produtos mais vendidos.

---

## 3. REQUISITOS NÃO FUNCIONAIS (RNF)

- **[RNF-001] Desempenho:** Resposta das APIs principais de leitura em menos de 150ms.
- **[RNF-002] Confiabilidade:** Transações de banco com garantia ACID em operações de pedidos e financeiro.
- **[RNF-003] Manutenibilidade:** Monólito modular com código TypeScript estrito (`strict: true`) e contratos de interface desacoplados.
- **[RNF-004] Privacidade & Conformidade:** Preparação para conformidade com a LGPD (Lei Geral de Proteção de Dados), com minimização de dados sensíveis e logs de auditoria.

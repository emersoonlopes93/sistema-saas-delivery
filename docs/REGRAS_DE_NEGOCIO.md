# REGRAS DE NEGÓCIO — PLATAFORMA SAAS DE GESTÃO PARA DELIVERY

Na cota `free_quantity`, cada unidade selecionada consome uma unidade gratuita, inclusive múltiplas unidades da mesma opção; o limite não representa quantidade de opções distintas.

## Precificação do catálogo 02A

O servidor lê preço e regras persistidos, exige categoria/produto/variação ativos e disponibilidade da variação na loja, e não aceita total do cliente. Limites mínimos, máximos e por opção são validados; opções ausentes, repetidas, inativas ou alheias ao produto são rejeitadas. As unidades gratuitas de cada grupo são aplicadas primeiro às opções de menor preço, com desempate por ID, independentemente da ordem da requisição. Valores e soma são centavos inteiros de BRL; o preço específico da loja substitui o da variação quando presente.

---

## 1. HIERARQUIA ORGANIZACIONAL (TENANT E LOJAS)

- **[RN-001] Criação de Tenant:**
  - Todo novo tenant requer um proprietário (`owner`) inicial.
  - O `slug` do tenant deve ser único globalmente e formatado em kebab-case alfanumérico (ex: `pizzaria-do-mario`).
- **[RN-002] Multi-Unidade:**
  - Um tenant pode criar múltiplas lojas (`stores`).
  - Cada loja possui seu próprio endereço, fuso horário, telefone de contato, configurações de entrega e horários de funcionamento.
  - Os produtos e categorias podem ser vinculados à loja (`store_id`) ou herdados do catálogo global do tenant quando configurado.
- **[RN-003] Ativação e Suspensão de Tenant:**
  - Tenants com status `suspended` ou `canceled` não podem realizar operações em nenhuma de suas lojas. O acesso é redirecionado para a tela de cobrança ou aviso de suspensão.

---

## 2. USUÁRIOS, PAPÉIS E PERMISSÕES

- **[RN-010] Múltiplos Vínculos:**
  - Um mesmo e-mail/usuário pode ser membro de mais de um tenant (ex: um consultor ou franqueador) e possuir diferentes papéis em cada um.
- **[RN-011] Papéis Padrão (RBAC):**
  - `owner` (Proprietário): Acesso irrestrito a configurações fiscais, faturamento, membros e exclusão de lojas.
  - `admin` (Administrador): Gestão operacional, produtos, relatórios, funcionários e configurações da loja.
  - `manager` (Gerente): Operação diária, pedidos, estoque, caixa e cancelamentos.
  - `cashier` (Operador de Caixa): Abertura/fechamento de caixa, PDV e recebimento de pedidos.
  - `attendant` (Atendente): Recebimento e confirmação de pedidos.
  - `kitchen` (Cozinha): Visualização e atualização de status no KDS.
  - `driver` (Entregador): Visualização de entregas atribuídas e confirmação de entrega.
- **[RN-012] Prevalência de Permissões Granulares:**
  - Nenhuma regra crítica deve confiar unicamente no nome do papel. A verificação deve ser feita via permissão atômica (ex: `orders:cancel`, `finance:view_reports`, `settings:manage`).

---

## 3. CARDÁPIO E PRODUTOS (FUTURO MVP)

- **[RN-020] Precificação de Pizzas (Dois ou Mais Sabores):**
  - A loja pode configurar a regra de cálculo para pizzas divididas:
    - **Maior Preço (Padrão de mercado):** O valor da pizza meio a meio é igual ao sabor mais caro.
    - **Média Aritmética:** O valor é a média proporcional dos sabores.
- **[RN-021] Grupos de Opcionais:**
  - Cada grupo de opcionais define `min_quantity` e `max_quantity`.
  - Se `min_quantity > 0`, a seleção torna-se obrigatória para adicionar o item ao carrinho.
  - Podem existir adicionais gratuitos até um limite configurado (`free_quantity`), cobrando-se pelos excedentes.

---

## 4. GESTÃO DE PEDIDOS E CICLO DE VIDA

- **[RN-030] Ciclo de Vida do Pedido:**
  ```mermaid
  stateDiagram-v2
      [*] --> PENDING: Pedido Criado (Novo)
      PENDING --> ACCEPTED: Confirmado pelo Estabelecimento
      ACCEPTED --> PREPARING: Em Produção / Cozinha
      PREPARING --> READY: Pronto para Entrega / Retirada
      READY --> DISPATCHED: Saiu para Entrega (Delivery)
      READY --> DELIVERED: Entregue no Balcão (Takeaway)
      DISPATCHED --> DELIVERED: Confirmada Entrega ao Cliente
      PENDING --> CANCELED: Recusado ou Cancelado
      ACCEPTED --> CANCELED: Cancelado com Justificativa
  ```
- **[RN-031] Auditoria de Status:**
  - Toda transição de status gera um registro imutável em `order_status_history` contendo o status anterior, novo status, timestamp e o usuário responsável (ou indicação de sistema/cliente).

## Cardápio público 02B

A vitrine resolve o par de slugs no backend e só apresenta categorias ativas e produtos ativos. A disponibilidade e o preço de cada variação dependem da loja; complementos e totais são validados pelo motor de preços. O carrinho é revalidado ao ser aberto e não cria pedidos.
# Atualização 03A

O carrinho só é limpo após confirmação de pedido bem-sucedida. Valores são recalculados no servidor, reenvios usam idempotência por loja e o pedido preserva snapshots de itens, variações e complementos.

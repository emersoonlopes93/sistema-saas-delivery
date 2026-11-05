-- ==============================================================================
-- MIGRATION 00003: CARGA INICIAL DE PAPÉIS, PERMISSÕES, MÓDULOS E PLANOS
-- ==============================================================================

-- 1. PAPÉIS PADRÃO (ROLES)
INSERT INTO public.roles (id, code, name, description, is_system)
VALUES
    ('a0000000-0000-0000-0000-000000000001', 'super_admin', 'Super Administrador', 'Acesso global irrestrito à plataforma SaaS', true),
    ('a0000000-0000-0000-0000-000000000002', 'owner', 'Proprietário', 'Proprietário da empresa/tenant com controle total de faturamento e lojas', true),
    ('a0000000-0000-0000-0000-000000000003', 'admin', 'Administrador', 'Administrador geral da empresa e configurações operacionais', true),
    ('a0000000-0000-0000-0000-000000000004', 'manager', 'Gerente', 'Gerente de unidade e operações diárias', true),
    ('a0000000-0000-0000-0000-000000000005', 'cashier', 'Operador de Caixa', 'Operação de PDV, recebimentos e controle de caixa', true),
    ('a0000000-0000-0000-0000-000000000006', 'attendant', 'Atendente', 'Recepção e confirmação de pedidos', true),
    ('a0000000-0000-0000-0000-000000000007', 'kitchen', 'Cozinha', 'Operação de produção e KDS', true),
    ('a0000000-0000-0000-0000-000000000008', 'driver', 'Entregador', 'Despacho e confirmação de entrega de pedidos', true)
ON CONFLICT (code) DO NOTHING;

-- 2. MÓDULOS DO SISTEMA
INSERT INTO public.modules (id, key, name, description, is_active)
VALUES
    ('b0000000-0000-0000-0000-000000000001', 'core_saas', 'Núcleo Básico', 'Gestão de Tenant, Lojas, Usuários e Perfis', true),
    ('b0000000-0000-0000-0000-000000000002', 'catalog', 'Cardápio & Produtos', 'Categorias, produtos, variações e complementos', true),
    ('b0000000-0000-0000-0000-000000000003', 'orders', 'Gestão de Pedidos', 'Painel Kanban, alteração de status e notificações', true),
    ('b0000000-0000-0000-0000-000000000004', 'storefront', 'Cardápio Público Web', 'Vitrine digital para vendas diretas sem intermediários', true),
    ('b0000000-0000-0000-0000-000000000005', 'pos', 'PDV de Balcão', 'Ponto de venda ágil para pedidos presenciais', true),
    ('b0000000-0000-0000-0000-000000000006', 'kds', 'KDS de Cozinha', 'Monitor digital de produção em tempo real', true),
    ('b0000000-0000-0000-0000-000000000007', 'tables', 'Mesas e Comandas', 'Gestão de atendimento presencial e consumo local', true),
    ('b0000000-0000-0000-0000-000000000008', 'cash_control', 'Frente de Caixa', 'Abertura, fechamento, sangrias e suprimentos', true),
    ('b0000000-0000-0000-0000-000000000009', 'delivery_fleet', 'Gestão de Entregas', 'Roteirização, despacho e taxas de entregadores', true),
    ('b0000000-0000-0000-0000-000000000010', 'inventory', 'Controle de Estoque', 'Fichas técnicas, insumos, CMV e reposição', true),
    ('b0000000-0000-0000-0000-000000000011', 'finance', 'Gestão Financeira', 'Contas a pagar/receber, conciliação e DRE', true),
    ('b0000000-0000-0000-0000-000000000012', 'crm_loyalty', 'CRM & Fidelidade', 'Cupons, cashback, programa de fidelidade e campanhas', true),
    ('b0000000-0000-0000-0000-000000000013', 'integrations', 'Hub de Integrações', 'Conexão com iFood, WhatsApp e impressoras térmicas', true),
    ('b0000000-0000-0000-0000-000000000014', 'ai_agents', 'Inteligência Artificial', 'Atendente virtual WhatsApp e assistente gerencial', true)
ON CONFLICT (key) DO NOTHING;

-- 3. PLANOS COMERCIAIS
INSERT INTO public.plans (id, code, name, description, price, billing_cycle, is_active)
VALUES
    ('c0000000-0000-0000-0000-000000000001', 'starter', 'Plano Inicial', 'Ideal para estabelecimentos iniciando no delivery próprio', 99.00, 'monthly', true),
    ('c0000000-0000-0000-0000-000000000002', 'pro', 'Plano Profissional', 'Para restaurantes em crescimento que necessitam de PDV, KDS e Caixa', 199.00, 'monthly', true),
    ('c0000000-0000-0000-0000-000000000003', 'enterprise', 'Plano Enterprise', 'Solução completa com estoque, finanças, integrações e multi-loja', 349.00, 'monthly', true)
ON CONFLICT (code) DO NOTHING;

-- 4. ENTITLEMENTS (MÓDULOS POR PLANO)
-- Starter: core_saas, catalog, orders, storefront
INSERT INTO public.plan_entitlements (plan_id, module_id)
SELECT 'c0000000-0000-0000-0000-000000000001', id FROM public.modules
WHERE key IN ('core_saas', 'catalog', 'orders', 'storefront')
ON CONFLICT DO NOTHING;

-- Pro: Starter + pos, kds, cash_control, delivery_fleet, crm_loyalty
INSERT INTO public.plan_entitlements (plan_id, module_id)
SELECT 'c0000000-0000-0000-0000-000000000002', id FROM public.modules
WHERE key IN ('core_saas', 'catalog', 'orders', 'storefront', 'pos', 'kds', 'cash_control', 'delivery_fleet', 'crm_loyalty')
ON CONFLICT DO NOTHING;

-- Enterprise: Todos os módulos
INSERT INTO public.plan_entitlements (plan_id, module_id)
SELECT 'c0000000-0000-0000-0000-000000000003', id FROM public.modules
ON CONFLICT DO NOTHING;


# ROADMAP DE DESENVOLVIMENTO DO PRODUTO

> Atualização 02A.1: catálogo administrativo e validações multi-loja concluídos em desenvolvimento; evidências e limites em `STATUS_DO_PROJETO.md`. A Fase 02B não foi iniciada.

> Estado atual (05/11/2026): o proprietário validou manualmente cadastro, confirmação, login e onboarding; a validação específica do callback PKCE permanece não bloqueante. A Fase 02A foi validada em desenvolvimento; consultar `STATUS_DO_PROJETO.md`. A Fase 02B não foi iniciada. Os rótulos de fase abaixo são históricos.

> Nota de execução (2026-11-04): a implementação de autenticação, SSR e onboarding multi-tenant foi iniciada como Fase 01 de infraestrutura. A validação conectada permanece bloqueada até a configuração de um projeto Supabase de desenvolvimento; os módulos comerciais abaixo não foram antecipados.

> Atualização (2026-11-05): banco e isolamento foram validados em desenvolvimento; o encerramento da Fase 01 aguarda confirmação do callback de e-mail na mesma sessão e o primeiro commit. A Fase 02 permanece somente planejada em `docs/PLANEJAMENTO_FASE_02.md`.

---

## FASE 00 — FUNDAÇÃO INICIAL (FASE ATUAL AUTORIZADA)
- [x] Diagnóstico do ambiente e definição da stack comercial.
- [x] Elaboração do conjunto completo de documentos arquiteturais e estratégicos.
- [ ] Estruturação do Monorepo com Turborepo + pnpm + TypeScript unificado.
- [ ] Pacote `@saas/database`: Migrations SQL da fundação, tabelas multi-tenant e RLS.
- [ ] Pacote `@saas/contracts`: DTOs, schemas Zod e tipagens compartilhadas.
- [ ] Pacote `@saas/permissions`: Matriz RBAC e regras de resolução de permissões.
- [ ] Pacote `@saas/tenant`: Contexto multi-tenant e resolução de Store.
- [ ] Pacote `@saas/ui`: Design System com Light/Dark Mode, tokens CSS e modais padronizados.
- [ ] Aplicação `apps/api`: Backend NestJS modular com guards de autenticação e tenant.
- [ ] Aplicação `apps/merchant-web`: Painel Next.js com fluxo de autenticação e onboarding ponta a ponta.
- [ ] Validação prática: compilação de build, testes de isolamento e documentação em `STATUS_DO_PROJETO.md`.

---

## FASE 01 — MVP COMERCIAL (VENDA DIRETA)
- Gestão de Cardápio: Categorias, Produtos, Variações (Tamanhos) e Grupos de Complementos/Opcionais.
- Vitrine Pública (`storefront`): Cardápio digital web responsivo e personalizável.
- Carrinho de Compras, Cálculo de Frete e Checkout (Delivery / Balcão).
- Painel de Pedidos em formato Kanban com notificações visuais e sonoras.
- Histórico de pedidos e clientes.
- Dashboard comercial básico (faturamento diário, pedidos, ticket médio).

---

## FASE 02 — OPERAÇÕES DE LOJA
- PDV (Ponto de Venda de Balcão) para lançamento rápido de pedidos presenciais.
- KDS (Kitchen Display System): tela da cozinha em tempo real com separação por ilhas de preparo.
- Gestão de Caixa: abertura, fechamento, suprimentos e sangrias com conferência cega.

---

## FASE 03 — ENTREGAS E LOGÍSTICA
- Cadastro e gestão de entregadores próprios e parceiros terceirizados.
- Painel de despacho e atribuição de pedidos para entregadores.
- Taxas por bairro e por raio de distância em quilômetros.
- Relatório de repasse e conferência de taxas de entrega.

---

## FASE 04 — ESTOQUE E GESTÃO FINANCEIRA
- Cadastro de insumos e matérias-primas.
- Ficha técnica de produtos para baixa automática de estoque na confirmação do pedido.
- Cálculo de CMV (Custo de Mercadoria Vendida).
- Fluxo de caixa, contas a pagar e a receber.

---

## FASE 05 — MARKETING, CRM & FIDELIDADE
- Cupons de desconto com regras de uso e limites.
- Programa de Fidelidade e Cashback configurável por loja.
- Segmentação de clientes e histórico de compras.

---

## FASE 06 — INTEGRAÇÕES EXTERNAS
- Integração bidirecional com iFood (recebimento e sincronização de status).
- Integração com impressoras térmicas (protocolo ESC/POS e spooler).
- Integração com gateways de pagamento (Pix dinâmico com confirmação via webhook).

---

## FASE 07 — INTELIGÊNCIA ARTIFICIAL
- Agente conversacional no WhatsApp para atendimento e anotação de pedidos.
- Assistente gerencial com insights de faturamento e produtos com margem reduzida.

---

## FASE 08 — SUPER ADMIN SAAS AVANÇADO
- Motor de faturamento e cobrança recorrente por faixa de faturamento ou planos fixos.
- Gestão de inadimplência e licenciamento dinâmico de módulos.

> Atualiza??o 02A.2: navega??o administrativa e cat?logo separados por responsabilidade; o resultado efetivo das valida??es est? em `STATUS_DO_PROJETO.md`. A Fase 02B e o card?pio p?blico n?o foram iniciados.

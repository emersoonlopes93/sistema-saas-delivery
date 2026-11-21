# ROADMAP HISTÓRICO — PLATAFORMA SAAS DE GESTÃO PARA DELIVERY

> **Nota:** Este arquivo preserva o planejamento inicial e os registros históricos de 07/11/2026 originalmente mantidos em `docs/ROADMAP.md`.
> Para o estado oficial atualizado do produto, entregas integradas, implantações e pendências de homologação/ativação, consulte [`docs/ROADMAP.md`](ROADMAP.md) e [`STATUS_DO_PROJETO.md`](../STATUS_DO_PROJETO.md).

---

## Roadmap histórico (07/11/2026)

Os títulos históricos abaixo não representam o estado atual de execução. Evidência detalhada permanece em `STATUS_DO_PROJETO.md`.

| Estado histórico | Entrega |
| --- | --- |
| Concluída e validada em desenvolvimento | Fundação multi-tenant/Auth/onboarding (com callback PKCE específico pendente não bloqueante), catálogo, vitrine/carrinho, checkout/pedidos e Central Operacional 03B. |
| Implementada, evolução UX planejada | Dashboard, cadastro fragmentado de catálogo, configurações comerciais e zonas nominais de entrega. |
| Planejada — 03C | 03C.1 navegação/design system; 03C.2 editor de produto; 03C.3 configurações; 03C.4 áreas geográficas; 03C.5 endereçamento/checkout; 03C.6 dashboard/experiência pública. Ver `docs/03c/`. |
| Não iniciada à época | PDV/KDS, logística, financeiro/estoque, CRM, integrações, IA e administração SaaS avançada. |

---

## FASE 00 — FUNDAÇÃO INICIAL (Registro histórico)
- Diagnóstico do ambiente e definição da stack comercial.
- Elaboração do conjunto completo de documentos arquiteturais e estratégicos.
- Estruturação do Monorepo com Turborepo + pnpm + TypeScript unificado.
- Pacote `@saas/database`: Migrations SQL da fundação, tabelas multi-tenant e RLS.
- Pacote `@saas/contracts`: DTOs, schemas Zod e tipagens compartilhadas.
- Pacote `@saas/permissions`: Matriz RBAC e regras de resolução de permissões.
- Pacote `@saas/tenant`: Contexto multi-tenant e resolução de Store.
- Pacote `@saas/ui`: Design System com Light/Dark Mode, tokens CSS e modais padronizados.
- Aplicação `apps/api`: Backend NestJS modular com guards de autenticação e tenant.
- Aplicação `apps/merchant-web`: Painel Next.js com fluxo de autenticação e onboarding ponta a ponta.
- Validação prática: compilação de build, testes de isolamento e documentação em `STATUS_DO_PROJETO.md`.

## FASE 01 — MVP COMERCIAL (VENDA DIRETA)
- Gestão de Cardápio: Categorias, Produtos, Variações (Tamanhos) e Grupos de Complementos/Opcionais.
- Vitrine Pública (`storefront`): Cardápio digital web responsivo e personalizável.
- Carrinho de Compras, Cálculo de Frete e Checkout (Delivery / Balcão).
- Painel de Pedidos em formato Kanban com notificações visuais e sonoras.
- Histórico de pedidos e clientes.
- Dashboard comercial básico (faturamento diário, pedidos, ticket médio).

## FASE 02 — OPERAÇÕES DE LOJA
- PDV (Ponto de Venda de Balcão) para lançamento rápido de pedidos presenciais.
- KDS (Kitchen Display System): tela da cozinha em tempo real com separação por ilhas de preparo.
- Gestão de Caixa: abertura, fechamento, suprimentos e sangrias com conferência cega.

## FASE 03 — ENTREGAS E LOGÍSTICA
- Cadastro e gestão de entregadores próprios e parceiros terceirizados.
- Painel de despacho e atribuição de pedidos para entregadores.
- Taxas por bairro e por raio de distância em quilômetros.
- Relatório de repasse e conferência de taxas de entrega.

## FASE 04 — ESTOQUE E GESTÃO FINANCEIRA
- Cadastro de insumos e matérias-primas.
- Ficha técnica de produtos para baixa automática de estoque na confirmação do pedido.
- Cálculo de CMV (Custo de Mercadoria Vendida).
- Fluxo de caixa, contas a pagar e a receber.

## FASE 05 — MARKETING, CRM & FIDELIDADE
- Cupons de desconto com regras de uso e limites.
- Programa de Fidelidade e Cashback configurável por loja.
- Segmentação de clientes e histórico de compras.

## FASE 06 — INTEGRAÇÕES EXTERNAS (Registro histórico)
1. **99Food:** Integração oficial via Hub Multi-Provider (`integrations` dependente de `orders`).
2. **Motor de Alertas Operacionais Multi-Marketplace:** Camada dedicada de notificações operacionais em tempo real.
3. **iFood:** Conector adicional sobre a arquitetura do Hub.
4. **Gateways de pagamento / Pix dinâmico:** Conciliação automática via webhook de pagamento.
5. **Impressoras térmicas ESC/POS:** Spooler e impressão automática de comandas e cupons.

## FASE 07 — INTELIGÊNCIA ARTIFICIAL
- Agente conversacional no WhatsApp para atendimento e anotação de pedidos.
- Assistente gerencial com insights de faturamento e produtos com margem reduzida.

## FASE 08 — SUPER ADMIN SAAS AVANÇADO
- Motor de faturamento e cobrança recorrente por faixa de faturamento ou planos fixos.
- Gestão de inadimplência e licenciamento dinâmico de módulos.

---

### Notas Históricas Preservadas
- Atualização 02A.2: navegação administrativa e catálogo separados por responsabilidade; resultados em `STATUS_DO_PROJETO.md`.
- Fase 02B: vitrine e carrinho validados em desenvolvimento.
- Atualização 03A: checkout público, pedido transacional idempotente, rastreio por token e consulta administrativa com configurações de entrega validados em desenvolvimento.

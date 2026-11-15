# SISTEMA DE MÓDULOS E LICENCIAMENTO (ENTITLEMENTS)

O teste conectado 02A.1 confirmou bloqueio da API com plano temporário sem `catalog`, seguido de restauração do plano original. O identificador implementado é `catalog`; `digital_menu` não é o identificador do módulo nesta base.

## Catálogo 02A

As rotas de catálogo exigem o entitlement existente `catalog`, além de autenticação, tenant e loja ativos e permissões da matriz de código `@saas/permissions`. Leitura, criação, atualização e gestão de complementos têm permissões distintas. As tabelas de permissões do banco ainda não constituem fonte de autorização.

---

## 1. CONCEITO DE MÓDULOS & LICENCIAMENTO

O sistema adota uma arquitetura orientada a **Entitlements (Direitos de Uso)**.
Cada funcionalidade de alto nível do sistema é governada por um identificador de módulo (`module_key`).

### Regras Centrais:
1. **Bloqueio em Duas Camadas:** A desativação de um módulo não apenas oculta botões no frontend, mas **bloqueia sumariamente as rotas de backend** através de Guards NestJS (`@RequireModule('kds')` ou `@RequireModule('pos')`).
2. **Resolução de Licenças:** O acesso é concedido por:
   - **Plano Contratado:** O plano do Tenant já embute um conjunto padrão de módulos habilitados.
   - **Add-ons / Complementos:** Módulos avulsos contratados pelo cliente.
   - **Overrides Manuais:** Concessões temporárias ou de cortesia atribuídas pelo Super Admin SaaS (`tenant_entitlement_overrides`).

---

## 2. CATÁLOGO COMPLETO DE MÓDULOS

| Identificador (`key`) | Nome do Módulo | Descrição | Nível | Dependências |
|---|---|---|---|---|
| `core_saas` | Núcleo Básico | Gestão de Tenant, Lojas, Usuários e Perfis | Essencial | Nenhuma |
| `catalog` | Cardápio & Produtos | Categorias, produtos, variações, complementos | Essencial | `core_saas` |
| `orders` | Gestão de Pedidos | Painel Kanban, detalhe operacional com finanças gerenciais restritas por RBAC (`finance:view`), preferências por loja/usuário e notificações sonoras | Essencial | `catalog` |
| `storefront` | Cardápio Público | Vitrine web para pedidos diretos do cliente | Essencial | `catalog`, `orders` |
| `pos` | PDV de Balcão | Operação rápida de venda presencial e balcão | Avançado | `orders` |
| `kds` | Sistema de Cozinha | Monitor de pedidos em tempo real na cozinha | Avançado | `orders` |
| `tables` | Mesas e Comandas | Gestão de consumo local e QR Code na mesa | Avançado | `orders` |
| `cash_control` | Frente de Caixa | Abertura, fechamento, sangrias e suprimentos | Operacional | `orders` |
| `delivery_fleet` | Gestão de Entregadores | Roteirização, despacho e taxas por entregador | Operacional | `orders` |
| `inventory` | Controle de Estoque | Fichas técnicas, insumos, CMV e alertas | Gestão | `catalog` |
| `finance` | Gestão Financeira | Contas a pagar/receber, conciliação e DRE | Gestão | `orders` |
| `crm_loyalty` | CRM & Fidelidade | Cupons, cashback, histórico e campanhas | Marketing | `orders` |
| `integrations` | Hub de Integrações | Prioridade 1: 99Food; Prioridade 2: iFood; Prioridade 3: Gateways Pix; Prioridade 4: Impressoras ESC/POS | Conectividade | `orders` |
| `ai_agents` | Agentes de IA | Atendente virtual WhatsApp e assistente gerencial | Inovação | `integrations` |

---

## 3. ARQUITETURA TÉCNICA DE ENTITLEMENTS

```mermaid
flowchart LR
    REQ["Requisição do Usuário"] --> AUTH["AuthGuard (JWT)"]
    AUTH --> TENANT["TenantGuard (Valida Tenant & Store)"]
    TENANT --> ENTITLEMENT["EntitlementsGuard (Verifica Módulos Ativos)"]
    ENTITLEMENT -->|Permitido| HANDLER["Controller Handler"]
    ENTITLEMENT -->|Bloqueado| ERR["403 Forbidden: Módulo Não Licenciado"]
```

### Interface de Validação no Backend:
```typescript
@Controller('kds')
@UseGuards(JwtAuthGuard, TenantGuard, EntitlementsGuard)
@RequireModule('kds')
export class KdsController {
  // Rotas restritas para quem possui o módulo 'kds' ativo
}
```

## Storefront público 02B

Aplicação independente para descoberta de produtos, personalização e carrinho local. Consome exclusivamente a API pública e não possui chaves administrativas. Pagamento e pedidos permanecem fora do escopo.

---

## 4. EVOLUÇÃO PLANEJADA — MOTOR DE ALERTAS OPERACIONAIS (MVP-10.3)

Incremento **planejado** (ainda não implementado) acoplado aos módulos `orders` e `integrations`:

- **Catálogo de eventos:** `order.created`, `order.canceled`, `courier.arrived` e `integration.degraded`, com perfis sonoros e visuais configuráveis.
- **Sinalização de entregador de plataforma (`MARKETPLACE_COURIER_ARRIVED`):** disparo previsto quando `deliveryOwnership === 'marketplace'` e o gateway externo sinalizar `deliveryStatus === '130'` (entregador no local/coleta da 99Food). Os metadados logísticos já estão preservados pelo MVP-10.2 em `integration_external_orders.raw_payload_sanitized.logistics`.
- **Governança operacional:** preferências persistidas por loja/usuário, deduplicação multi-aba, políticas configuráveis de repetição e *snooze*, e contratos agnósticos prontos para 99Food e futuro conector iFood.

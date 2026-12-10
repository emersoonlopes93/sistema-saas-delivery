# MVP-21B — Mobile First: Catálogo e Gestão (status parcial)

> [!WARNING]
> **Entrega parcial, implementada somente localmente.** Nada aqui foi publicado, homologado fisicamente ou enviado ao remoto.
> Os blocos B (redesign), C (catálogo), E (configurações) e o APK **não foram concluídos** nesta etapa. Ver §6.

Baseline: `main` `e504e6b006bf7ea44df8122ad09623cf8701654a` (árvore `2f1997e3572aca58a122db7a6f89594ccd644e65`).
Branch: `feat/mvp21b-mobile-first-catalog-and-store-management` (worktree `C:\Projetos\Sistema-SaaS-MVP21B`; a árvore principal contém trabalho paralelo não commitado na branch `fix/mvp16d1-…` e não foi tocada).

## 1. Bloco A — Inventário

Entregue: [MATRIZ_PARIDADE_WEB_MOBILE.md](MATRIZ_PARIDADE_WEB_MOBILE.md) (primeira revisão; detalhamento por endpoint para Pedidos, Catálogo, Lojas, Horários, Áreas de entrega e Tenant; demais módulos no nível de controller).

## 2. Bloco D — Pedidos multicanal

### Causa investigada
- Banco: `orders.operational_status` possui `CHECK` em 7 valores; **não existem estados desconhecidos** que escapem do agrupamento do Mobile.
- API `listAdmin` não exclui marketplaces (filtra apenas tenant/loja/status/modalidade/busca).
- Mobile (baseline) consultava `GET /orders?active=true&limit=30` ordenado por `created_at desc` e agrupava **no cliente** em colunas por status. Com mais de 30 pedidos ativos, os **mais antigos ativos saem da janela** e somem do Kanban, ainda que existam e abram via notificação (`GET /orders/:id`). Pedidos de marketplace, que tendem a permanecer em `pending/accepted` enquanto outros avançam, são os mais afetados. O Web usa janela de 100.
- A paginação "Próxima" trocava a janela inteira, sem somar colunas.

> [!NOTE]
> **Limitação:** o ambiente local não reproduziu a ocorrência real do proprietário (não há dados reais). A causa acima é a única encontrada no código capaz de produzir o sintoma, comprovada por teste de regressão da paginação, mas **não está confirmada contra o ambiente DEV real**. Requer confirmação na homologação física.

### Correção local
- API: novo parâmetro opcional `source` em `GET /orders` (`storefront|pos|ifood|99food|marketplace`), aplicado no servidor **antes** da paginação; validação por lista fechada (400 em valores inválidos). Retrocompatível. Sem migration.
- Mobile: visão "Ativos" carrega todas as páginas de 100 (máx. 500, com aviso de truncamento); filtro por **Origem**; dedupe por id.
- Testes de regressão: `apps/api/src/mvp21b-orders-source-filter.test.ts` (filtro server-side antes de `range`, escopo tenant/loja) e `apps/merchant-mobile/src/order-list.test.ts` (>30 ativos, limite, dedupe).

## 3. Infraestrutura do cliente HTTP (suporte a imagens)

`apps/merchant-mobile/src/client.ts` agora suporta `FormData` (sem `Content-Type` fixo; o runtime define o boundary) e cabeçalhos extras **por lista permitida** (`Idempotency-Key`, `X-Idempotency-Key`, `If-Match`). `Authorization`, `x-tenant-id`, `x-store-id`, `x-pedehub-client` e `Content-Type` não podem ser sobrescritos. Mutações continuam sem retry automático e bloqueadas offline. Timeout configurável (`timeoutMs`). Lógica pura em `request-headers.ts` com 7 testes.

Câmera/galeria **não foram implementadas** (nenhuma dependência nova adicionada).

## 4. Contratos, migrations e dependências
- Contratos compartilhados: sem alteração. API: parâmetro de query novo e retrocompatível.
- Migrations: **nenhuma**. Dependências novas: **nenhuma**.

## 5. Testes
Resultados reais ao final do documento de encerramento (seção preenchida após a execução abaixo).

## 6. Pendências (não implementado)
- Bloco B: redesign, nova navegação (Início | Pedidos | Cardápio | Vendas | Mais), temas, skeletons, modularização de `screens.tsx`, melhoria de `DataState`/`useResource`.
- Bloco C: todo o gerenciamento de catálogo, imagens (câmera/galeria), combos, pizzas, etiquetas, vitrines.
- Bloco E: configurações da loja, horários, áreas de entrega touch-first. Bloqueio de contrato: `minOrderAmount`/`defaultPrepTimeMinutes` sem endpoint de escrita autoritativo.
- E2E, capturas de interface, APK DEV (SHA-256, assinatura), checklist físico completo.

## 7. Checklist de homologação física (parcial, desta entrega)
- [ ] Com >30 pedidos ativos no DEV, confirmar que todos aparecem no Kanban do Mobile.
- [ ] Pedido iFood/99Food visível na lista; filtro Origem funciona.
- [ ] Notificação continua abrindo o detalhe.

## 8. Resumo para Trello (não sincronizado)
MVP-21B parcial: inventário de paridade + correção de janela de pedidos + filtro de origem + cliente multipart. Redesign, catálogo, configurações e APK pendentes.

## 9. Resultados dos testes obrigatorios (execucao local)
- pnpm install --frozen-lockfile: OK
- pnpm -r run build: OK (exit 0)
- pnpm test: OK (exit 0)
- node scripts/check-env-docs.cjs: ENV_DOCS_CHECK_PASS
- git diff --check: OK
E2E, emulador e APK: nao executados.

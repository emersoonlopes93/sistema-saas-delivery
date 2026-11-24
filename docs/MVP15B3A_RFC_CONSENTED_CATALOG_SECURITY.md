# MVP-15B.3-A — RFC de segurança e contratos para edição assistida com consentimento

**Estado:** primeira etapa técnica, contratos e política puramente funcionais. **Não habilita edição.** Base de desenvolvimento: `main@18ac7a4b`. MVP-15B.2 permanece read-only.

## 1. Por que o 15B.2 não pode simplesmente receber POST/PUT

`PlatformAssistanceService.startOwnerReadOnly` emite uma sessão com `scope: 'read_only'`, validada a cada leitura via RPCs da migration `20261123120000_mvp15b2_platform_assisted_sessions.sql`. O merchant-web usa cookie HttpOnly e o `PlatformAssistanceReadController` só expõe GET em allowlist. O papel `platform_owner` não possui `tenant_memberships` do comerciante.

**Reutilizar o token de leitura, forçar role via cabeçalhos de request ou chamar `CatalogService` diretamente com tenantId vindo do browser configura quebra de isolamento.** O 15B.3 precisa de consentimento e token próprios, nunca do formato read-only.

## 2. Inventário do catálogo — descoberta de impacto entre lojas

A migration `20261105061526_catalog_foundation.sql` confirma:

| Tabela | Escopo |
| --- | --- |
| `catalog_categories` | `tenant_id` (compartilhada) |
| `catalog_products` | `tenant_id` (compartilhada) |
| `catalog_variants` | `tenant_id` (compartilhada) |
| `catalog_modifier_groups` / `catalog_modifier_options` | `tenant_id` (compartilhadas) |
| `catalog_product_groups` | `tenant_id` (associação compartilhada) |
| `catalog_store_variants` | `tenant_id + store_id` (disponibilidade/preço local) |

**Consequência:** editar nome, categoria, grupo ou preço-base de um produto em uma loja pode atingir outras lojas do mesmo tenant. **A seleção de unidade na tela não restringe o efeito da mutação.** Assim, a etapa A exige `impactScope='tenant_shared_catalog'` no pedido, `tenantSharedCatalogImpactAcknowledged=true` pelo owner/admin no aceite e nos grants. Um recurso de tabela compartilhada tem `resourceStoreId=null` no teste de política. Para edições exclusivamente da loja (como `catalog_store_variants`), planejar **outro escopo e nova avaliação**, não misturar silenciosamente.

## 3. Matriz de operações permitidas a serem solicitadas

| Ação no contrato | Serviço real previsto | Risco |
| --- | --- | --- |
| `catalog.category.create/update` | `CatalogService.create/update('catalog_categories')` | Organização do menu em todas as lojas |
| `catalog.product.create/update` | `createProduct/updateProduct` | Dados do produto e categoria compartilhados; atualizar preserva regras atuais |
| `catalog.variant.create/update` | `createVariant/updateVariant` | **Preço-base** de variante compartilhado. Consentimento específico `catalog.variant.update`, nunca incluso implicitamente em `catalog.product.update` |
| `catalog.modifier_group.create/update` | `create/update('catalog_modifier_groups')` | Regras de opções e quantidade |
| `catalog.modifier_option.create/update` | `create/update('catalog_modifier_options')` | **Preço de complemento** potencialmente alterado; escopo separado |
| `catalog.image.upload/remove` | `uploadImage/removeImage` | Storage, integridade, limites e órfãos |

**FORA da allowlist:** `catalog.product.publish`, `catalog.variant.availability`, associações globais produto↔grupos, exclusões em massa, limpar storage, pedidos, status de pedidos, caixas, pagamentos, split, reembolsos, financeiro, identidade/RBAC, integrações OAuth e billing. O contrato não suporta curingas `catalog.*`.

**Importante:** mesmo ações presentes no enum da etapa A **não são executáveis** nesta PR; precisam de rota específica, implementação transacional e homologação na etapa C. No primeiro rollout do C, iniciar por um subconjunto de baixo impacto (ex.: categoria/produto rascunho) antes de liberar variantes/preços/imagens. Ações de preço-base exigem aprovação granular + confirmação de impacto e teste por loja.

## 4. Contratos e política introduzidos nesta etapa

**Arquivo:** `packages/contracts/src/assisted-catalog-edit.ts`

- `requestAssistedCatalogEditSchema`: `tenantId`, `storeId`, `impactScope`, ticket opcional, motivo 10–500, ações únicas e explícitas, duração 5–30 min (padrão 15); rejeita `platformUserId` fornecido pelo browser e campos extras.
- `decideAssistedCatalogEditSchema`: aprovação com ações concretas e reconhecimento explícito de impacto entre lojas, ou rejeição com justificativa; não admite ampliar o escopo/duração pedido.
- `assistedCatalogEditGrantSchema` / `assistedCatalogEditSessionSchema`: vínculo imutável com request, operador, tenant, loja, aprovador, ações, prazo, revogação e scope `catalog_edit`, distinto do `read_only`.
- `assessAssistedCatalogEditApproval`: modelo puro de aprovação só por `owner/admin` com membership ativo no tenant e loja alvo, sem autoaprovação.
- `assessAssistedCatalogEditAccess`: somente `platform_owner` ativo com AAL2, assinatura habilitando catálogo, tenant e loja ativos, aprovador ainda válido, auditoria durável confirmada, vínculos completos request/grant/session/operador/tenant, TTL válido, ação exata, não revogado, relógio confiável.

**A política é defesa em profundidade, não autorização criptográfica.** Seus parâmetros são entradas *confiáveis* obtidas por middleware, Auth e banco. A etapa B/C deve conferir identidades/consentimento novamente **dentro de RPC transacional**, pois verificações somente em TypeScript têm risco TOCTOU.

## 5. Plano de armazenamento e endpoints para a etapa B

Proposta sujeita a revisão antes de criar uma migration real:

- `support_assistance_edit_requests`: id, tenant, loja de origem, scope tenant-wide, ticket, ator plataforma, pedido de ações e duração, status, reason, timestamps, idempotência.
- `support_assistance_edit_approvals`: id, request, aprovador usuário tenant, snapshot role/verificação atual, escopos aprovados, reconhecimento do catálogo compartilhado, decisão, expiração e auditoria append-only.
- `support_assistance_edit_sessions`: id, request, approval, operador, token hash (nunca texto puro), created/expires/revoked, fencing/version, ação e escopo imutáveis.
- `support_assistance_edit_audit`: before/after **redigidos**, correlação, token/session, autor e consentimento; inserção atômica com mutação.

Fluxos recomendados:
1. `POST /api/platform/assistance/edit-requests`: proprietário plataforma AAL2 cria solicitação, sem gerar permissão.
2. `GET /api/support/assistance/edit-requests`: usuário do tenant consulta **somente suas solicitações**.
3. `POST /api/support/assistance/edit-requests/:id/decision`: owner/admin da loja/tenant decide, com revalidação server-side.
4. `POST /api/support/assistance/edit-requests/:id/revoke`: owner/admin revoga.
5. `POST /api/platform/assistance/edit-requests/:id/open`: somente depois da aprovação, cria sessão curta de edição.
6. `POST /api/platform/assistance/edit-sessions/:id/revoke`: operador sai.
7. `POST/PUT /api/platform/assistance/edit-sessions/:id/catalog/... `: **etapa C**, allowlist explícita, nunca proxy arbitrário.

Não reutilizar `support_access_grants`: sua constraint `CHECK(scope='read_only')` deve permanecer. Não fazer UPDATE posterior em tabelas auditadas sem transação nem permitir `SECURITY DEFINER` executável por `anon` ou usuário de outra empresa.

## 6. Threat model resumido

| Ameaça | Medida obrigatória | Teste previsto |
| --- | --- | --- |
| IDOR entre tenants ou lojas | FKs compostas, contexto servidor, RLS, SQL transacional | Trocar UUID e headers; resposta 403 |
| Super Admin aprova sem lojista | Decisão deve nascer de membership owner/admin ativa | Autoaprovação bloqueada |
| Escopo ampliado ou wildcard | Enum fechado e subconjunto aprovado; duração não ampliável | POST malicioso rejected |
| Mudança entre lojas por catálogo compartilhado | Consentimento **tenant-wide** explícito e exibição de unidades impactadas | Loja A/B veem impacto esperado e autorizado |
| Expiração/revogação concorrente | Lock da sessão/grant no banco junto com UPDATE de catálogo e auditoria; relógio banco | Race revogar×gravar sob locks |
| Falsa auditoria | Persistir before/after sanitizados em **mesma transação** da escrita | Falha da auditoria provoca rollback |
| Sessão antiga read-only usada para POST | Tokens e sessão separados; scope estrito | POST com cookie 15B.2 retorna 403 |
| Operador removido, aprovador revogado ou entitlement expirado | Verificar estado ATUAL de ambas as identidades e assinatura | Reuso de sessão antiga bloqueado |
| Replay / CSRF / XSS | POST-only, tokens opacos hash, origem, SameSite, CSRF anti-replay, não URL/localStorage | E2E replay e origem inválida |
| Vazamento em logs ou Storage | Sem segredos/PII no audit; imagens e URLs com ACL | Inspeção de payload e bucket |

## 7. Critérios de conclusão desta PR (15B.3-A)

- Compilação do monorepo e todos os testes unitários/contratos verdes.
- Testes negativos de campos extras, wildcard, MFA AAL1, autoaprovação, loja/tenant cruzado, entidade compartilhada, grant adulterado, revogação e expiração.
- Nenhuma rota de escrita, migration aplicada, permissão nova no gateway read-only ou alteração em dados reais.
- Revisão de arquitetura para a etapa B, incluindo decisão de efeito compartilhado.
- Merge, aplicação de migration DEV, deploy e feature flag requerem gates separados.

**Próximo incremento após aprovação:** **MVP-15B.3-B** — solicitação, aprovação, revogação e auditoria *sem mutações do catálogo* em migrations/RPCs e endpoints isolados. Somente o 15B.3-C habilitará alterações nos recursos e após testes.

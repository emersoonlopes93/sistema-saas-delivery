# MVP-15B.3-B — Solicitação, consentimento e revogação (PR dependente)

**Não aplicado no Cloud DEV, não publicado e não ativado. Frontends incluídos, sem autorização para editar catálogo.** Base: commit `690363d6` da PR #44 (15B.3-A), PR dependente. A migração é uma **proposta**, em `supabase/migrations/proposals/20261124_mvp15b3b_consented_catalog_requests.sql`. Não pertence à sequência ativa do migrator.

## Fluxo implementado no backend (ativação bloqueada até migration aprovada)

1. `platform_owner` com MFA AAL2 autentica no Super Admin e chama `POST /api/platform/assistance/catalog-consent/requests`, passando `x-idempotency-key` UUID e corpo com `tenantId`, `storeId`, `impactScope:'tenant_shared_catalog'`, `reason`, `actions` específicas, `durationMinutes` 5–30, `ticketId` opcional.
2. RPC da API verifica operador ativo, loja do tenant ativo, ticket do tenant, escopos e idempotência. Persiste **somente solicitação pendente**, junto ao log imutável da plataforma. **Não cria sessão ou permite edição.**
3. Proprietário/admin real do tenant, autenticado com Supabase Auth/tenant membership, consulta `GET /api/support/assistance/catalog-consent/requests`; identidade/tenant vêm dos Guards, nunca do corpo.
4. `POST /api/support/assistance/catalog-consent/requests/:requestId/decision` concede **somente** ações solicitadas e duração menor ou igual à solicitada, com `tenantSharedCatalogImpactAcknowledged:true`, ou rejeita com motivo.
5. `POST /api/support/assistance/catalog-consent/requests/:requestId/revoke` permite revogação imediata pelo owner/admin; o backend e RPC verificam membership ativa. A concessão continua sem token de edição nesta etapa.
6. `GET /api/platform/assistance/catalog-consent/requests` lista apenas solicitações do operador atual para acompanhamento. Todos os retornos são `Cache-Control: private, no-store`.

**Importante:** `support_access_grants` legado continua `scope='read_only'`. O modo assistido do MVP-15B.2 continua com suas próprias RPCs, cookie, token e gateway apenas GET. Nenhum usuário de plataforma recebe `tenant_memberships` por este desenvolvimento.

## Gates de aprovação

- **B1 — Código & contratos:** build `pnpm -r build`, `pnpm test`, testes de controller/service, política de idempotência, cross-tenant e RLS/grants.
- **B2 — Revisão SQL:** gerar migração versionada com CLI oficial (versão conferida), revisar `SECURITY DEFINER`, `search_path=''`, `GRANT EXECUTE` somente a `service_role`, efeitos sobre Data API, concorrência e trilha de auditoria.
- **B3 — Banco descartável:** executar em PostgreSQL 17.11 com 40 migrations da `main` e 15B.3-A contratos; negar `anon`/`authenticated`, cross-tenant, usuário removido, autoaprovação, replay, timeout, revogação simultânea, falha de audit rollback.
- **B4 — DEV Cloud:** requer autorização expressa, separada da aprovação da PR. Não executar `apply_migration` com a proposta nem inventar que foi aplicada.
- **B5 — Frontend:** modal de solicitação no tenant do Super Admin e inbox em `/support/assistance` para owner/admin, acessível pelo suporte do merchant-web; **código incluído nesta PR**, ainda não homologado em navegador nem publicado.
- **B6 — Homologação E2E:** solicitações reais em ambiente isolado, MFA, recusa, consentimento tenant-wide, logs e revogação. Sem catálogo escrito até MVP-15B.3-C.

Observação importante: `catalog_products`, `catalog_categories`, variantes e modificadores têm `tenant_id`; alterar a partir de uma loja pode impactar todas as lojas do mesmo tenant. Aprovação requer reconhecimento explícito desse impacto. Preços-base e imagens devem receber homologação adicional.

**Nenhuma migração DEV, merge, deploy, flags, pagamento ou 99Food será alterado automaticamente.**

# MVP-15B.3 — Edição assistida de catálogo com consentimento verificável do lojista

> **Estado em 24/11/2026: IMPLEMENTADO, REVISADO (ATOMICIDADE/CONCORRÊNCIA/IDEMPOTÊNCIA/STORAGE) E HOMOLOGADO LOCALMENTE na branch `feat/mvp15b3-assisted-catalog-complete` (A + B + C), aguardando gates independentes de PR/merge na `main`, migrations #41/#42 no DEV e deploy.** O recurso permanece desligado por padrão via `ASSISTED_CATALOG_EDIT_ENABLED=false`.
> Mutações executam em transação PostgreSQL única (`execute_assisted_catalog_edit_atomic`) com revalidação de consentimento, aprovador, operador e entitlement, ordem consistente de locks, controle otimista `expectedUpdatedAt` (`P0409`), idempotência persistida e staging seguro em Storage antes da remoção da imagem anterior.

## 1. Princípios e escopo

- **Não impersonar clientes:** nunca gerar JWT Supabase do lojista, membership fictício ou token de tenant; manter `platform_owner` como operador de plataforma com MFA AAL2.
- **Consentimento explícito e comprovável:** owner/admin ativo do **mesmo** tenant aprova solicitação vinculada a `tenant_id`, `store_id`, ticket, motivo e ações. O operador nunca autoaprova. Aprovação não é inferida da participação em suporte.
- **Escopo inicial somente catálogo:** criar/editar produtos, categorias, variantes, grupos de complementos, opções e imagens. Publicação, alteração de preço e disponibilidade devem ter escopos explícitos, não embutidos em “editar tudo”. Mutações de alto impacto ou em massa ficam fora do primeiro rollout.
- **Escopo e duração mínimos:** sessão de edição proposta de no máximo **30 minutos**, com revogação imediata, abandono no logout e sem renovação automática. Continuar existindo modo leitura MVP-15B.2 independente.
- **Proibido mesmo com consentimento:** pedidos, transições de status, pagamentos, estornos, caixa, estoque financeiro, dados bancários, contratos, SaaS/billing, membros/RBAC, OAuth, tokens, campanhas, dados pessoais, logs privados ou migração de dados.
- **Fail-closed:** se token, concessão, MFA, tenant, loja, entitlement, autorização, versão, auditoria ou assinatura não puderem ser confirmados no servidor, responder `403/409` e não alterar recursos.

## 2. Fluxo previsto (servidor é autoridade)

1. Proprietário da plataforma abre Super Admin → estabelecimento → **Solicitar assistência de edição** e seleciona loja, ticket/motivo e operações exatas.
2. Proprietário/administrador real do tenant recebe solicitação no painel, verifica o escopo e aprova ou rejeita. O ato deve revalidar a sessão dele e o vínculo atual de owner/admin.
3. Serviço cria concessão **uma única vez** após aprovação; limite temporal, ação e recurso verificados contra token de plataforma em cada requisição. A identidade permanece do operador do PedeHub.
4. O operador acessa o **merchant-web original** com banner explícito `Assistência autorizada para editar catálogo`, nome da loja, ações concedidas, prazo de expiração e botão de sair.
5. Formulários existentes do catálogo chamam rotas específicas `/api/platform/assistance/*` com allowlist por **tipo de operação**. Não usar `TenantGuard/StoreGuard` fingindo vínculo de tenant.
6. O backend valida DTO normal, tenant/loja real do recurso e restrições de entitlement; altera o dado **na mesma transação lógica** que salva o evento `before/after` redigido, `correlation_id`, aprovador, operador, ticket, sessão e versão.
7. O lojista pode **Revogar agora**; a revogação invalida imediatamente novas leituras/escritas assistidas, inclusive em abas antigas.
8. Encerramento e expiração não transformam a sessão em acesso normal do restaurante.

## 3. Bancos, contratos e concorrência (desenho; migration ainda não criada)

Propor migration aditiva contendo tabelas (nomes finais podem mudar após revisão):
- `support_assistance_requests`: solicitante `platform_user_id`, tenant/loja, ticket, escopo solicitado, motivo, TTL, status pending/approved/rejected/expired/revoked e campos de revisão.
- `support_assistance_approvals`: decisão **append-only** por `tenant_user_id` owner/admin, vínculo vigente, escopo concedido, timestamp, assinatura/evidência e `correlation_id`.
- `support_assistance_edit_sessions`: referência à aprovação, `platform_user_id`, tenant/loja, hash de token, expiração, revogação, fencing/versionamento, escopos imutáveis.
- `support_assistance_change_audit`: log append-only, chave de idempotência, recurso, versão, ação, `before/after` sanitizados e resultado; não guardar imagens em logs.

Regras:
- RLS estrita e sem GRANT de tabelas/RPCs sensíveis a `anon/authenticated` além de funções tenant-facing cuidadosamente auditadas; serviço de plataforma usa apenas permissões elevadas necessárias.
- Respeitar `support_access_grants` da MVP-15: hoje `CHECK(scope='read_only')`. **Não** reutilizar nem afrouxar essa constraint para habilitar escrita.
- `SELECT ... FOR UPDATE` da concessão + relógio confiável do banco + controle otimista `expectedUpdatedAt`; corrida revogação/escrita sempre bloqueia a mutação se revogada antes do commit.
- Auditoria e alteração na mesma RPC/transação; falha de inserção do log deve abortar a escrita; não criar log apenas após mutação no serviço NestJS.
- Upload de imagens: validar MIME real, tamanho, tenant/loja, bucket privado e atomicidade de referência; evitar objetos órfãos e URLs assinadas reutilizáveis.
- Idempotência, rastreabilidade, limites de tentativas, rate limiting, proteção CSRF e segregação de funções.

## 4. Entregas incrementais e testes obrigatórios

### MVP-15B.3-A — RFC, threat model e contratos
Inventário real das operações do `CatalogService` e componentes React, desenho da aprovação, threat model e classes de permissões. **Sem migration, sem acesso de escrita**.

### MVP-15B.3-B — Solicitações, aprovação e revogação
Migration com constraints, RLS, RPCs transacionais, API tenant-facing de aceite/rejeição e owner-facing de solicitação, interface de consentimento e auditoria. CI e testes PostgreSQL 17.11 em ambiente isolado; só depois gate independente para aplicar no DEV.

### MVP-15B.3-C — Mutações delegadas restritas
Gateway server-to-server com escopos explícitos, whitelist por operação, mesmo caso de uso/validações de catálogo do merchant normal, UI com botões condicionais e banner diferenciado. Manter todos os demais endpoints como somente leitura.

### MVP-15B.3-D — Homologação e rollout
Playwright em 390/768/1280, sessão owner/admin real AAL, operador AAL2, várias lojas, aprovação cruzada negada, revogação corrida, relógio expirado, replay de token, operação simultânea e falha de auditoria. Produto de teste visível ao lojista **somente** com autorização; usuário de plataforma permanece sem membership. Teste de regressão do 15B.2.

## 5. Gate de aprovação

Só considerar concluído se: pedido e aceite granulados, escrita real de catálogo em loja teste, auditoria atômica, impossibilidade de operações proibidas, rollback testado, revogação imediata, sem bypass de credenciais e CI + E2E conectado aprovados. Mesmo aprovado em DEV, feature flag de edição começa `false` em produção.

**Limites de autorização atual:** este plano não autoriza criar/aplicar migration, criar permissões reais, fazer merge, deploy, alterar dados de tenant ou disponibilizar escrita delegada. Cada transição terá gate específico.

**Referências:** [15B — princípios originais](MVP15B_ACESSO_ASSISTIDO_TENANT.md), [15B.2 homologação](MVP15B2_PAINEL_REAL_HOMOLOGACAO.md), [roadmap](ROADMAP.md).

---

### Consolidação da Entrega e Estado de Promoção (PR #46 → `main@b54ac246ec17ad9d28dd3737a0e516d4b2c94480`)

- **PR #46 integrada à `main` (`b54ac246ec17ad9d28dd3737a0e516d4b2c94480`, CI pós-merge `45424941656` `success`)**, preservando integralmente as PRs #43, #44 e #45 (encerradas em seguida).
- **Migrations aplicadas no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, sincronizado em `42/42` após backup `mvp15b3-pre-20261124-final-121146` validado por restauração isolada):**
  - `#41`: `supabase/migrations/20261124090428_mvp15b3b_consented_catalog_requests.sql` — SHA-256 LF `CEB9B35513D9FCBA9D62656D65F4DB06CDA68BF4DEFE42F6F1AF9DC9C6F3D34D`.
  - `#42`: `supabase/migrations/20261124120000_mvp15b3c_consented_catalog_edit_sessions.sql` — SHA-256 LF `3DF5BE84940D1C2D88CA4C4665152604F36A34702541326710980003A9FB2884`.
- **Frontends publicados na Vercel Production (`b54ac246`):** `pedehub-admin.vercel.app` (`dpl_Agv8Eh48sNWHkzLNeykFWpH5EnbV`), `pedehub.vercel.app` (`dpl_86xngHiQ769cptoV7r4m7Ws9wVfy`) e `cardapio-pedehub.vercel.app` (`dpl_BcwBbm2kS4Cz8u5nMsu2VLQi8YoC`).
- **Bloqueio de publicação da API / homologação real em HTTPS:** a API publicada no Dokploy (`api2.kigula.dpdns.org`) opera com `autoDeploy=false` e sem credencial Dokploy nesta sessão, permanecendo no release anterior (`GET /api/platform/assistance/catalog-consent/requests` retornou `404`). Redeploy manual no Dokploy, configuração de `ASSISTED_CATALOG_EDIT_ENABLED=true` + `ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS=<TENANT_TESTE_UUID>` e homologação real em HTTPS permanecem pendentes desse gate.
- **Endurecimentos finais aplicados na PR #46:** captura de `clock_timestamp()` após espera por locks + revalidação antes do commit em `execute_assisted_catalog_edit_atomic` (sessão, consentimento e entitlement); lease/fencing atômico no worker de limpeza (`claim_catalog_image_cleanup_atomic` e `complete_catalog_image_cleanup_atomic` preservando `claimed_at` como tombstone permanente + trigger `catalog_image_path_claim_guard`) bloqueando exclusão concorrente por lease expirado ou reuso de caminhos; obrigatoriedade de `expectedUpdatedAt` em `catalog.image.upload` e `catalog.image.remove`; tratamento não-destrutivo de resultados ambíguos + recuperação via banco (`recoverCommittedImageUpload`) antes de qualquer limpeza compensatória; suporte opcional a restrição por tenant (`ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS`). Feature flag padrão: `ASSISTED_CATALOG_EDIT_ENABLED=false`.

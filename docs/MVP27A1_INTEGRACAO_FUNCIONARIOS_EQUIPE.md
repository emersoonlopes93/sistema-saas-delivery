# MVP-27A.1 — Integração de Funcionários e Equipe e Acessos

> **Data:** 28/12/2026
> **PR integrada:** `#131` (`feat/mvp27a1-employee-team-access-integration` → `main`)
> **SHA homologado / integrado na `main`:** `e8e7969aa309947a37cbf8c94472476a0de63237` (tree `2c171fa9a2d10aaa1b54e265ac7c4c8a7b05fe3b`) / `8fc067c55e806fdd33e0ad31c67e7c509c9b9924` (tree idêntica)
> **Migration aplicada (DEV e PROD):** `supabase/migrations/20261231120000_mvp27a1_employee_team_access_integration.sql` (`#95`, 100% aditiva, SHA-256 `b21a939e651c07080caf31bd4f8e782819069abaf057fe4d649f29676034f0e1`)
> **Estado:** Promovido para DEV e PROD (Banco `95/95` + API PROD `https://api.pedehub.com` ativa) · Merchant Web PROD (`https://app.pedehub.com`) pendente de promoção/redeploy manual na Vercel (`Vercel – sistema-saas-delivery` sem auto-deploy ativo na `main`) · Flags financeiras e módulo `employees` inalterados.

---

## 1. Problema e Objetivo

No MVP-27A, o empresário precisava cadastrar a mesma pessoa em dois lugares distintos quando desejava manter o controle administrativo/financeiro em **Funcionários** e conceder login operacional em **Equipe e acessos**.

O **MVP-27A.1** elimina esse retrabalho e unifica a experiência do usuário sem fundir estruturas de segurança nem comprometer RBAC, isolamento multi-tenant, registros financeiros existentes ou o funcionamento opcional do módulo `employees`.

---

## 2. Arquitetura Adotada

Mantém-se rigorosamente a separação de responsabilidades no PostgreSQL:

| Tabela | Responsabilidade |
| --- | --- |
| `public.employees` | Cadastro administrativo, cargo, formato de trabalho, lojas vinculadas e vínculo opcional com identidade (`linked_user_id`) ou convite explícito (`linked_invitation_id`). |
| `auth.users` | Identidade e autenticação (nenhuma senha é armazenada em `employees`). |
| `public.tenant_memberships` / `store_memberships` | Vínculo de acesso, perfil RBAC, lojas autorizadas e status (`active` / `revoked`). |
| `public.team_invitations` | Convites de uso único com token SHA-256 e expiração. |

### Decisões-chave
1. **Vínculo explícito e único:**
   - `employees.linked_user_id` passa a ter índice único parcial `(tenant_id, linked_user_id) WHERE linked_user_id IS NOT NULL`, precedido por auditoria preventiva que aborta com mensagem clara caso haja duplicidades legadas (sem excluir nem fundir registros automaticamente).
   - Nova coluna aditiva `employees.linked_invitation_id uuid REFERENCES public.team_invitations(id) ON DELETE SET NULL`, também com índice único parcial por tenant.
   - **Nunca há vinculação automática** por nome, telefone ou e-mail. Sugestões por e-mail são exibidas apenas como auxílio visual para confirmação manual.
   - `accept_team_invitation` promove `linked_user_id` **exclusivamente** quando existe vínculo explícito prévio por `linked_invitation_id = v_inv.id`. Convites comuns com o mesmo e-mail de um funcionário existente **não** são vinculados automaticamente.
2. **Reutilização sem dependência circular:**
   - `EmployeesModule` importa `TeamModule` em sentido único, reutilizando `TeamService.createInvitation`, `TeamService.revokeInvitation` e `TeamService.updateMember` (preservando SMTP, limite de usuários, hash de token, proteção do último proprietário e auditoria em `audit_logs`).
   - `TeamService` verifica o entitlement `employees` e, **somente** quando habilitado, enriquece `/team` com dados cadastrais não salariais (`linkedEmployee`, `suggestedEmployees`, `unlinkedEmployees`).
3. **Permissões no backend:**
   - Ações sobre acesso ao sistema exigem `Permissions.TENANT_MEMBERS_MANAGE` (mesmo quando disparadas pela tela de Funcionários).
   - Ações administrativas exigem `Permissions.EMPLOYEES_MANAGE`.
   - Dados salariais continuam protegidos por `Permissions.EMPLOYEES_COMPENSATION_VIEW` e **nunca** são expostos em `/team`.
   - Apenas `owner` pode atribuir, alterar ou revogar outro `owner`.
4. **Entregadores preservados:**
   - O módulo de logística, `driver_operational_profiles`, remuneração de entregadores e Driver App permanecem separados e intactos. O aviso `hasDriverProfileWarning` continua alertando para evitar dupla remuneração.

---

## 3. Fluxos Implementados

### 3.1 Central de Funcionários (`/employees` e `/employees/[id]` · Web e Mobile)
- Cadastro organizado em 5 áreas intuitivas: **Dados pessoais**, **Dados profissionais**, **Lojas vinculadas**, **Remuneração** e **Acesso ao sistema**.
- Toggle explícito **"Permitir acesso ao sistema"**:
  - Desligado: permite cadastrar sem e-mail de login, senha ou conta.
  - Ligado: permite **enviar convite por e-mail** (perfil, lojas autorizadas), **vincular conta existente** da equipe ou **vincular convite pendente** (com sugestões por e-mail, zero UUIDs visíveis).
- **Tratamento de falha parcial:** pré-valida conflitos de e-mail, permissão de `owner` e limite de usuários antes de inserir o funcionário; se o envio externo do convite (ex.: SMTP) falhar após a criação, retorna `accessResult.status = 'invite_failed'` com alerta acionável em português e acesso direto à ficha para tentar novamente.
- **Ciclo de vida visual claro:** `Ativo`, `Afastado`, `Desligado` + `Sem acesso`, `Convite pendente`, `Acesso ativo`, `Acesso bloqueado`. Alerta destacado se um funcionário estiver `Desligado` ainda com `Acesso ativo`.
- **Remoção do campo técnico de UUID:** o antigo input manual `linkedUserId` foi removido de `/employees/[id]`.
- **Ações na seção Acesso ao sistema:** conceder acesso (convidar/vincular), reenviar ou cancelar convite, alterar permissões, revogar acesso (preservando cadastro e histórico financeiro), reativar acesso e desvincular conta.
- **Fluxo dedicado de desligamento (`POST /employees/:id/offboard`):** data de desligamento, observação e checkbox para revogar acesso / cancelar convite pendente com confirmação e auditoria. Se a revogação falhar (ex.: último proprietário ou admin tentando revogar owner), a operação aborta de forma limpa antes de marcar o funcionário como desligado.

### 3.2 Equipe e Acessos (`/settings/team`)
- **Quando `employees` está desabilitado:** comportamento 100% preservado, sem consultar `employees`, sem exigir contratação do módulo e sem exibir controles adicionais.
- **Quando `employees` está habilitado:**
  - Exibe badge do funcionário vinculado em membros e convites, com botão **"Abrir cadastro"** (trocando a loja ativa se necessário).
  - Exibe sugestões por e-mail com botão de confirmação manual.
  - Permite vincular usuário ou convite pendente a um funcionário existente (`POST /team/members/:userId/link-employee` e `POST /team/invitations/:id/link-employee`).
  - Permite criar o cadastro administrativo a partir de um integrante existente (`POST /team/members/:userId/create-employee`), reaproveitando nome, e-mail e lojas sem duplicar o acesso.

---

## 4. Migration `#95` (`20261231120000_mvp27a1_employee_team_access_integration.sql`)

- Auditoria preventiva de `(tenant_id, linked_user_id)` duplicados em `public.employees` antes da criação do índice único.
- Coluna aditiva `employees.linked_invitation_id` (`REFERENCES public.team_invitations(id) ON DELETE SET NULL`).
- Índices únicos parciais: `employees_tenant_linked_user_uidx` e `employees_tenant_linked_invitation_uidx`.
- Trigger `employees_access_integrity_guard` (bloqueia convite cross-tenant e vínculo de identidades `consumer`/`platform`).
- `employee_audit_logs_entity_type_check` ampliado com `'employee_access'`.
- RPCs atualizadas com mesmas assinaturas: `create_employee_atomic`, `update_employee_atomic` e `accept_team_invitation` (preservando integralmente as proteções do MVP-16D).
- Novas RPCs: `link_employee_access_atomic` (idempotente, com advisory locks) e `offboard_employee_atomic`.
- ACLs restritivas: `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role;` em todas as funções e revogação total na trigger.

---

## 5. Validações Executadas

| Verificação | Resultado |
| --- | --- |
| PostgreSQL 17.11 descartável — `scripts/mvp27a1-employee-team-pg-test.cjs` (upgrade `94→95`, auditoria de duplicidades, unicidade, concorrência, isolamento cross-tenant, bloqueio `consumer`/`platform`, aceite explícito vs e-mail coincidente, desligamento preservando histórico financeiro, último owner, ACLs) | **PASS** |
| Regressão PostgreSQL 17.11 — `scripts/mvp27a-employees-pg-test.cjs` (`90→91`, CMV MVP-18A, DRE canônico, Caixa, concorrência, RLS/ACL) | **PASS** |
| `@saas/contracts` build + testes | **157/157 PASS** |
| `@saas/permissions` testes | **14/14 PASS** |
| `@saas/api` `nest build` + suíte offline completa (`mvp27a1-employee-team.test.ts`, `mvp16a-route-authorization.test.ts`, `team.service.test.ts`, `employees.spec.ts` e regressões) | **627/627 PASS** |
| `@saas/merchant-mobile` build (`tsc --noEmit && vite build`) + testes | **78/78 PASS** |
| `node scripts/check-env-docs.cjs` | **ENV_DOCS_CHECK_PASS** |
| `@saas/merchant-web` `next build` (typecheck + lint + 75/75 páginas) | **PASS** |

---

## 5.1 Rodada de Correções da Revisão Independente (PR #131)

Todos os 5 achados da revisão independente (3 P0 + 2 P1) foram corrigidos e cobertos por testes de regressão:

1. **P0 — Consistência transacional e idempotência do desligamento (`offboard_employee_atomic`):**
   - Validação (`terminated_at >= hired_at`, pertencimento à loja), revogação/cancelamento de acesso (reutilizando `public.update_team_member_access` e proteção de último proprietário), atualização administrativa e auditoria em `employee_audit_logs` + `audit_logs` agora ocorrem em **uma única transação PostgreSQL**.
   - Se a data for inválida ou a revogação falhar (ex.: `last_owner` ou `forbidden_owner`), ocorre rollback integral sem deixar acesso revogado com funcionário ativo.
   - Idempotência real: chamadas repetidas retornam `replayed: true`, sem duplicar `notes` nem logs `offboard`.
2. **P0 — Concorrência na criação de convites (`beforeSend` + ordem canônica de locks):**
   - `TeamService.createInvitation` aceita `beforeSend`/`onRollback` opcionais (preservando integralmente convites tradicionais para tenants sem `employees`).
   - O convite é vinculado ao funcionário **antes** do envio SMTP; se `beforeSend` falhar, nenhum e-mail é enviado e o convite pendente é removido. Em falha SMTP, a remoção é condicional (`status = 'pending'`) e `unlink_invitation` também é condicional (`p_target_id`).
   - Ordem canônica global de locks aplicada em todas as RPCs (`advisory('identity')` → `tenant_memberships ORDER BY id` → `team_invitations` → `employees` → `advisory('emp_*_link')`), incluindo `accept_team_invitation` (pré-leitura de `tenant_id` antes do lock em `tenant_memberships`), eliminando deadlocks inclusive quando o destinatário já possui membership previamente revogado.
3. **P0 — Comportamento *fail-closed* e revogação efetiva:**
   - `buildAccessInfoMap` e `TeamService.listTeam` agora lançam `InternalServerErrorException` em qualquer falha de consulta (nunca tratam erro como `"Sem acesso"`).
   - `revoke_employee_access_atomic` e `TeamService.revokeInvitation` condicional (`.eq('status', 'pending')`) garantem que um convite recém-aceito **nunca** seja sobrescrito como `revoked`.
   - Em conflito de vínculo no aceite (`linkConflict: true`), `linked_invitation_id` é preservado e `buildAccessInfoMap` consulta `accepted_by` para exibir o status real (`active`/`blocked`) com alerta de conflito (`hasLinkConflict: true`).
4. **P1 — Substituição segura de vínculos e confirmações na UI:**
   - `link_employee_access_atomic` e `update_employee_atomic` bloqueiam descartar/sobrescrever silenciosamente tanto convite pendente válido (`employee_has_pending_invitation`) quanto convite aceito com conflito (`employee_has_accepted_invitation`).
   - `inviteEmployeeAccess` exige `replacePendingInvitation: true` para substituir convite pendente.
   - A ficha do funcionário diferencia explicitamente **Desvincular cadastro**, **Cancelar convite**, **Substituir e reenviar convite** e **Revogar acesso**, cada qual com modal de confirmação adequado.
5. **P1 — Filtragem e paginação server-side de `accessStatus`:**
   - Nova RPC `list_employee_ids_filtered` calcula o `effective_access_status` (inclusive conflitos de vínculo), aplica `COUNT(*)` sobre todo o conjunto filtrado e pagina no PostgreSQL (`LIMIT`/`OFFSET`).

---

## 6. Pendências, Riscos e Gates Independentes

- **Nenhum banco remoto foi alterado** (DEV e PROD permanecem em 94/94 migrations).
- **Ordem de promoção:** quando autorizado pelo proprietário, aplicar a migration `#95` (após backup lógico testado por restauração + `scripts/migration-gate.cjs`) **antes** de publicar a API que consulta `employees.linked_invitation_id`.
- **Auditoria pré-migration em bancos remotos:** a migration abortará automaticamente caso exista algum `(tenant_id, linked_user_id)` duplicado em `public.employees`, permitindo resolução manual segura sem exclusão automática.
- **Gates independentes pendentes:**
  1. Revisão e merge na `main`.
  2. Aplicação da migration `#95` no Self-Hosted DEV (e posteriormente PROD).
  3. Deploy coordenado da API, Merchant Web e atualização do app Gestor Mobile.
  4. Homologação humana em ambiente publicado.
  5. Ativação comercial do módulo `employees` nos planos/tenants desejados.

---

## 7. Roteiro de Homologação pelo Proprietário

1. **Tenant com `employees` desabilitado:** abrir `/settings/team`, confirmar que continua idêntico e que convidar/editar/revogar membros funciona sem exigir módulo de funcionários.
2. **Tenant com `employees` habilitado — funcionário sem acesso:** em `/employees`, cadastrar um funcionário com "Permitir acesso ao sistema" desligado (sem e-mail/senha). Confirmar badge `Ativo` + `Sem acesso`.
3. **Funcionário com convite:** cadastrar funcionário com "Permitir acesso ao sistema" ligado -> enviar convite por e-mail. Confirmar badge `Convite pendente`, verificar no e-mail e em `/settings/team` que o convite aparece vinculado ao funcionário. Aceitar o convite e confirmar transição para `Acesso ativo` sem duplicidade.
4. **Convite comum com mesmo e-mail:** enviar convite pelo fluxo antigo em `/settings/team` usando o mesmo e-mail de um funcionário sem vínculo. Confirmar que **não** vincula automaticamente (exibe apenas sugestão) e testar a confirmação manual.
5. **Cadastro administrativo a partir da equipe:** em `/settings/team`, clicar em **"Criar funcionário"** em um integrante ainda sem cadastro administrativo e confirmar pré-preenchimento e vínculo único.
6. **Prevenção de duplicidade:** tentar vincular o mesmo usuário a um segundo funcionário e confirmar rejeição clara em português.
7. **Alteração de permissões e revogação:** na ficha do funcionário (`/employees/[id]`), alterar perfil/lojas e depois revogar acesso. Confirmar badge `Acesso bloqueado` e preservação de lançamentos, vales e acertos.
8. **Desligamento:** desligar um funcionário com opção de revogar acesso marcada; confirmar data de desligamento, bloqueio de acesso e histórico financeiro intacto.
9. **Proteção de proprietário:** validar que administrador não altera/revoga proprietário e que o último proprietário não pode ter o acesso revogado.
10. **Mobile:** validar a mesma experiência em tela estreita (Web mobile e PedeHub Gestor Mobile).
11. **Entregadores:** confirmar que `/deliveries/drivers` e `/deliveries/remuneration` continuam funcionando normalmente e independentes.


---

## Promoção em DEV e Produção (28/12/2026)

- **PR #131:** `feat/mvp27a1-employee-team-access-integration` integrada na `main` via Squash & Merge (`8fc067c55e806fdd33e0ad31c67e7c509c9b9924`). Árvore Git idêntica ao SHA homologado `e8e7969aa309947a37cbf8c94472476a0de63237` (`2c171fa9a2d10aaa1b54e265ac7c4c8a7b05fe3b`).
- **Supabase Self-Hosted DEV (`https://supabase-dev.pedehub.com`):** Backup `/var/backups/pedehub-supabase-dev/pre-m95-20261228T064408Z/supabase-dev-pre-m95.dump` validado em restauração isolada; migration `#95` (`20261231120000_mvp27a1_employee_team_access_integration.sql`) aplicada e validada (`95/95`).
- **Supabase Self-Hosted PROD (`https://supabase.pedehub.com`):** Backup `/var/backups/pedehub-supabase-prod/pre-m95-20261228T070120Z/supabase-prod-pre-m95.dump` (`4.1M`, `SHA256SUMS: OK`) validado com restauração isolada e ensaio prévio em `supabase/postgres:17.6.1.136`; migration `#95` aplicada e validada (`95/95`, preservação integral dos dados: `tenants=3`, `stores=4`, `tenant_memberships=3`, `store_memberships=3`, `team_invitations=0`, `audit_logs=29`, `employees=0`, RLS ativo, índices únicos e ACLs estritas confirmados, `NOTIFY pgrst, 'reload schema'`).
- **API PROD (`https://api.pedehub.com`):** Publicada no Dokploy (`projeto-saas-delivery-dev-backend-api-2och0i`) a partir do SHA homologado `e8e7969`, com imagem de rollback preservada (`projeto-saas-delivery-dev-backend-api-2och0i:rollback-pre-mvp27a1`), saúde HTTP `200`, CORS para `https://app.pedehub.com` e proteção de endpoints confirmados.
- **Merchant Web PROD (`https://app.pedehub.com`):** Aguardando promoção/redeploy manual do projeto `sistema-saas-delivery` no painel da Vercel (sem auto-deploy ativo na `main`; build atual permanece compatível com a API publicada).

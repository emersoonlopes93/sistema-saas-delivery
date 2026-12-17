# AGENTS.md — Diretrizes Permanentes de Engenharia do PedeHub

Este arquivo define as regras operacionais permanentes para agentes e colaboradores que atuam no repositório `C:\Projetos\Sistema-SaaS` (`emersoonlopes93/sistema-saas-delivery`).

---

## 1. Papéis e Responsabilidades

- **Antigravity (executor principal definido pelo proprietário):** responsável pela implementação, migrations, testes, PostgreSQL descartável, E2E, builds e correções técnicas; a autorização específica de uma tarefa pode designar outro agente de implementação.
- **ChatGPT (arquitetura e revisão independente):** auxilia no planejamento, revisão arquitetural, auditoria documental e threat models.
- **Responsável humano:** autoriza explicitamente merge na `main`, aplicação de migrations em bancos remotos, deploys, alterações de segredos/variáveis de ambiente e ativação comercial de integrações financeiras.

---

## 2. Fluxo Obrigatório Antes e Depois de Implementar

1. **Sincronização antes de codar:**
   - Sempre verificar `git status`, branch atual, `git fetch --prune origin` e eventuais PRs abertas antes de iniciar qualquer tarefa.
   - Nunca usar `git reset --hard`, `git clean -fd`, `git push --force` ou trocar de branch descartando trabalho local/remoto.
2. **Commits coerentes e economia de Preview (Vercel):**
   - Agrupar correções e entregas relacionadas em commits coerentes antes do `git push`, evitando múltiplos pushes incrementais que consomem a cota de Preview Deployments da Vercel.
3. **Validação local proporcional ao impacto antes do push:**
   - **Alterações exclusivamente documentais** (`STATUS_DO_PROJETO.md`, `docs/ROADMAP.md`, `docs/MATRIZ_FUNCIONALIDADES.md`, `AGENTS.md` e relatórios `.md` explícitos em `docs/`):
     - Executar apenas `git diff --check`, verificação de consistência documental e `node scripts/check-env-docs.cjs` (quando aplicável).
     - **Não** executar `pnpm install --frozen-lockfile`, `pnpm -r run build`, testes PostgreSQL, Playwright, Gradle ou instaladores Windows.
   - **Alterações funcionais direcionadas** (ex.: apenas `apps/merchant-mobile`, `apps/merchant-web`, `apps/storefront` ou `apps/print-agent` sem tocar contratos compartilhados ou banco):
     - Executar builds e testes direcionados aos componentes alterados e consumidores afetados, além de `git diff --check`.
     - Evitar repetir localmente baterias pesadas de módulos não afetados que serão executadas pela CI, exceto quando indispensáveis para validar a implementação ou uma operação remota.
   - **Alterações críticas / alto impacto** (segurança, autenticação, RBAC e isolamento multi-tenant, migrations e RPCs, financeiro e pagamentos, contratos compartilhados `packages/*`, infraestrutura e workflows):
     - Manter as validações completas aplicáveis, incluindo **PostgreSQL 17.11 descartável via Docker** para mudanças de banco/SQL/RPC antes de propor aplicação no Supabase Self-Hosted DEV (o Cloud é preservado exclusivamente para recuperação).
   - **Reaproveitamento de evidências de CI:** quando houver equivalência comprovada de árvore Git e contexto de validação (ex.: merge documental ou PR já validada sem alterações posteriores), não repetir regressões pesadas desnecessariamente. Consultar [docs/CI_AND_ENGINEERING_FLOW.md](docs/CI_AND_ENGINEERING_FLOW.md).
4. **Atualização documental ao fim de cada incremento:**
   - Atualizar [STATUS_DO_PROJETO.md](STATUS_DO_PROJETO.md), [docs/ROADMAP.md](docs/ROADMAP.md), [docs/MATRIZ_FUNCIONALIDADES.md](docs/MATRIZ_FUNCIONALIDADES.md) e, quando aplicável, [docs/AMBIENTE_E_VARIAVEIS.md](docs/AMBIENTE_E_VARIAVEIS.md) antes de encerrar a entrega.
   - Nunca confundir **código implementado** com **banco implantado**, **aplicação publicada**, **homologação externa** ou **ativação comercial**.
5. **Entrega funcional completa por incremento:**
   - Evitar o fracionamento excessivo de MVPs: entregar cada incremento funcional de forma completa (arquitetura, banco, backend, frontend, testes, correções, documentação e preparação para publicação) em uma única entrega coesa, mantendo os gates independentes de autorização para ações remotas sensíveis.

---

## 3. Gates Independentes e Restrições de Segurança

Existem **cinco gates independentes** que nunca devem ser misturados em uma mesma ação automática:
1. **Merge na `main`** (exige CI verde + revisão).
2. **Migration no Supabase Self-Hosted DEV (`supabase-dev.kigula.dpdns.org`)** (exige backup lógico testado por restauração + pré-check via `scripts/migration-gate.cjs --target=self-hosted-dev` + autorização explícita). Não aplicar migrations no Cloud de recuperação.
3. **Deploy (Dokploy / Vercel)** (exige validação das variáveis de ambiente e build).
4. **Alterações remotas de configuração ou credenciais** (exigem autorização específica).
5. **Ativação comercial / financeira** (flags como `NINE9FOOD_FINANCIAL_API_ENABLED`, `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED`, `NINE9FOOD_FINANCIAL_WORKER_ENABLED`, `INTEGRATIONS_WORKER_ENABLED`, Pix online, split `application_fee`, cobrança automática SaaS).

### Proibições absolutas sem autorização explícita
- Alterar ou aplicar migrations em bancos remotos (Supabase Cloud DEV, Supabase self-hosted ou produção).
- Expor segredos, tokens, senhas, cookies ou URLs com credenciais em código, logs, commits ou documentação.
- Alterar variáveis financeiras, credenciais de provedores ou dados comerciais reais.
- Habilitar escrita assistida ou conceder `tenant_memberships` artificiais a usuários da plataforma (`platform_users`).

---

## 4. Preservação Arquitetural

- Manter a arquitetura modular do monorepo (`apps/api`, `apps/merchant-web`, `apps/platform-admin`, `apps/storefront`, `apps/print-agent` e pacotes `@saas/*`).
- Evitar refatorações amplas sem justificativa ligada ao escopo da tarefa.
- Manter contratos compartilhados em `packages/contracts`, permissões em `packages/permissions` e componentes reutilizáveis em `packages/ui`.
- Consultar também:
  - [docs/ROADMAP.md](docs/ROADMAP.md)
  - [docs/MATRIZ_FUNCIONALIDADES.md](docs/MATRIZ_FUNCIONALIDADES.md)
  - [docs/ARQUITETURA_MOBILE_PWA.md](docs/ARQUITETURA_MOBILE_PWA.md)
  - [docs/OPERATIONAL_MIGRATIONS_GATE.md](docs/OPERATIONAL_MIGRATIONS_GATE.md)
  - [docs/AMBIENTE_E_VARIAVEIS.md](docs/AMBIENTE_E_VARIAVEIS.md)
  - [docs/MVP10_5_99FOOD_FINANCIAL_API.md](docs/MVP10_5_99FOOD_FINANCIAL_API.md)
  - [docs/MVP10_6_CENTRAL_FINANCEIRA.md](docs/MVP10_6_CENTRAL_FINANCEIRA.md)
  - Flag padrão do novo ledger centralizado (`FINANCE_LEDGER_POSTING_ENABLED=false`) também deve permanecer desligada em ambientes remotos até aprovação explícita de promoção.
  - **Trello (guia operacional complementar à documentação oficial):** https://trello.com/b/ZFza4VJC/novo-sistema-roadmap-do-saas-de-delivery-e-gestao-de-restaurantes — manter sincronização entre roadmap, status técnico e evidências de entrega; nunca registrar segredos, tokens ou credenciais no Trello ou na documentação.

---

## 5. Política Permanente de Gerenciamento do Ciclo de Vida das Worktrees

1. **Priorizar o workspace principal** (`C:\Projetos\Sistema-SaaS`) em desenvolvimento sequencial.
2. **Criar worktrees adicionais** somente quando houver necessidade técnica real de isolamento ou paralelismo.
3. **Evitar instalações e builds duplicados** em múltiplas worktrees sem justificativa técnica.
4. **Inventariar antes de remover:** verificar alterações locais, commits não publicados, branches, stashes, arquivos não rastreados e arquivos ignorados relevantes antes de considerar qualquer remoção.
5. **Preservar worktrees com trabalho não integrado**, evidências únicas ou estado incerto.
6. **Preservar artefatos homologados:** manter APKs, instaladores, backups e demais artefatos homologados em `C:\Projetos\PedeHub-Artefatos`.
7. **Registrar metadados dos artefatos:** documentar origem Git, SHA-256, tamanho, versão e certificado dos artefatos quando aplicável.
8. **Confirmar integridade antes de limpar:** validar integridade e disponibilidade dos artefatos copiados antes de qualquer remoção de worktree.
9. **Remover worktrees encerradas apenas após gates completos:** comprovação de integração, homologação, preservação de evidências e **autorização humana explícita**.
10. **Evitar remoções forçadas** e limpeza indiscriminada (`git worktree remove --force`, `rm -rf`, `git clean -fd`).
11. **Registrar espaço recuperado** quando houver limpeza autorizada.
12. **Manter escopo enxuto:** não transformar a manutenção de worktrees em uma regressão integral do projeto.

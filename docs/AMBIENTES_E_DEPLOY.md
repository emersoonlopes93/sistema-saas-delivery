# Segregação de Ambientes, Deploy e E-mail Transacional — PedeHub

> **Data:** 30/11/2026 | **Escopo:** MVP-16A (estratégia operacional sem alteração remota automática)

---

## 1. Matriz de Ambientes Previstos

| Aspecto | Local | DEV (Atual) | Staging (Pré-Produção) | Produção (Comercial Futuro) |
| --- | --- | --- | --- | --- |
| **Finalidade** | Desenvolvimento e testes automatizados | Integração contínua + operação controlada Kigula | Validação de releases pré-produção | Operação comercial multi-tenant |
| `APP_ENV` | `local` / `development` | `dev` | `staging` | `production` |
| **Banco / Supabase** | Docker PostgreSQL 17.11 descartável / Supabase local | Cloud DEV (`zuysaglsyixtxszmrlex`) | Projeto Supabase Staging dedicado | Projeto Supabase Produção dedicado (PITR ativo) |
| **Storage** | Local / mock | Buckets DEV (`catalog-images`, etc.) | Buckets Staging isolados | Buckets Produção isolados |
| **Webhooks / OAuth** | Loopback / mocks | Callbacks `api2.kigula.dpdns.org` | Callbacks `api-staging.<dominio>` | Callbacks `api.<dominio>` |
| **Pix / Marketplaces** | Sandbox / mock | Homologação controlada | Sandbox / credenciais de teste | Produção comercial (após gates) |
| **Dados** | Sintéticos | Reais controlados (NÃO apagar) | Sintéticos / anonimizados | Reais de clientes |
| **Guards ativos** | `ENV_GUARD_STRICT=false` | `EXPECTED_SUPABASE_PROJECT_REF=zuysaglsyixtxszmrlex` | `EXPECTED_SUPABASE_PROJECT_REF=<staging-ref>` | `EXPECTED_SUPABASE_PROJECT_REF=<prod-ref>` + `ENV_GUARD_STRICT=true` |

---

## 2. Comparação Objetiva: Supabase Cloud vs Self-Hosted no Dokploy (para Produção)

| Critério | Supabase Cloud (Pro / Team) | Supabase Self-Hosted (Dokploy) |
| --- | --- | --- |
| **Custo inicial** | Previsível (~US$ 25/mês no Pro + add-ons PITR/egress) | Custo de VPS maior (RAM/CPU para Postgres + GoTrue + PostgREST + Kong + Storage) |
| **Disponibilidade / SLA** | Gerenciado, failover e health geridos pela Supabase | Responsabilidade integral do operador (SPOF se rodar em um único host Dokploy) |
| **Backups e PITR** | Backups diários + Point-in-Time Recovery nativo com 1 clique | Exige configuração manual de WAL archiving (pgBackRest/WAL-G) + testes frequentes |
| **Segurança e atualizações** | Patches de PostgreSQL, GoTrue e PostgREST aplicados pela plataforma | Equipe precisa monitorar CVEs, atualizar ~10 containers e testar compatibilidade |
| **Escalabilidade** | Upgrade vertical imediato + Read Replicas nativas | Limitada ao servidor Dokploy; migração de volume complexa com downtime |
| **Dependência operacional** | Baixa (foco no produto) | Alta (exige DBA/SRE dedicado para incidentes de Auth/Pooler/Storage) |

**Recomendação fundamentada:** Adotar **Supabase Cloud (plano Pro com PITR habilitado)** para **Produção** e **Staging** (ou Cloud Pro para Produção e instância leve para Staging), mantendo a API NestJS no Dokploy (ou container gerenciado) e os frontends Next.js na Vercel. O Supabase self-hosted no Dokploy aumenta significativamente o risco de perda de dados, indisponibilidade de Auth e carga operacional sem economia líquida relevante no estágio atual do PedeHub.

---

## 3. Política de Promoção de Releases e Deploy Seguro

1. **Vercel — publicação controlada:** a promoção automática dos projetos Vercel para os domínios oficiais não está habilitada. Um push ou merge pode gerar um deployment READY e atualizar um alias de branch sem publicar no domínio oficial. Confirmar os aliases efetivos e promover explicitamente o deployment validado após os gates de banco e API; não confundir build, alias de branch e publicação oficial. Manter flags comerciais desligadas até autorização própria.
2. **Fluxo de Promoção:**
   - Desenvolvimento em `feat/*` -> PR com CI verde (`build`, `test`, `check-env-docs`, `db-security-audit`, `h6-db-audit`, Playwright) -> Revisão -> Merge na `main` (**Gate 1**).
   - Se houver migration SQL: backup lógico + restore testado + `scripts/migration-gate.cjs` + autorização explícita (**Gate 2**).
   - Validação de variáveis de ambiente e deploy no Dokploy/Vercel (**Gate 3**).
   - Ativação de flags financeiras/workers (`FINANCE_LEDGER_POSTING_ENABLED`, `INTEGRATIONS_WORKER_ENABLED`, etc.) somente após validação (**Gate 4**).
3. **Rollback:**
   - **API (Dokploy):** reimplantar a tag/imagem Docker anterior validada (verificando `GET /api/health/ready` retornar `200`).
   - **Frontends (Vercel):** usar *Instant Rollback* no painel Vercel para o deployment anterior.
   - **Banco:** nunca reverter migration destrutivamente em produção; preparar migration corretiva forward-only ou restaurar backup via PITR em janela controlada.

---

## 4. SMTP e E-mails Transacionais

### 4.1 Escopo e Fluxos
- Confirmação de cadastro, recuperação de senha e alteração de e-mail (Supabase Auth / GoTrue).
- Convites de equipe e notificações administrativas (`TeamMailerService` em `apps/api`).
- *Não* inclui campanhas de marketing nesta fase.

### 4.2 Requisitos Técnicos Obrigatórios antes da Produção
- **SPF, DKIM e DMARC (`p=quarantine` inicial, evoluindo para `p=reject`):** configurados no DNS do domínio remetente oficial (ex.: `mail.pedehub.com.br`).
- **TLS obrigatório:** `SMTP_PORT=587` com `STARTTLS` (`SMTP_TLS_REJECT_UNAUTHORIZED=true`) ou `465` (`SMTP_SECURE=true`).
- **Redirects e Links:** `TEAM_INVITE_BASE_URL` e Site URL / Redirect URLs do Supabase Auth restritos estritamente aos domínios HTTPS do ambiente; links de convite de uso único e com expiração.
- **Anti-enumeração e Rate Limit:** respostas genéricas em recuperação de senha/reenvio e rate limit dedicado em onboarding/convites (`RATE_LIMIT_ONBOARDING_PER_MIN=20`).
- **Logs sem PII:** `TeamMailerService` e logger centralizado mascaram endereços de e-mail (`[REDACTED_EMAIL]`).

### 4.3 Avaliação de Provedores Compatíveis (baixo custo e simplicidade)
| Provedor | Adequação ao estágio inicial | Observações |
| --- | --- | --- |
| **Resend** (Recomendado) | Alta | Free tier generoso (3.000 e-mails/mês), API + SMTP simples, DKIM guiado, webhooks de bounce |
| **Postmark** | Alta | Excelente reputação e entregabilidade para transacional puro, sem plano gratuito amplo |
| **Amazon SES** | Média-Alta | Menor custo por milhar em escala, exige saída do sandbox e setup manual de bounce SNS |

*Nenhuma conta externa foi criada e nenhum registro DNS/SMTP remoto foi alterado nesta missão.*

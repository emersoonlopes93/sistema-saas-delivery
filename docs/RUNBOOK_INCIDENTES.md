# Runbook de Incidentes Operacionais e de Segurança — PedeHub

> **Data:** 30/11/2026 | **Escopo:** MVP-16A | **Regra:** Nunca executar ações destrutivas ou restaurações sobre ambientes reais sem autorização explícita e backup prévio.

---

## 1. Classificação de Severidade

| Severidade | Critério | Tempo de Resposta | Comunicação |
| --- | --- | --- | --- |
| **SEV-1 (Crítico)** | API/Storefront fora do ar, vazamento de credenciais/dados, corrupção financeira ou cross-tenant | **<= 15 min** | Proprietário + lojistas afetados |
| **SEV-2 (Alto)** | Degradação severa de checkout/Pix/webhooks, falha em worker crítico ou backup diário falhando | **<= 1 hora** | Proprietário + operação interna |
| **SEV-3 (Médio)** | Falha em integração opcional (ex.: 99Food sync), SMTP com atraso, erro isolado sem perda de dados | **<= 4 horas** | Registro interno / Trello |
| **SEV-4 (Baixo)** | Alertas preventivos, violações CSP Report-Only, alertas de dependência sem exploit ativo | **Próximo dia útil** | Backlog técnico |

---

## 2. Runbooks por Cenário

### 2.1 API Indisponível (`SEV-1`)
- **Diagnóstico:** verificar `GET /api/health/live` e `GET /api/health/ready`, logs JSON no Dokploy (filtrar `level="error"`), uso de memória/CPU do container.
- **Contenção / Recuperação:** se `ready` retornar `503` com `database: "fail"`, ir para **2.2**; se processo em crash-loop após deploy, executar rollback para a imagem anterior no Dokploy; se saturação de memória, reiniciar container e inspecionar `/api/metrics`.

### 2.2 Banco Indisponível / Pooler Saturado (`SEV-1`)
- **Diagnóstico:** checar status do projeto no painel Supabase Cloud, conexões ativas e locks (`pg_stat_activity`).
- **Contenção / Recuperação:** pausar workers não essenciais (`INTEGRATIONS_WORKER_ENABLED=false`), verificar se há query sem paginação/lock longo; se corrupção/perda, acionar **2.12 (DR)**.

### 2.3 Falha de Deploy (Dokploy ou Vercel) (`SEV-2`)
- **Diagnóstico:** ler logs de build no Dokploy (`apps/api/Dockerfile`) ou Vercel; confirmar variáveis obrigatórias (`CORS_ORIGINS`, `SUPABASE_*`, `EXPECTED_SUPABASE_PROJECT_REF`).
- **Contenção / Recuperação:** reverter deploy na Vercel (*Instant Rollback*) ou subir a tag anterior no Dokploy; nunca fazer hotfix direto em produção sem PR/CI.

### 2.4 Erro Generalizado de Autenticação (`SEV-1/2`)
- **Diagnóstico:** verificar status do Supabase Auth (GoTrue), validade das chaves `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_SECRET_KEY`, `CORS_ORIGINS` e relógio (NTP) do servidor.
- **Contenção / Recuperação:** corrigir variáveis divergentes; se erro após mudança de middleware/CSP, validar cabeçalhos e reverter `CSP_MODE` para `report-only` se necessário.

### 2.5 Falha de SMTP / E-mails Transacionais (`SEV-3`)
- **Diagnóstico:** inspecionar logs de `TeamMailerService` (sem PII) e dashboard do provedor SMTP/Supabase Auth; checar limites de envio, TLS e DNS (SPF/DKIM/DMARC).
- **Contenção / Recuperação:** validar credenciais SMTP e status da conta provedora; orientar reenvio de convite após normalização.

### 2.6 Falha de Integração Externa (Mercado Pago / 99Food / Geoapify) (`SEV-2/3`)
- **Diagnóstico:** confirmar que `/api/health/ready` permanece `200` (isolamento de falhas); checar status oficial do provedor e códigos HTTP nos logs correlacionados por `correlationId`.
- **Contenção / Recuperação:** manter retries com backoff/jitter; em falha prolongada do Pix online, lojas continuam operando com pagamento manual/na entrega.

### 2.7 Acúmulo de Webhooks (`SEV-2`)
- **Diagnóstico:** consultar `pedehub_webhooks_received_total`, tabela de eventos pendentes/quarentena e logs do `PixWebhookRecoveryRunner`.
- **Contenção / Recuperação:** verificar se erro é de assinatura (segredo rotacionado/errado) ou indisponibilidade de banco; após correção, deixar o recovery runner drenar com idempotência.

### 2.8 Falha de Workers / Filas (Impressão, Release Reports, Outbox) (`SEV-2`)
- **Diagnóstico:** verificar leases expirados, tentativas falhas e logs de fencing (`stale_report_lease` indica proteção funcionando).
- **Contenção / Recuperação:** reiniciar o processo se travado (leases expiram e são retomados automaticamente); nunca limpar fila manualmente sem auditoria.

### 2.9 Backup Malsucedido (`SEV-2`)
- **Diagnóstico:** ler `snapshot.stderr.log` / `database-dump.stderr.log` (já sanitizados) e executar `node scripts/backup-manifest.cjs verify <dir>`.
- **Contenção / Recuperação:** verificar espaço em disco, certificado CA (`supabase-ca.crt`) e conectividade com o pooler de sessão; reexecutar snapshot imediatamente após corrigir.

### 2.10 Incidente de Segurança (`SEV-1`)
- **Diagnóstico:** preservar logs (`requestId`, `correlationId`, IP, timestamp), identificar vetor (IDOR, XSS, abuso de endpoint, sessão assistida).
- **Contenção / Recuperação:** revogar sessões/tokens afetados, bloquear IP na borda (Cloudflare/Traefik), desativar feature flag afetada (ex.: `ASSISTED_CATALOG_EDIT_ENABLED=false`), notificar proprietário e avaliar obrigação de comunicação ANPD/titulares (LGPD).

### 2.11 Vazamento de Credenciais (`SEV-1`)
- **Diagnóstico:** identificar qual segredo foi exposto (`SUPABASE_SECRET_KEY`, `MERCADO_PAGO_CLIENT_SECRET`, `ASSISTANCE_GATEWAY_SECRET`, `OBSERVABILITY_TOKEN`, SMTP, etc.).
- **Contenção / Recuperação:** **rotacionar imediatamente** o segredo no provedor e atualizar nos cofres/Dokploy/Vercel; para chaves de criptografia (`INTEGRATIONS_ENCRYPTION_KEY`, `PAYMENTS_ENCRYPTION_KEY`), usar rotação com `*_PREVIOUS_KEYS` antes de remover a antiga; auditar logs de uso suspeito.

### 2.12 Recuperação de Desastre (DR) (`SEV-1`)
- **Diagnóstico:** confirmar perda irreversível ou corrupção severa no banco principal.
- **Contenção / Recuperação:**
  1. Colocar API em modo de manutenção / derrubar tráfego para evitar escrita divergente.
  2. Validar integridade do último backup (`node scripts/backup-manifest.cjs verify <dir>`) ou acionar PITR no Supabase Cloud Pro.
  3. Restaurar em instância nova/limpa (seguindo `scripts/restore-dev-backup-isolated.cjs` / PITR), validar `scripts/verify-dev-backup-isolated.cjs` e `EXPECTED_SUPABASE_PROJECT_REF`.
  4. Reapontar variáveis da API/frontends, validar `/api/health/ready`, restaurar Storage se necessário e liberar tráfego gradualmente.

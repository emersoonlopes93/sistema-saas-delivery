# Observabilidade, Healthchecks e SLOs — PedeHub

> **Data:** 30/11/2026 | **Escopo:** MVP-16A (`apps/api/src/core/observability/*` e `apps/api/src/core/health/*`)

---

## 1. Fundação Implementada (Leve e Sem Dependências Pagas Obrigatórias)

Optou-se por uma fundação nativa em processo (zero agentes pesados ou custos adicionais imediatos), compatível com Dokploy, Vercel e futura coleta por Prometheus/Grafana ou Uptime Kuma/Better Stack:

### 1.1 Logs Estruturados e Redação (`structured-logger.ts`, `redaction.ts`)
- Formato JSON em linha única em produção (`LOG_FORMAT=json`), com campos: `timestamp`, `level`, `service`, `environment`, `version`, `context`, `requestId`, `correlationId`, `message`, `fields`.
- **Redação centralizada:** remove automaticamente `Bearer ...`, JWTs, chaves `APP_USR-*`/`sb_secret_*`, credenciais em URIs, chaves privadas PEM, CPFs, CNPJs, números de cartão, e-mails (`[REDACTED_EMAIL]`), query params sensíveis (`token`, `code`, `signature`, etc.) e chaves de objeto sensíveis (`password`, `cookie`, `address`, `phone`, `payload`, `rawBody`, `x-signature`, etc.).

### 1.2 Correlação de Requisições (`request-context.ts`)
- `AsyncLocalStorage` gera `X-Request-Id` (UUIDv4) por requisição e preserva `X-Correlation-Id` quando enviado em formato seguro (`^[A-Za-z0-9._:-]{8,128}$`), devolvendo ambos nos headers de resposta e nos erros 500 (`SafeExceptionFilter`).

### 1.3 Métricas (`metrics.ts` + `GET /api/metrics`)
- Exposição formato Prometheus text (`0.0.4`) protegida por Bearer `OBSERVABILITY_TOKEN` (retorna `404` se o token não estiver configurado; nunca pública).
- **Métricas ativas:**
  - `pedehub_http_requests_total` (`method`, `group`, `status` class `2xx/4xx/5xx`)
  - `pedehub_http_request_duration_seconds` (`group`, buckets `25ms..10s`)
  - `pedehub_rate_limited_total` (`policy`)
  - `pedehub_unhandled_errors_total`
  - `pedehub_webhooks_received_total` (`group`)
  - `pedehub_readiness_failures_total` (`check`)
  - Gauges de processo: `uptime_seconds`, `resident_memory_bytes`, `heap_used_bytes`, `heap_total_bytes` + `registerGaugeProvider` para filas/backlogs.
- **Baixa cardinalidade:** IDs UUID/numéricos/tokens são normalizados (`:id`, `:n`, `:token`); teto rígido de 200 séries por métrica.

### 1.4 Healthchecks e Readiness (`health.module.ts`)
- `GET /api/health` e `GET /api/health/live`: **Liveness** (mantém compatibilidade com o `HEALTHCHECK` do `apps/api/Dockerfile` e Dokploy).
- `GET /api/health/ready`: **Readiness** — retorna `200` apenas se configuração obrigatória + consulta leve ao PostgreSQL (`tenants` limit 1, timeout 3s, cache 5s) estiverem OK e o processo não estiver em shutdown (`503` durante drenagem). **Nunca** depende de provedores externos opcionais (Mercado Pago, 99Food).
- `GET /api/health/diagnostics`: diagnóstico interno protegido por `OBSERVABILITY_TOKEN` (exibe apenas nomes de variáveis ausentes e flags booleanas, nunca segredos).

---

## 2. SLOs e SLIs Iniciais (Metas Comerciais Propostas)

> *Nota:* Os valores abaixo são **metas operacionais propostas** para a entrada em operação comercial, não resultados medidos em produção (ambiente de produção ainda não provisionado).

| Indicador (SLI) | Meta (SLO) | Janela | Fonte de Medição |
| --- | --- | --- | --- |
| Disponibilidade API (`GET /api/health/ready` 2xx) | **>= 99,5%** (orçamento de erro ~3,6h/mês) | Mensal | Monitor externo + Dokploy |
| Latência rotas críticas (cardápio público, checkout, pedidos) | **p95 <= 400ms**, **p99 <= 1.000ms** (excluindo latência de gateway externo) | Contínua | `pedehub_http_request_duration_seconds` |
| Taxa de erros 5xx na API | **< 0,5%** das requisições | Diária / Mensal | `pedehub_http_requests_total{status="5xx"}` |
| Processamento de webhooks Pix / 99Food | **p95 <= 10s** entre recebimento e persistência; **0** eventos perdidos | Contínua | `pedehub_webhooks_received_total` + recovery runner |
| Recuperação de filas / workers após reinício | **<= 60s** para expiração/reclaim de lease e retomada | Por incidente | Logs estruturados + `ReleaseReportService` / `PrintingModule` |
| RPO / RTO de Banco de Dados | **RPO <= 24h** (snapshot diário) / **<= 15min** (com PITR em prod); **RTO <= 60min** | Por desastre | `BACKUP_E_RECUPERACAO.md` |

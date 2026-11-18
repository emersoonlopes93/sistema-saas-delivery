# MVP-10.4 — encerramento funcional da 99Food

Checkpoint administrativo: 17/11/2026.

O proprietário homologou funcionalmente o fluxo de conciliação XLSX da 99Food. No DEV foram previamente relatados 647 pedidos, 32 conciliados, 67 não encontrados, 303 lançamentos canônicos e 96 registros históricos preservados; XLSX não confirma repasse bancário e `confirmed_payout_cents`/`settled_at` não devem ser inferidos.

Esse aceite não cobre a Financial API real, webhook oficial, conflito com aplicativo legado, operação do worker em múltiplas instâncias nem promoção para Production. Essas frentes continuam dependentes de contrato, credenciais, ambiente de homologação e evidência própria.

O PR #19 (`feat/mvp10-99food-selfservice-ux`, HEAD remoto conhecido `8e6f90661cc50bd22e1fe1f586384ce9aa002295`) permanece Draft e não foi mesclado nesta rodada. O merge autorizado condicionalmente foi bloqueado porque os gates técnicos acima, o CI final e o efeito de publicação Production não puderam ser comprovados de forma conclusiva. O PR #20 deve manter sua dependência e não pode ser mesclado implicitamente.

Critério de retomada: concluir e registrar cada gate do PR #19, confirmar que o merge não executa migration nem promoção Production não autorizada e obter evidência final de CI. A retomada da Financial API requer documentação/credenciais oficiais e preservação integral das regras financeiras já homologadas.

## Auditoria GO/NO-GO para encerramento do PR #19 (18/11/2026)

- **Recomendação:** **NO-GO para merge irrestrito na `main`** até fechamento ou aceite controlado dos gates abaixo:
  1. **Efeito automático em Production (Vercel):** merge na `main` dispara deploy Production em `apps/merchant-web` e `apps/storefront`. Exige alinhamento prévio do backend/banco Production para as migrations `#29–#33` (já aplicadas apenas no DEV `zuysaglsyixtxszmrlex`).
  2. **Webhook oficial & aplicativo legado (`App ID` compartilhado):** recebimento real via `POST /api/public/integrations/99food/webhook` e convivência sem conflito de ACK/auto-aceite com o aplicativo legado ainda não homologados externamente.
  3. **Worker em múltiplas instâncias:** `IntegrationsSyncWorker` / `runBackgroundTick()` usa travas em memória (`backgroundTickRunning`, `activePollingConnections`) sem lease distribuído em `integration_sync_jobs`/polling; exige instância única de worker (`INTEGRATIONS_WORKER_ENABLED=false` em réplicas) ou trava distribuída no banco.
  4. **CI automatizado:** não há workflow GitHub Actions executando na `main` ou em `feat/mvp10-99food-selfservice-ux` (apenas Vercel Preview Comments/Storefront).
- **O que já está seguro/isolado no código (`8e6f906`):**
  - `financial-sync-policy.ts` contém apenas planejamento puro (`disabled` / `authorization_required` sem cliente HTTP, timer ou credenciais).
  - Conexões `99food` por loja iniciam desabilitadas (`enabled = false`); `recover_marketplace_statement_orders` (migration `#33`) já possui fila durável e locks em linha.
  - Ancestralidade preservada: PR `#20` (`ff769db`) deriva diretamente de `8e6f906`; PR `#23` (`feat/mvp12-commercial-readiness`) possui 6 arquivos em comum para resolução aditiva após merge de `#19`.


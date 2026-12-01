# ROADMAP OFICIAL — PEDEHUB | SaaS Multi-Tenant para Delivery

> **01/12/2026 — MVP-16D Implementado na Branch (`feat/mvp16d-storefront-white-label-customer-portal`) · MVP-16B Publicação Passiva Encerrada (`53/53` DEV):**
> - **MVP-16D** implementado integralmente na branch `feat/mvp16d-storefront-white-label-customer-portal` (redesign do `storefront` e correção `.detail-image`, white-label por loja com editor e QR Code no `merchant-web`, manifest/ícones PWA dinâmicos corrigindo o fallback `"Cardápio Digital — PedeHub"`, SSR/Open Graph/compartilhamento, autenticação separada do consumidor + portal completo e Migration **#54** validada em PostgreSQL 17.11 descartável). **Aguarda gates independentes:** PR/CI/merge na `main`, Migration #54 no DEV (`zuysaglsyixtxszmrlex` permanece `53/53`), deploy e homologação externa/dispositivo. Ver [MVP16D_STOREFRONT_WHITELABEL_PORTAL.md](MVP16D_STOREFRONT_WHITELABEL_PORTAL.md).
> - **MVP-16A** integrado na `main` (`a2cf99b1`, PR #54) e publicado (gates comerciais e riscos residuais preservados).
> - **MVP-14 (Impressão Térmica)** mantido pausado até reposição de bobina térmica.
> - **MVP-16B** integrado na `main@ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd` (PR #55 + PR #56, CI `46712040900` SUCCESS), migrations `#52` e `#53` aplicadas no DEV (`53/53`) e publicado em API (`sugRJaesiUWPbgDu9ikKJ`), Merchant Web, Storefront e Platform Admin com `APP_ENV=dev`, `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false` e `FINANCE_LEDGER_POSTING_ENABLED=false`. Ressalvas pré-ativação e gates independentes preservados (conferência temporal adicional pós-leitura assíncrona na margem do lease, recuperação sob saturação, políticas GoTrue, chaves VAPID dedicadas e homologação autenticada + física Android/iOS). Próximo MVP aprovado: **MVP-16D (Storefront Profissional, White-label e Portal do Cliente)**, mantendo **MVP-17/23** e **MVP-24** separados. Ver [MVP16B_PWA_WEB_PUSH.md](MVP16B_PWA_WEB_PUSH.md) e [MVP16B_HOMOLOGACAO.md](MVP16B_HOMOLOGACAO.md).
>
> **30/11/2026 — Decisão de Roadmap & MVP-16A:**
> - **MVP-13B/C** encerrado tecnicamente na `main` (`f87ef194`, PR #53) e publicado; gates comerciais e financeiros pendentes seguem independentes sem bloquear novos MVPs.
> - **MVP-14 (Impressão Térmica)** temporariamente pausado por falta de bobina de papel térmico para homologação física (retomada prevista quando houver insumos).
> - **MVP-16A (Infraestrutura, Segurança, Confiabilidade e Preparação Comercial)** priorizado e implementado na branch `feat/mvp16a-infrastructure-security-reliability`. Próximos passos: revisão/CI/merge da PR do MVP-16A e sequência para **MVP-16B (PWA e Web Push)** / **MVP-16D (Redesign do Storefront)**. Ver [MVP16A_RELATORIO_FINAL.md](MVP16A_RELATORIO_FINAL.md).
>
> **30/11/2026 — H6 Final (Encerramento Técnico do MVP-13B/C, PR #53):** OAuth, Pix, webhook, estorno total real, split real, Payments API, tarifa efetiva, liquidação do lojista e Release Report `69420430` homologados em produção; contabilização de linhas e UI de **Demonstrativos importados** concluídas sem nova migration; pendências externas (`reserve`, `settled_platform_commission_cents` e `D0` do ledger MVP-10.6) registradas como gates comerciais em [MVP13BC_ENCERRAMENTO_TECNICO.md](MVP13BC_ENCERRAMENTO_TECNICO.md).
>
> **30/11/2026 — Release Report real:** tarefa e arquivo correlacionados; CSV de reserva contém a cobrança #94, com MP_FEE_AMOUNT 24 centavos versus tarifa 4 comprovada pela Payments API. Correção encaminha reserva à quarentena; conciliação automática e semântica financeira ainda dependem de homologação. [Diagnóstico](H6_RELEASE_REPORT_RESERVA_REAL_20261130.md).

> **H6 invalid_begin_date:** correção de datas e recuperação de rejeição implementadas e validadas localmente; migration #51 somente local, DEV permanece com 50 migrations. Aceitação real e deploy pendentes. [Detalhes](H6_INVALID_BEGIN_DATE_20261129.md).

> **29/11/2026 — #50 implantada no banco DEV:** backup atualizado restaurado/testado, aplicação exclusiva e gate 50/50 aprovados. Sem deploy ou alteração financeira. [Evidências](H6_MIGRATION50_DEV_20261129.md). Esta atualização prevalece sobre registros históricos anteriores.

> **H6 — integração real, 29/11/2026:** OAuth confirmou conta production e GET config/search/list HTTP 200; nenhuma tarefa ou relatório encontrado. Contrato corrigido: IDs separados, configuração assistida, technical_en/header_language, CSV com split e fuso da loja, preservando SWR. Migration #50 preparada e validada apenas em PostgreSQL 17.11 descartável; DEV segue com 49 migrations. Geração real, aplicação #50, deploy e homologação externa dependem de gates específicos. [Diagnóstico e procedimento](H6_RELEASE_REPORT_INTEGRACAO_REAL.md).

## Atualização vigente — 28/11/2026: H5 funcional homologado

O responsável confirmou pagamento real com split e homologou H5. Evidência no Supabase Cloud DEV: pedido #94, Xeque Mate, cobrança b26eb577-6de3-4a07-881d-bcb3160dd617, pagamento Mercado Pago 192108323474, confirmado às 06:19:13 BRT; status confirmed/approved, pedido paid, split_strategy=native_split, gross_cents=399, commission_cents=20, merchant_net_cents=379 (previsto antes da tarifa), snapshot pix_default_fixed v1, dois eventos com assinatura verificada e processamento concluído. Captura do calendário Mercado Pago da conta principal enviada pelo responsável indica R$ 0,20 a receber, liberação programada sábado 12, entre 06h e 07h; não equivale a saldo liberado. CI 46128735395 SUCCESS, implementação 7a2c285. Modo DEV simplificado MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED=true foi exercitado (provider_request.splitHomologation=true); não constitui ativação comercial.

H5 encerrado como gate funcional por decisão explícita. Permanecem para H6/revisão financeira: gateway_fee_cents, settled_merchant_net_cents, settled_platform_commission_cents e settled_at nulos; reconciliation_status=pending_settlement e financial_sync_status=pending. Nenhuma operação de estorno nessa cobrança; reversão proporcional parcial/total de split ainda não comprovada. Não presumir elegibilidade universal, KYC formal ou modalidade do banco pagador. Não promover capability global/contas automaticamente; registrar evidência específica e planejar ativação definitiva antes do lançamento, com flag de homologação desligada. H6 é o próximo gate (conciliação, liquidação, Release Report, ledger, reversões); pendências H4 anteriores (#171 e proteção RPC legada) permanecem rastreadas. PR #53 continua rascunho; sem merge, migration, alteração de flags ou deploy nesta atualização documental. Trello H5: https://trello.com/c/6A8FuUJ4.

Os relatos abaixo são históricos e, em caso de conflito, esta atualização prevalece.


> **Decisão do responsável — 28/11/2026: H4 homologado; H5 em andamento.** O responsável autorizou o encerramento do gate H4 funcional e a transição para H5. A evidência auditada confirma estorno total #178; não se presume estorno parcial comprovado, mantendo-o como teste complementar. Reconciliação #171, proteção da RPC legada e verificação final de CI permanecem pendências técnicas, não impedindo a preparação H5. Auditoria H5 somente leitura: conta produção Kigula authorized, live=true, provider_enabled/tenant_enabled/pix_enabled=true, split_enabled=false, require_native_split=false, allow_ledger_receivable=false, marketplace_contract_enabled=false, nativeSplit=unknown; sandbox não autorizado. O adaptador envia application_fee apenas para split nativo verificado e comissão positiva. O contrato bloqueia split sem capacidade comprovada ou aprovação comercial explícita de recebível. Próximo passo: confirmar Marketplace/KYC 6 e elegibilidade específica Pix com provedor; preparar teste controlado sem modificar flags até autorização específica. Referências oficiais: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites e https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace. Trello H5 em andamento: https://trello.com/c/6A8FuUJ4. Sem alteração financeira, migration, merge ou deploy nesta atualização.


> **Consolidação em 28/11/2026 (estado vigente; relatos anteriores preservados como histórico).** H1 OAuth de produção validado. H2: pedido #171, Pix real R$ 5,00, ID 190787099919, aprovado após troca da conta recebedora; crédito, storefront e gestor confirmados pelo responsável. H3: dois webhooks assinados e processados (pending→approved) às 06:25:28 e 06:26:07 de 27/11 (BRT); recuperação do QR e replay externo ainda requerem evidência específica se não cobertos pelos testes. H4: estorno total real do pedido #178, ID 190993449987, R$ 3,00, 28/11 às 04:21 BRT; cobrança e pedido refunded, 1 operação confirmada, recibo de 300 centavos, testes aprovados segundo responsável. H4 parcial ainda pendente; #171 mantém divergência de estorno manual (sem recibo externo); proteção adicional da RPC legada e verificação da CI pendentes. Sincronização financeira #178 pending; H6 não homologado. PR #53 permanece em rascunho, correção de roteamento no commit d78fc19d.

> **H5 — preparação técnica, não ativação.** Manter Payments API + OAuth vendedor e split desligado até comprovação. Verificar aplicação Marketplace, KYC 6, elegibilidade específica do Pix com application_fee e comprador de instituição externa (documentação exemplifica cartão e contém ressalva sobre saldo MP); confirmar junto ao provedor. Revisar flags, permissões, snapshot versionado, centavos, idempotência, testes mock/sandbox; R$ 0,20 fixos apenas regra de teste existente, não autorização comercial. Concluir pendências H4 antes de teste real com split. Piloto controlado somente mediante autorização específica: verificar bruto, tarifa efetiva, comissão creditada ao PedeHub, líquido vendedor e estornos proporcionais, evidência autoritativa por conta. Manter nativeSplit=unknown enquanto não comprovado; sem fallback ledger_receivable sem aprovação comercial explícita; ledger definitivo e H6 seguem separados. Referências: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace e https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites

### Melhorias futuras registradas

**Backlog de UX (não implementado nesta fase).** Central de Pagamentos: unificar estorno total/parcial com Conciliação; origem, bruto, já devolvido, saldo restante, motivo, valor validado, confirmação e histórico/estado do provedor. Gestor de pedidos: modal de cancelamento com motivo estruturado, seleção de item/variação/complemento indisponível e opção explícita de desativação temporária somente na unidade, com reativação e auditoria. Opções de estorno total automático, parcial ou pendente para tratamento posterior; preservar pedido remanescente quando apenas parte for cancelada; cancelamento integral com devolução parcial requer justificativa e política aplicável. Não estornar pagamento não recebido; tratar cobrança pendente. RBAC, isolamento, idempotência, recuperação, estoque/fidelidade e comunicação ao cliente, estados operacional/financeiro separados, sem falso sucesso nem fallback manual para gateway; respeitar iFood/99Food. Cartões: https://trello.com/c/ZiMbskFB e https://trello.com/c/cQ16XN8M. H5: https://trello.com/c/6A8FuUJ4.


> **Consolidação verificada em 26/11/2026.** Base `main@ff5ceba231f287d93ff0b4e368f89156cf105eda` (PRs #50, #51 e #52 integradas; CI `45871390370` SUCCESS; MVP-10.6 e Mercado Pago publicados passivamente no Dokploy e Vercel). A preparação H2–H6 está em revisão no [PR #53](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/53).
> **Supabase Cloud DEV `zuysaglsyixtxszmrlex`: 48/48 migrations sincronizadas** (incluindo #47 `20261126120000_mvp13bc_mercadopago_integration.sql` e #48 `20261126180000_mvp13b_mercadopago_oauth_attempts.sql`, SHA-256 `63A4D7569A0839EB159D99A1EB5FA770E81837FCFD0DF925F6FCAEF060F55780`).
> **MVP-15B.3:** homologado em HTTPS no piloto Xeque Mate. **MVP-10.5:** sincronização financeira manual homologada na Kigula (repasse `184388` centavos). **MVP-10.6:** publicado e homologado passivamente com ledger definitivo ainda desabilitado (`FINANCE_LEDGER_POSTING_ENABLED=false`). **Mercado Pago (MVP-13B/C).** H1 OAuth real de produção homologado na Kigula Delivery (`verified_live_mode=true`). H2–H6 aguardam homologação externa e `nativeSplit` segue `unknown`.
> **Guia operacional complementar (Trello):** https://trello.com/b/ZFza4VJC/novo-sistema-roadmap-do-saas-de-delivery-e-gestao-de-restaurantes (sem segredos).
> Histórico anterior: [ROADMAP_HISTORICO.md](ROADMAP_HISTORICO.md). Detalhes e ressalvas por entrega: [STATUS_DO_PROJETO.md](../STATUS_DO_PROJETO.md).

## Legenda: seis estados que não podem ser confundidos

1. **Código implementado:** funcionalidade existe no repositório.
2. **Integrado:** presente na `main`, CI aprovada.
3. **Banco implantado:** migrations aplicadas no **Supabase Cloud DEV** indicado acima; não implica backend ou app publicado.
4. **Aplicação publicada:** artefatos executando em Vercel/Dokploy; não comprova funcionamento externo nem configuração de cada feature flag.
5. **Homologado:** teste funcional comprovado para o cenário e ambiente indicado; homologação simulada/local não equivale à homologação real do provedor.
6. **Ativado comercialmente:** credenciais, concessões, configurações por loja e flags habilitadas para uso real. Requer autorização e plano de rollback específicos.

Toda mudança deve atualizar este roadmap, o status do projeto e documentação de ambiente. **Ativar serviço financeiro ou mover dados de banco são gates distintos de merge e deploy.**

## 1. Plataforma e funcionalidades comerciais/operacionais

| Entrega | Código / `main` | DEV / publicação | Homologação e pendências reais |
| --- | --- | --- | --- |
| **Fundação — monorepo, Next.js, NestJS, TypeScript, contratos/UI compartilhados** | Integrado | API e dois frontends publicados | CI pós-merge verde; manter regressões e observabilidade |
| **Auth Supabase, PKCE, onboarding e isolamento multi-tenant/multi-loja** | Integrado | Cloud DEV aplicado | Segurança/RLS e fluxo básico validados em DEV; acompanhar configurações do ambiente efetivamente servido |
| **Catálogo digital, categorias, produtos, variações, complementos, imagens, combos e vitrine** | Integrado | Cloud DEV e storefront | Cardápio público e catálogo operacionais; continuar revisão visual e testes em lojas piloto |
| **Carrinho, checkout, modalidades, entrega, cupons, pedidos e rastreio público (03A–03C.3)** | Integrado | Cloud DEV / apps publicados | Fluxos idempotentes, status e acompanhamento previamente testados |
| **Áreas de entrega geográficas/Geoapify (03C.4–03C.5B)** | Integrado | Cloud DEV | Modo LEGACY padrão; SHADOW/GEOGRAPHIC exigem liberação e testes por loja |
| **Equipe, papéis, convites e permissões (P3A)** | Integrado | Cloud DEV | E-mail real por SMTP e entregabilidade ainda dependem de validação externa |
| **Entregadores, atribuição e rastreio (P3B/P3C)** | Integrado | Cloud DEV | Funcionalidade já testada em DEV; piloto em campo recomendado |
| **Dashboard de loja e clientes (03C.6, MVP-04)** | Integrado | Cloud DEV | Operação básica disponível; conferir dados de pilotos |
| **Pagamentos manuais, gestão de caixa, sangria e fechamento (MVP-05)** | Integrado | Cloud DEV | Fluxos transacionais e testes de regressão; **não confundir com Pix online** |
| **PDV, comandas e KDS (MVP-06)** | Integrado | Cloud DEV | Fluxos de operação testados; homologação de periféricos é separada |
| **Estoque, fichas técnicas, receitas, CMV e fornecedores (MVP-07)** | Integrado | Cloud DEV | Funcionalidades construídas; acompanhar acurácia de inventário em campo |
| **Financeiro da loja, fluxo de caixa, contas e DRE (MVP-08)** | Integrado | Cloud DEV | Gestão interna implementada; conciliação bancária externa não deve ser presumida |
| **Marketing, cupons, cashback, fidelidade e CRM (MVP-09)** | Integrado | Cloud DEV | Fluxos internos testados; validar campanhas em piloto |
| **Horários/status operacional da loja (MVP-12/12.1)** | Integrado | Cloud DEV | Testes integrados; horários overnight e storefront tratados |

## 2. Marketplaces, impressão e pagamentos online

| Entrega | Implementação / banco | Situação atual e gate restante |
| --- | --- | --- |
| **MVP-10–10.4 — Hub 99Food, pedidos e conciliação oficial de extratos** | Integrado; migrations do módulo no Cloud DEV | Webhooks/polling e reconciliação implementados; homologação da API oficial e testes comerciais em campo permanecem separados. Não inferir que workers estejam ativos pela existência do código |
| **MVP-10.5 — 99Food Financial API v3** | Integrado na `main`; sincronização manual homologada na Kigula Delivery (`184388` centavos confirmados) | Auto-sync e workers permanecem desligados (`false`) |
| **MVP-10.6 — Central Financeira, Contas e Rentabilidade Multicanal** | **Publicado em modo sombra e homologado passivamente** (`main@8b78fdca`, PR #50, CI `45767539992`, DEV `46/46`, Dokploy/Vercel READY) | Redesign integral da conciliação, contas/caixas com 4 saldos separados, ledger balanceado imutável (`FINANCE_LEDGER_POSTING_ENABLED=false`), D0 + saldos iniciais auditados (#46), roteamento automático, entregas próprias/antecipados, rentabilidade multicanal com CMV histórico, DRE integrado SQL e `preview_finance_backfill` SQL. Ativação comercial e auto-sync 99Food mantidos desligados |
| **MVP-11 — iFood (PR #20 Draft)** | Rascunho, **não integrado**; migration iFood #34 mantida fora da sequência principal | Requer certificação de escopo, vínculo merchant↔tenant/store, revisão de segurança e merge/deploy separados |
| **MVP-14 — Impressão ESC/POS 58/80mm + agente Windows** | PR #31 integrada; migration **#37 aplicada** Cloud DEV; simulador, spooler, TCP e API implementados | Homologação com **impressora física real** (USB/LAN), confiabilidade de spooler, cut/beep e piloto por loja pendentes; não declarar implantado em máquinas de clientes |
| **MVP-13A — Estratégia de Pix, split e cobrança SaaS** | Integrado; contratos/ADRs, política versionada de comissão | Contratos não autorizam cobrança nem transferências reais |
| **MVP-13B — Pix online Mercado Pago, OAuth, webhooks, charge/refund** | PR #53 (`fix/mercadopago-production-payment-readiness`); migrations **51/51 aplicadas no DEV**; **tecnicamente encerrado** | Homologado em produção (OAuth, Pix, webhook, estorno total, split real); estorno parcial e liberação comercial geral permanecem como gates comerciais ([MVP13BC_ENCERRAMENTO_TECNICO.md](MVP13BC_ENCERRAMENTO_TECNICO.md)) |
| **MVP-13C — Conciliação financeira Pix** | PR #53; contabilização exata de linhas e UI comercial de **Demonstrativos importados** concluídas | Payments API, tarifa efetiva, liquidação do lojista e Release Report `69420430` homologados; modelo `reserve` em quarentena segura e `settled_platform_commission_cents = NULL` até evidência na conta principal PedeHub |
| **Gate H0–H6 Mercado Pago** | Plano [MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md](MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md) | Homologar sandbox OAuth, Pix, webhook, reembolso, split Pix `application_fee` e liquidação; contrato/capacidade comprovada antes de qualquer `verified` |
| **MVP-13D — Automação de cobrança SaaS/recebíveis** | Planejamento, não confundir com o faturamento interno do MVP-15 | Integração externa de cobrança, inadimplência, repasse de comissão, fiscal e operação financeira ainda pendentes |

## 3. Administração SaaS e assistência

| Entrega | Estado | Escopo e próximos requisitos |
| --- | --- | --- |
| **MVP-15 — Super Admin / Control Plane** | **Integrado**, migration **#39 aplicada** Cloud DEV; app Super Admin publicado | Planos e versões, assinaturas, billing interno e memória de cálculo, papéis da equipe, MFA AAL2, suporte/tickets, acesso temporário auditado, auditoria e regras Pix. **Cobrança externa automática e split operacional não ativados** |
| **MVP-15B.1 — Workspace de inspeção aprofundada** | Integrado; diagnóstico somente leitura | Produtos, categorias, complementos, cupons e pedidos com dados pessoais protegidos; não equivale à edição do lojista |
| **MVP-15B.2 — Sessão assistida no merchant-web REAL** | **Integrado, publicado e homologado em HTTPS**; PR #42; migration **#40 aplicada** Cloud DEV | Botão antigo reutilizado; handoff POST único, cookie HttpOnly/Secure, banner e sair/revogar; leitura real de dashboard, catálogo e pedidos; MFA AAL2, isolamento, sem membership e sem escrita |
| **MVP-15B.3 — Edição assistida COM consentimento do lojista** | **Integrado na `main`, Banco DEV 42/42 (#41/#42), publicado e funcionalmente homologado em HTTPS (piloto Xeque Mate)** | PR #46 integrada (`main@b54ac246`, CI `45424941656` verde); migrations #41 (`CEB9B355...`) e #42 (`3DF5BE84...`) aplicadas no DEV (`42/42`). **Publicação e homologação real em HTTPS confirmadas pelo proprietário do projeto no tenant `82880433-f54c-4133-b089-cd356d275088` (Xeque Mate).** A aprovação funcional do piloto **não** equivale à liberação comercial geral para todos os tenants (mantida sob governança restrita de flags) |
| **MVP-15B.4 — Expansão read-only de módulos** | Planejado / dependerá de 15B.3 | Estoque, marketing, financeiro etc. **Não** herdam automaticamente acesso: modelos de leitura, LGPD, retenção e permissões específicos |
| **MVP-16 (A / B / C) — Infraestrutura, PWA/Push e Piloto** | Planejado | Detalhado na seção 5 abaixo (infraestrutura/segurança, PWA progressiva/Web Push e piloto comercial) |

## 4. Backlog de liberação imediata — prioridades operacionais

| Prioridade | Próxima ação / gate | Requisitos para aprovar |
| --- | --- | --- |
| **P0** | **Redeploy manual da API no Dokploy + Homologação controlada em HTTPS do MVP-15B.3** | Publicar `apps/api` (`main@b54ac246`) no Dokploy, validar `GET /api/platform/assistance/catalog-consent/requests` (`401`/`403` em vez de `404`), habilitar temporariamente `ASSISTED_CATALOG_EDIT_ENABLED=true` + `ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS=<TENANT_TESTE_UUID>` e concluir o roteiro de homologação real em HTTPS |
| **P1** | **Homologação da 99Food Financial API (Gate G0–G6)** | Evidência de permissão financeira real pelo provedor, fluxo privilegiado/auditado de `financial_api_authorized`, flags desligadas até teste real e primeiro sync manual em loja teste |
| **P1** | **Homologação Pix e split Mercado Pago (Gate H0–H6)** | Conta vendedor OAuth sandbox, capacidade de split Pix `application_fee` comprovada, webhook/refund/settlement e ledger auditado, sem dinheiro real por padrão |
| **P2** | **Impressão térmica real (MVP-14)** | Homologação em campo com impressora física USB/LAN, confiabilidade de spooler, cut/beep, reconexão e piloto por loja |
| **P2** | **Cobrança automática de assinaturas SaaS (MVP-13D)** | Integração externa de cobrança recorrente, inadimplência, repasse de comissão, emissão fiscal e política de retry/rollback |
| **P2** | **Retomada do MVP-11 iFood (PR #20 Draft)** | Conforme aprovação externa do provedor, certificação de escopo, vínculo merchant↔tenant/store, revisão de segurança e migration #34 isolada |

## 5. Roadmap Master — Expansão Proposta de Produto e Plataformas

> **Nota de planejamento:** as numerações abaixo (`MVP-16A` a `MVP-26`) são uma **proposta de roadmap** sujeita à revisão das dependências operacionais e comerciais acima. Nenhuma destas etapas foi iniciada em código. Referências: [MATRIZ_FUNCIONALIDADES.md](MATRIZ_FUNCIONALIDADES.md), [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) e [AGENTS.md](../AGENTS.md).

| Fase / MVP (proposta) | Escopo principal | Dependências e observações |
| --- | --- | --- |
| **MVP-16A — Infraestrutura, Segurança e Confiabilidade** | Hardening de produção, observabilidade (logs/métricas/alertas), SLOs, backups automatizados/restore drill, LGPD e testes de carga | Pré-requisito para escala comercial |
| **MVP-16B — PWA e Web Push** | Manifest, Service Worker com cache estrito (sem cache de `/api/*`, tokens ou PII) para `merchant-web` e `storefront`, e Web Push consentido | Formalizado em [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) |
| **MVP-16D — Storefront Profissional, White-label e Portal do Cliente** | Executar **antes do piloto comercial definitivo** (escopo aprovado em 01/12/2026): redesign profissional responsivo; editor de identidade visual por loja (logo, capa, cores, descrição comercial); ícones PWA personalizados por loja (`Apple Touch Icon`, `maskable`) e manifest dinâmico; Open Graph, SEO, favicon e compartilhamento personalizado no WhatsApp; QR Code do cardápio; autenticação segura do consumidor (separada da identidade operacional) com compra como visitante preservada; perfil, endereços, favoritos, pedidos, histórico e pedir novamente com revalidação de produtos/preços; cupons, cashback, extrato, resgate, fidelidade e recompensas; acompanhamento, status financeiro, cancelamento, estorno e pós-venda; preferências, privacidade, avaliação e suporte; correção de `.detail-image` | Reutiliza módulos de clientes e marketing existentes; isolamento estrito entre tenants e política explícita para filiais; **MVP-17/23** e **MVP-24** permanecem separados |
| **MVP-16C — Piloto Comercial** | Operação assistida com lojas piloto reais, validação de ponta a ponta em campo (pedidos, impressão, financeiro, suporte) | Depende de MVP-16A, MVP-16D e gates financeiros/impressão aplicáveis |
| **Hub de Integrações (consolidação transversal)** | Corrigir estados estáticos `"Planejado"` e botões desabilitados em `apps/merchant-web/src/app/integrations/page.tsx` durante a consolidação de cada módulo: **Pix** (gerenciamento Mercado Pago, OAuth, capacidades e estados reais), **Impressoras** (reutilizar `/settings/printing`, sem módulo duplicado), estados dinâmicos por tenant/loja, RBAC e entitlements | Preservar a integração operacional da 99Food; não declarar conectado sem evidência real |
| **MVP-17 — Catálogo e Conversão Avançada** | Melhorias de vitrine, combos/sugestões, upsell/cross-sell, destaques e otimização de funil de conversão no `storefront` | Sobre a fundação atual de `CatalogModule` e `storefront` |
| **MVP-18 — Receitas e Precificação Inteligente por Canal** | Evolução de fichas técnicas/CMV para margem e precificação diferenciada por canal (vitrine, balcão, 99Food, iFood) | Depende de `InventoryModule` (MVP-07) e integrações |
| **MVP-19 — Mesas, Comandas e Garçom** | Gestão completa de salão, mesas, abertura/transferência de comandas e fluxo operacional de garçom | Extensão do `PosModule` / `OrdersModule` (MVP-06) |
| **MVP-20 — Logística Avançada** | Roteirização inteligente, despacho multi-entregador, ETA dinâmico e telemetria operacional | Evolução de `DeliveriesModule` (P3B/P3C) e `DeliveryAreasModule` |
| **MVP-21 — Aplicativo Gestor (`merchant-mobile`)** | App Android/iOS em React + Vite + Capacitor compartilhando `@saas/contracts`/`@saas/permissions`, alertas de pedidos, status da loja e notificações nativas (FCM/APNs) | Conforme [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) |
| **MVP-22 — Aplicativo Entregador (`driver-mobile`)** | App Android/iOS em React + Vite + Capacitor para aceite/entrega de corridas, notificações nativas e rastreamento GPS em segundo plano somente com solução especializada e consentimento explícito | Conforme [ARQUITETURA_MOBILE_PWA.md](ARQUITETURA_MOBILE_PWA.md) e LGPD |
| **MVP-23 — CRM e Automações** | Segmentação avançada, réguas automáticas de recompra/aniversário e campanhas orientadas a eventos | Evolução de `MarketingModule` (MVP-09) |
| **MVP-24 — WhatsApp e Inteligência Artificial** | Atendimento automatizado, tomada de pedidos, retomada de carrinho e notificações via WhatsApp com consentimento e limites de custo/privacidade | Exige arquitetura dedicada de IA, provedor oficial e compliance |
| **MVP-25 — Fiscal** | Emissão de NF-e/NFC-e e conformidade tributária por UF/município (não confundir com recibos ESC/POS não fiscais do MVP-14) | Exige integração fiscal credenciada e certificado A1/A3 |
| **MVP-26 — Franquias e Inteligência de Negócios** | Painel consolidado de redes/franquias, royalties, benchmarks multiunidade e BI executivo | Sobre a fundação multi-tenant/multiloja |

## 6. Política de segurança operacional

- **Supabase Cloud DEV `zuysaglsyixtxszmrlex`** é o único banco cuja sequência de **40 migrations** foi verificada nesta consolidação; aplicação em self-hosted/produção requer inventário próprio.
- **Mercado Pago:** zero contas `payment_provider_accounts` e zero cobranças `payment_charges` no Cloud DEV consultado em 24/11; `application_fee` é gated e o código Pix atual ainda é **sandbox-only**. Não habilitar Pix/split em produção por alteração manual de flags.
- **99Food Financial:** preferências `financial_api_enabled` e autorização `financial_api_authorized` são controles distintos; botão da loja **não** concede escopo financeiro externo. Nunca marcar repasse bancário como confirmado com base apenas na API.
- **Worker 99Food:** `INTEGRATIONS_WORKER_ENABLED` deve estar **explicitamente** `false` no ambiente de homologação passiva; o código atual inicia o worker se essa variável estiver ausente. Quando manual sync autorizado, delimitar processo/lojas/credenciais e depois executar testes de auto-sync.
- Gates obrigatórios distintos para merge, migration DEV, alteração de segredos/flags, deploy, external API e liberação comercial. Não publicar valores de segredo nem contas de cliente.

**Leitura complementar:** [Gate financeiro de 24/11](FINANCIAL_ENABLEMENT_GATE_20261124.md).
# H6 — implementação técnica em 28/11/2026

Fila de relatórios, recuperação com fencing, conciliação por responsável financeiro, integração com outbox canônica, deduplicação econômica e painel operacional implementados na branch da PR #53. Migration #49 preparada e validada em PostgreSQL 17.11 descartável; DEV mantém 48 migrations. Homologação externa H6 continua pendente, com gates separados para migration, publicação e posting. A aplicação não inventa taxa, liberação ou reversão da comissão da plataforma. Procedimento: [H6_CONCILIACAO_OPERACAO.md](H6_CONCILIACAO_OPERACAO.md).

Atualização operacional em 28/11/2026: #49 aplicada exclusivamente no DEV após autorização, backup restaurado e teste na cópia. Gate **49/49**, sem alteração dos dados existentes. Deploy, ledger e homologação externa continuam separados. [Evidências](H6_MIGRATION49_DEV_20261128.md).

29/11/2026: atualização silenciosa do painel, sem desmontar indicadores durante polling; tarefas ativas e visibilidade controlam o intervalo, respostas antigas são descartadas e o escopo de tenant/loja é isolado. Oito cenários de navegador aprovados. Sem mudança financeira, backend ou schema. [Correção visual H6](H6_ATUALIZACAO_SILENCIOSA.md).

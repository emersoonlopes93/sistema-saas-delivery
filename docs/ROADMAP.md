# ROADMAP OFICIAL — PEDEHUB | SaaS Multi-Tenant para Delivery

> **Consolidação verificada em 24/11/2026.** Código `main@18ac7a4b3b6b9b27b31b7e60863321cd5c4e345a` (PR #42 integrada; CI pós-merge `45279104911` aprovada).
> **Supabase Cloud DEV `zuysaglsyixtxszmrlex`: 40/40 migrations aplicadas, versão mais recente `20261123120000`, projeto `ACTIVE_HEALTHY`.** Essas evidências **não demonstram** aplicação das mesmas migrations em uma instalação Supabase self-hosted ou banco de produção distinto.
> **Publicação da PR #42:** Super Admin `pedehub-admin.vercel.app` e merchant-web `pedehub.vercel.app` em Vercel `READY`; API `api2.kigula.dpdns.org` em Dokploy `done`. Homologação HTTPS do MVP-15B.2 **confirmada pelo usuário**.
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
| **MVP-10.5 — 99Food Financial API v3** | PR #32 integrada; migration **#38 aplicada** no Cloud DEV; backend, cliente, persistência, fila e painel `/finance/reconciliation` disponíveis | **NÃO homologada com API financeira externa.** No DEV: **2 conexões operacionais 99Food** `connected/enabled` (ambiente `production`), mas `financial_api_enabled=false`, `financial_api_authorized=false` em ambas; **0 sync runs, 0 bills, 0 settlements**. Falta concessão financeira externa comprovada, fluxo privilegiado/auditado de autorização e teste com dados reais |
| **MVP-11 — iFood (PR #20 Draft)** | Rascunho, **não integrado**; migration iFood #34 mantida fora da sequência principal | Requer certificação de escopo, vínculo merchant↔tenant/store, revisão de segurança e merge/deploy separados |
| **MVP-14 — Impressão ESC/POS 58/80mm + agente Windows** | PR #31 integrada; migration **#37 aplicada** Cloud DEV; simulador, spooler, TCP e API implementados | Homologação com **impressora física real** (USB/LAN), confiabilidade de spooler, cut/beep e piloto por loja pendentes; não declarar implantado em máquinas de clientes |
| **MVP-13A — Estratégia de Pix, split e cobrança SaaS** | Integrado; contratos/ADRs, política versionada de comissão | Contratos não autorizam cobrança nem transferências reais |
| **MVP-13B — Pix online Mercado Pago, OAuth, webhooks, charge/refund** | PR #26 integrada; migration **#35 aplicada**; adapter/backend transacional implementado | **Não habilitado nem homologado com provedor real.** Backend atual exige conta `sandbox` verificada e flags por conta/tenant/Pix; `nativeSplit` segue `unknown` até prova externa |
| **MVP-13C — Conciliação financeira Pix** | PR #27 integrada; migration **#36 aplicada**; painel Vercel Production habilitado somente visualmente por `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=true` | UI tecnicamente homologada; eventos, Release Report/settlement externo, Pix online, split e estorno real **não** homologados/ativados; uploads manuais ficam em quarentena |
| **Gate H0–H6 Mercado Pago** | Plano [MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md](MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md) | Homologar sandbox OAuth, Pix, webhook, reembolso, split Pix `application_fee` e liquidação; contrato/capacidade comprovada antes de qualquer `verified` |
| **MVP-13D — Automação de cobrança SaaS/recebíveis** | Planejamento, não confundir com o faturamento interno do MVP-15 | Integração externa de cobrança, inadimplência, repasse de comissão, fiscal e operação financeira ainda pendentes |

## 3. Administração SaaS e assistência

| Entrega | Estado | Escopo e próximos requisitos |
| --- | --- | --- |
| **MVP-15 — Super Admin / Control Plane** | **Integrado**, migration **#39 aplicada** Cloud DEV; app Super Admin publicado | Planos e versões, assinaturas, billing interno e memória de cálculo, papéis da equipe, MFA AAL2, suporte/tickets, acesso temporário auditado, auditoria e regras Pix. **Cobrança externa automática e split operacional não ativados** |
| **MVP-15B.1 — Workspace de inspeção aprofundada** | Integrado; diagnóstico somente leitura | Produtos, categorias, complementos, cupons e pedidos com dados pessoais protegidos; não equivale à edição do lojista |
| **MVP-15B.2 — Sessão assistida no merchant-web REAL** | **Integrado, publicado e homologado em HTTPS**; PR #42; migration **#40 aplicada** Cloud DEV | Botão antigo reutilizado; handoff POST único, cookie HttpOnly/Secure, banner e sair/revogar; leitura real de dashboard, catálogo e pedidos; MFA AAL2, isolamento, sem membership e sem escrita |
| **MVP-15B.3 — Edição assistida COM consentimento do lojista** | **PRÓXIMO — plano e desenho, ainda sem código de escrita** | Autorização explícita owner/admin do tenant; escopos mínimos para catálogo; sessão curta; revogação imediata; auditoria transacional antes/depois; fail-closed. Documento [MVP15B3_EDICAO_ASSISTIDA_COM_CONSENTIMENTO_PLANO.md](MVP15B3_EDICAO_ASSISTIDA_COM_CONSENTIMENTO_PLANO.md) |
| **MVP-15B.4 — Expansão read-only de módulos** | Futuro / dependerá de 15B.3 e revisão independente | Estoque, marketing, financeiro etc. **Não** herdam automaticamente acesso: modelos de leitura, LGPD, retenção e permissões específicos |
| **MVP-16 — Piloto e preparação de lançamento** | Planejado | Contas piloto, métricas/SLO, carga, segurança/LGPD, backups/restore, suporte, documentação e homologação de providers e periféricos |

## 4. Backlog de liberação — prioridades e ordem recomendada

| Prioridade | Próxima ação / gate | Requisitos para aprovar |
| --- | --- | --- |
| **P0** | Formalizar homologação MVP-15B.2 e manter observabilidade pós-publicação | Validar expiração/revogação e permissões em HTTPS após mudanças de infraestrutura |
| **P1** | **MVP-15B.3 — RFC, migration aditiva e fluxo de consentimento tenant** | Especificação + threat model; PR isolada; testes concorrentes de auditoria e revogação; **sem deploy/merge/migration sem gate próprio** |
| **P1** | **99Food Financial API — Gate de credenciais/autorização financeira** | Evidência de permissão da loja pelo provedor, rota/serviço de concessão **privilegiada, hoje ausente no controller**; flags desligadas até teste real; primeiro sync manual em loja teste |
| **P1** | **Mercado Pago — Gate H0–H6 / Pix e split sandbox** | Conta vendedor OAuth sandbox, capacidade de split Pix `application_fee` comprovada, webhook/refund/settlement e ledger auditado, sem dinheiro real por padrão |
| **P2** | MVP-14, impressão física e operador local | Pelo menos uma impressora USB/LAN real, reconexão, filas/leases e reimpressões |
| **P2** | 99Food auto-sync e workers | Apenas após sync manual, deduplicação, rollback, alertas e limites; worker compartilhado requer isolamento |
| **P2** | iFood PR #20 | Desbloqueio e homologação externa de merchant/loja |
| **P3** | MVP-13D + MVP-16 | Cobrança SaaS externa, fiscal/regulatório, piloto com clientes, escalabilidade e lançamento |

## 5. Visão futura — itens solicitados, ainda sem aceite de implementação

| Área | Intenção | Situação |
| --- | --- | --- |
| **Agente de IA/WhatsApp** | Atendimento, tomada de pedidos, retomada de carrinho e automações com consentimento | Não está homologado como agente IA de produção; requer arquitetura, custo/privacidade e integração autorizada |
| **Roteirização avançada e rastreio em tempo real** | Otimizar múltiplos entregadores, ETA e mapa operacional | Fundação de entregas/rastreio existe; otimização avançada e telemetria em campo pendentes |
| **App Android/tablet via Capacitor** | Empacotar experiência de loja/entregador com notificações e periféricos nativos | Futuro; web responsivo existente, app nativo não homologado |
| **Operação multiunidade mais avançada** | Franquias, relatórios consolidados, central de campanhas e comanda de garçom completa | A fundação multi-tenant/multiloja existe; extensões específicas dependem de novo escopo |
| **Tributário e documentos fiscais** | NF-e/NFC-e, documentos fiscais e conformidade por localidade | Não implementado; não confundir recibo ESC/POS não fiscal com documento fiscal |
| **Novos provedores de pagamento** | Gateways alternativos e split, recebíveis, cartão online | Contrato multi-gateway previsto; apenas adapter MP Pix foi iniciado e está em homologação |

Estes itens são **backlog estratégico**, sem datas ou compromisso de implantação. Não contar como entregas concluídas.

## 6. Política de segurança operacional

- **Supabase Cloud DEV `zuysaglsyixtxszmrlex`** é o único banco cuja sequência de **40 migrations** foi verificada nesta consolidação; aplicação em self-hosted/produção requer inventário próprio.
- **Mercado Pago:** zero contas `payment_provider_accounts` e zero cobranças `payment_charges` no Cloud DEV consultado em 24/11; `application_fee` é gated e o código Pix atual ainda é **sandbox-only**. Não habilitar Pix/split em produção por alteração manual de flags.
- **99Food Financial:** preferências `financial_api_enabled` e autorização `financial_api_authorized` são controles distintos; botão da loja **não** concede escopo financeiro externo. Nunca marcar repasse bancário como confirmado com base apenas na API.
- **Worker 99Food:** `INTEGRATIONS_WORKER_ENABLED` deve estar **explicitamente** `false` no ambiente de homologação passiva; o código atual inicia o worker se essa variável estiver ausente. Quando manual sync autorizado, delimitar processo/lojas/credenciais e depois executar testes de auto-sync.
- Gates obrigatórios distintos para merge, migration DEV, alteração de segredos/flags, deploy, external API e liberação comercial. Não publicar valores de segredo nem contas de cliente.

**Leitura complementar:** [Gate financeiro de 24/11](FINANCIAL_ENABLEMENT_GATE_20261124.md).

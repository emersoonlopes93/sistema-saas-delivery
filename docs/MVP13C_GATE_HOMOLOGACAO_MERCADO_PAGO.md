# Gate de homologação Mercado Pago — após o MVP-13C

**Estado em 22/11/2026:** planejamento e critérios de aceite; **nenhuma homologação real do Mercado Pago executada**.
**Base de código:** `main@785ac3a549c1f435a105e27c75d34d4564413138`.
**Banco de desenvolvimento:** Supabase Cloud DEV `zuysaglsyixtxszmrlex`, 36/36 migrations; **Supabase self-hosted fora de escopo**.
**Interface:** painel de conciliação Pix habilitado somente no Vercel Production do `merchant-web`; API Dokploy no mesmo SHA.
**Restrição central:** não ativar cobrança Pix online, `nativeSplit`, split, recebíveis, webhooks operacionais, polling ou recovery workers; não criar transações externas sem autorização específica.

## 1. Distinção de marcos

- **Concluído:** implementação e integração dos MVPs 13A/13B/13C, migration #36 no Cloud DEV, API e painel implantados, E2E isolados e aceite visual da interface.
- **Ainda não comprovado:** OAuth de vendedor com contas de teste reais do Mercado Pago, Pix autorizado pelo provedor, entrega e recuperação de webhooks reais, reembolsos reais em sandbox, tarifa efetiva, liquidação, relatório de liberações e split nativo com `application_fee`.
- **Não autorizado:** habilitação comercial, testes com dinheiro real, mudança de flags remotas, criação de credenciais em ambientes ativos, aplicação de migrations, deploys ou alterações no PR #20 Draft.
- A definição de **Homologado** do `docs/ROADMAP.md` exige evidência ponta a ponta com provedor externo, não apenas mocks, testes unitários ou screenshots.

## 2. Pré-requisitos — Gate H0 (somente leitura)

1. Confirmar `main`, CI, deployment da API e do painel, Supabase Cloud DEV 36/36, isolamento tenant/loja e estado fail-closed.
2. Revisar os contratos `packages/contracts/src/payment-provider.ts` e `pix-split.ts`; adapter `apps/api/src/modules/payments/mercado-pago.pix.provider.ts`; serviços `pix-payments.service.ts`, `pix-reconciliation.service.ts`; controllers, webhook e runner finito de recuperação.
3. Conferir a documentação oficial **atual** do Mercado Pago sobre contas de teste, Pix, OAuth, notificações, estornos, split 1:1 e relatórios. Não inferir que o sandbox suporta cada cenário: registrar limitações por produto/conta.
4. Inventariar pré-requisitos de aplicação de teste, seller/payer de teste, credenciais, URL de callback, webhook e segredo de assinatura; registrar somente presença/ausência, ambiente e escopo, **nunca valores secretos**.
5. Definir ambiente isolado com base descartável, snapshots/backup recuperáveis e endpoints não comerciais; sem reutilizar credenciais de produção. Qualquer escrita em Supabase DEV ou provedor requer nova autorização explícita.
6. Definir observabilidade: IDs de correlação, idempotência, eventos e relatórios; logs sem token, QR Pix, dados pessoais ou segredos. Preparar procedimento de interrupção e restauração.
7. Verificar que `MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit` permanece `'unknown'` e todas as flags operacionais de Pix/split/workers continuam desativadas.

**Saída H0:** inventário de pendências e matriz de capacidade do sandbox; GO/NO-GO para **preparar** ambiente de testes, sem acionar o provedor.

## 3. Matriz de homologação proposta (cada execução requer autorização separada)

| Gate | Cenários obrigatórios | Evidência mínima | Critério de bloqueio |
| --- | --- | --- | --- |
| **H1 — OAuth e identidade** | `state` + PKCE, callback, vínculo seller/tenant/store, `live_mode`, code replay, renovação/rotação, duas sessões concorrentes e reautorização | Identidade da conta consultada independentemente, escopo, timestamps, falhas/retries e isolamento sem tokens | Conta/ambiente divergente, token incerto, replay aceito ou vazamento de escopo |
| **H2 — Cobrança Pix** | `POST /v1/payments` com `X-Idempotency-Key`, QR/expiração, retry/timeout/unknown, moeda BRL, pagamento pendente/aprovado/expirado quando suportado | IDs anonimizados, valores de teste, chave idempotente mascarada, resposta autoritativa e ausência de duplicidade | Criação duplicada, confirmação sem fonte autoritativa ou capacidade do sandbox não comprovada |
| **H3 — Webhooks e concorrência** | HMAC `x-signature`/`x-request-id`/`data.id`, assinatura inválida, replay, ordem invertida, 503/reentrega, leases/fencing, isolamento tenant/store | Logs redigidos, eventos e hashes, efeitos financeiros exatamente uma vez | ACK falso, processamento cruzado, replay com efeitos duplicados ou estado incerto tratado como sucesso |
| **H4 — Estornos** | Total e parcial, resposta pendente, timeout, recibos externos, webhook antes/depois da resposta, reembolso repetido e comissão | IDs de estorno, estados externos e locais, ledger antes/depois, reversão idempotente | Estorno duplicado, perda de correlação, regressão financeira ou compensação inventada |
| **H5 — Split Pix** | Seller/payer teste, `application_fee`, tarifa do gateway, líquido do vendedor, reembolsos e diferenças de capacidades | Evidência autoritativa do provedor por conta e cenário; confronto com `commission_snapshot` | **Manter `nativeSplit='unknown'`** se não houver prova real, inclusive se o sandbox não suportar o cenário |
| **H6 — Liquidação e relatórios** | `fee_details`, `money_release_status`, `money_release_date`, `net_received_amount`; Release Report oficial (tarefa/download CSV), linhas, `SOURCE_ID`/`EXTERNAL_REFERENCE`, deduplicação e quarentena | Amostra sanitizada do layout, IDs de tarefa, mapeamento por cobrança, valores brutos/taxas/líquidos/estornos e timestamps | Não inventar tarifa/líquido quando `NULL`; não promover CSV manual a prova autoritativa |

A ordem H1→H6 é sugerida, mas a execução deve ser dividida em mudanças pequenas e reversíveis. Se o sandbox não permitir Pix liquidado ou split real, registrar **não homologado** e definir teste controlado posterior, sem falsificar evidências.

## 4. Gates de segurança e integridade

- **Multi-tenant:** cada leitura/escrita usa `tenant_id` e `store_id` do contexto autenticado, sem dados de outra unidade; RBAC e entitlement preservados.
- **Idempotência:** a mesma tentativa financeira mantém a chave original; timeout ou `unknown` não autoriza nova chave nem cobrança/estorno compensatório.
- **Ledger:** não há dupla comissão, dupla confirmação, liquidação com prova de origem não verificada nem regressão de saldo; divergências ficam em quarentena.
- **Procedência:** upload HTTP de CSV permanece `manual_upload_fixture` em quarentena, nunca prova de liquidação; evidência do provedor exige validação de conta, identidade e integridade.
- **Credenciais:** somente backend/cofre; `NEXT_PUBLIC_*` não pode conter segredos. OAuth e webhooks reais exigem segregação de ambientes e aprovação.
- **Recuperação:** testar reprocessamento finito e reversível em ambiente isolado; não agendar `pix-webhook-recovery.runner.ts` nem ativar polling em produção por inferência.
- **Isolamento de escopo:** PR #20 iFood permanece Draft; nenhuma alteração em Vercel, Dokploy, Supabase self-hosted, migrations ou feature flags sem autorização.

## 5. Relatório final esperado

Para cada gate, registrar: ambiente/contas de teste (sem segredos), versão do código, data, casos executados, resultados e falhas, evidência externa redigida, diferenças banco/provedor, risco residual e **GO/NO-GO individual**.

A aprovação de H0–H6 **não ativa automaticamente Pix/split**. Ativação operacional futura requer plano de rollout por tenant/loja, observabilidade, limites, rollback e autorização específica; MVP-13D (planos/assinaturas) permanece independente e não iniciado.

## 6. Próxima ação autorizável

**Somente Gate H0 (read-only):** inventário técnico e de capacidades oficiais do Mercado Pago, identificação dos pré-requisitos ausentes e proposta de harness isolado. Não criar contas, configurar segredos, disparar OAuth, criar Pix, estornar, ingerir relatórios reais, ativar flags ou realizar deploy nesta etapa.

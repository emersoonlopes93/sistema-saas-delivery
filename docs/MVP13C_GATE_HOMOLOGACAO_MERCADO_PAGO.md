# Gate de homologação Mercado Pago — após o MVP-13C

> **30/11/2026 — Encerramento Técnico H6 Final (PR #53, `51/51` migrations no DEV):** OAuth, Pix, webhook, estorno total real, split real, Payments API, tarifa efetiva, liquidação do lojista e Release Report `69420430` homologados em produção. Contabilização de linhas e UI de **Demonstrativos importados** concluídas sem nova migration. Consolidação completa e checklist de ativação comercial em [MVP13BC_ENCERRAMENTO_TECNICO.md](MVP13BC_ENCERRAMENTO_TECNICO.md).

## Atualização vigente — 28/11/2026: H5 funcional homologado

O responsável confirmou pagamento real com split e homologou H5. Evidência no Supabase Cloud DEV: pedido #94, Xeque Mate, cobrança b26eb577-6de3-4a07-881d-bcb3160dd617, pagamento Mercado Pago 192108323474, confirmado às 06:19:13 BRT; status confirmed/approved, pedido paid, split_strategy=native_split, gross_cents=399, commission_cents=20, merchant_net_cents=379 (previsto antes da tarifa), snapshot pix_default_fixed v1, dois eventos com assinatura verificada e processamento concluído. Captura do calendário Mercado Pago da conta principal enviada pelo responsável indica R$ 0,20 a receber, liberação programada sábado 12, entre 06h e 07h; não equivale a saldo liberado. CI 46128735395 SUCCESS, implementação 7a2c285. Modo DEV simplificado MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED=true foi exercitado (provider_request.splitHomologation=true); não constitui ativação comercial.

H5 encerrado como gate funcional por decisão explícita. Permanecem para H6/revisão financeira: gateway_fee_cents, settled_merchant_net_cents, settled_platform_commission_cents e settled_at nulos; reconciliation_status=pending_settlement e financial_sync_status=pending. Nenhuma operação de estorno nessa cobrança; reversão proporcional parcial/total de split ainda não comprovada. Não presumir elegibilidade universal, KYC formal ou modalidade do banco pagador. Não promover capability global/contas automaticamente; registrar evidência específica e planejar ativação definitiva antes do lançamento, com flag de homologação desligada. H6 é o próximo gate (conciliação, liquidação, Release Report, ledger, reversões); pendências H4 anteriores (#171 e proteção RPC legada) permanecem rastreadas. PR #53 continua rascunho; sem merge, migration, alteração de flags ou deploy nesta atualização documental. Trello H5: https://trello.com/c/6A8FuUJ4.

Os relatos abaixo são históricos e, em caso de conflito, esta atualização prevalece.


**Decisão do responsável — 28/11/2026: H4 homologado; H5 em andamento.** O responsável autorizou o encerramento do gate H4 funcional e a transição para H5. A evidência auditada confirma estorno total #178; não se presume estorno parcial comprovado, mantendo-o como teste complementar. Reconciliação #171, proteção da RPC legada e verificação final de CI permanecem pendências técnicas, não impedindo a preparação H5. Auditoria H5 somente leitura: conta produção Kigula authorized, live=true, provider_enabled/tenant_enabled/pix_enabled=true, split_enabled=false, require_native_split=false, allow_ledger_receivable=false, marketplace_contract_enabled=false, nativeSplit=unknown; sandbox não autorizado. O adaptador envia application_fee apenas para split nativo verificado e comissão positiva. O contrato bloqueia split sem capacidade comprovada ou aprovação comercial explícita de recebível. Próximo passo: confirmar Marketplace/KYC 6 e elegibilidade específica Pix com provedor; preparar teste controlado sem modificar flags até autorização específica. Referências oficiais: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites e https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace. Trello H5 em andamento: https://trello.com/c/6A8FuUJ4. Sem alteração financeira, migration, merge ou deploy nesta atualização.


**Consolidação em 28/11/2026 (estado vigente; relatos anteriores preservados como histórico).** H1 OAuth de produção validado. H2: pedido #171, Pix real R$ 5,00, ID 190787099919, aprovado após troca da conta recebedora; crédito, storefront e gestor confirmados pelo responsável. H3: dois webhooks assinados e processados (pending→approved) às 06:25:28 e 06:26:07 de 27/11 (BRT); recuperação do QR e replay externo ainda requerem evidência específica se não cobertos pelos testes. H4: estorno total real do pedido #178, ID 190993449987, R$ 3,00, 28/11 às 04:21 BRT; cobrança e pedido refunded, 1 operação confirmada, recibo de 300 centavos, testes aprovados segundo responsável. H4 parcial ainda pendente; #171 mantém divergência de estorno manual (sem recibo externo); proteção adicional da RPC legada e verificação da CI pendentes. Sincronização financeira #178 pending; H6 não homologado. PR #53 permanece em rascunho, correção de roteamento no commit d78fc19d.

**H5 — preparação técnica, não ativação.** Manter Payments API + OAuth vendedor e split desligado até comprovação. Verificar aplicação Marketplace, KYC 6, elegibilidade específica do Pix com application_fee e comprador de instituição externa (documentação exemplifica cartão e contém ressalva sobre saldo MP); confirmar junto ao provedor. Revisar flags, permissões, snapshot versionado, centavos, idempotência, testes mock/sandbox; R$ 0,20 fixos apenas regra de teste existente, não autorização comercial. Concluir pendências H4 antes de teste real com split. Piloto controlado somente mediante autorização específica: verificar bruto, tarifa efetiva, comissão creditada ao PedeHub, líquido vendedor e estornos proporcionais, evidência autoritativa por conta. Manter nativeSplit=unknown enquanto não comprovado; sem fallback ledger_receivable sem aprovação comercial explícita; ledger definitivo e H6 seguem separados. Referências: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace e https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites

**Backlog de UX (não implementado nesta fase).** Central de Pagamentos: unificar estorno total/parcial com Conciliação; origem, bruto, já devolvido, saldo restante, motivo, valor validado, confirmação e histórico/estado do provedor. Gestor de pedidos: modal de cancelamento com motivo estruturado, seleção de item/variação/complemento indisponível e opção explícita de desativação temporária somente na unidade, com reativação e auditoria. Opções de estorno total automático, parcial ou pendente para tratamento posterior; preservar pedido remanescente quando apenas parte for cancelada; cancelamento integral com devolução parcial requer justificativa e política aplicável. Não estornar pagamento não recebido; tratar cobrança pendente. RBAC, isolamento, idempotência, recuperação, estoque/fidelidade e comunicação ao cliente, estados operacional/financeiro separados, sem falso sucesso nem fallback manual para gateway; respeitar iFood/99Food. Cartões: https://trello.com/c/ZiMbskFB e https://trello.com/c/cQ16XN8M. H5: https://trello.com/c/6A8FuUJ4.


**Estado em 26/11/2026.** H1 OAuth real de produção homologado na Kigula Delivery (`tenantId: bcef8278-6f97-4771-9aca-eca443e956c7`, `storeId: 0fb3ab67-2203-46b8-96d6-4b066506bfcc`). O [PR #53](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/53) está em revisão técnica. H2–H6 aguardam homologação externa.
**Base de código:** `main@ff5ceba231f287d93ff0b4e368f89156cf105eda` (PR #52 integrada, CI `45871390370` SUCCESS).
**Banco de desenvolvimento:** Supabase Cloud DEV `zuysaglsyixtxszmrlex`, **48/48 migrations**; **Supabase self-hosted fora de escopo**.
**Interface:** painel de conciliação Pix habilitado somente no Vercel Production do `merchant-web`; API Dokploy publicada.
**Ambiente de homologação.** A base DEV atende às lojas de teste antes do lançamento. Os pedidos reais de marketplace da Kigula continuam no fluxo da integração. O lançamento comercial terá uma base de produção própria.

## 1. Distinção de marcos

- **Concluído e homologado (H1):** OAuth real de produção na Kigula Delivery (`auth_status=authorized`, `verified_live_mode=true`, token criptografado presente, `state` e PKCE limpos). Conta `sandbox` permanece sem homologação externa.
- Com a chave geral da API ligada, a loja pode ativar e pausar Pix no painel após conectar sua conta Mercado Pago no ambiente configurado. A oferta no checkout e as duas rotas de cobrança usam a conta verificada da unidade.
- A criação de Pix online é reservada às vendas próprias. Pedidos de marketplace têm suas cobranças tratadas pelo canal de origem.
- A cobrança em recuperação retoma a conta e o vendedor originais, e o estorno verifica a mesma identidade antes de enviar a operação. A correção PostgREST v12 em `claimLeaseWithOrNull` cobre cobrança, webhook e estorno.
- **Ainda não comprovado externamente (H2–H6):** cobrança Pix real em produção na Kigula, webhook real, estorno parcial/total real, tarifa efetiva, liquidação, Release Report e split nativo com `application_fee`.
- A preparação do DEV é anterior à liberação comercial. Split e ledger definitivo ficam desligados durante H2/H3.

## 2. Pré-requisitos — Gate H0 (somente leitura)

1. Confirmar a revisão publicada da API e do painel e o estado do Supabase Cloud DEV (48/48 migrations).
2. Revisar os contratos `packages/contracts/src/payment-provider.ts` e `pix-split.ts`; adapter `apps/api/src/modules/payments/mercado-pago.pix.provider.ts`; serviços `pix-payments.service.ts`, `pix-reconciliation.service.ts`; controllers, webhook e runner finito de recuperação.
3. Conferir a documentação oficial **atual** do Mercado Pago sobre contas de teste, Pix, OAuth, notificações, estornos, split 1:1 e relatórios. Não inferir que o sandbox suporta cada cenário: registrar limitações por produto/conta.
4. Inventariar pré-requisitos de aplicação de teste, seller/payer de teste, credenciais, URL de callback, webhook e segredo de assinatura; registrar somente presença/ausência, ambiente e escopo, **nunca valores secretos**.
5. Usar fixtures locais nas simulações. Na homologação no DEV, usar pedidos de teste do cardápio. Movimentações financeiras reais têm escopo de autorização próprio.
6. Definir observabilidade: IDs de correlação, idempotência, eventos e relatórios; logs sem token, QR Pix, dados pessoais ou segredos. Preparar procedimento de interrupção e restauração.
7. Verificar que `MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit` permanece `'unknown'` e todas as flags operacionais de Pix/split/workers continuam desativadas.

**Saída H0:** inventário de pendências e matriz de capacidade do sandbox; GO/NO-GO para **preparar** ambiente de testes, sem acionar o provedor.

## 3. Matriz de homologação

| Gate | Cenários obrigatórios | Evidência mínima | Critério de bloqueio |
| --- | --- | --- | --- |
| **H1 — OAuth e identidade** | `state` + PKCE, callback, vínculo seller/tenant/store, `live_mode`, code replay, renovação/rotação, duas sessões concorrentes e reautorização | Identidade da conta consultada independentemente, escopo, timestamps, falhas/retries e isolamento sem tokens | Conta/ambiente divergente, token incerto, replay aceito ou vazamento de escopo |
| **H2 — Cobrança Pix** | `POST /v1/payments` com `X-Idempotency-Key`, QR/expiração, retry/timeout/unknown, moeda BRL, pagamento pendente/aprovado/expirado quando suportado | IDs anonimizados, valores de teste, chave idempotente mascarada, resposta autoritativa e ausência de duplicidade | Criação duplicada, confirmação sem fonte autoritativa ou capacidade do sandbox não comprovada |
| **H3 — Webhooks e concorrência** | HMAC `x-signature`/`x-request-id`/`data.id`, assinatura inválida, replay, ordem invertida, 503/reentrega, leases/fencing, isolamento tenant/store | Logs redigidos, eventos e hashes, efeitos financeiros exatamente uma vez | ACK falso, processamento cruzado, replay com efeitos duplicados ou estado incerto tratado como sucesso |
| **H4 — Estornos** | Total e parcial, resposta pendente, timeout, recibos externos, webhook antes/depois da resposta, reembolso repetido e comissão | IDs de estorno, estados externos e locais, ledger antes/depois, reversão idempotente | Estorno duplicado, perda de correlação, regressão financeira ou compensação inventada |
| **H5 — Split Pix** | Seller/payer teste, `application_fee`, tarifa do gateway, líquido do vendedor, reembolsos e diferenças de capacidades | Evidência autoritativa do provedor por conta e cenário; confronto com `commission_snapshot` | **Manter `nativeSplit='unknown'`** se não houver prova real, inclusive se o sandbox não suportar o cenário |
| **H6 — Liquidação e relatórios** | `fee_details`, `money_release_status`, `money_release_date`, `net_received_amount`; Release Report oficial (tarefa/download CSV), linhas, `SOURCE_ID`/`EXTERNAL_REFERENCE`, deduplicação e quarentena | Amostra sanitizada do layout, IDs de tarefa, mapeamento por cobrança, valores brutos/taxas/líquidos/estornos e timestamps | Não inventar tarifa/líquido quando `NULL`; não promover CSV manual a prova autoritativa |

A sequência sugerida é H1→H6. Se o sandbox não permitir Pix liquidado ou split real, registrar a capacidade externa como pendente.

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

O lançamento comercial tem validação e autorização próprias. MVP-13D (planos e assinaturas) é uma etapa independente.

## 6. Ativação e pausa no DEV

1. Na configuração da API, habilitar `ONLINE_PIX_CHECKOUT_ENABLED=true` e definir `ONLINE_PIX_ENVIRONMENT` com o ambiente da conta Mercado Pago usada no teste. Para a conta real já conectada da Kigula, o valor é `production`. Para uma conta de teste verificada, usar `sandbox`.
2. No painel da loja, abrir **Integrações → Mercado Pago**, selecionar o ambiente, conectar a conta via OAuth e clicar em **Ativar Pix**. A mesma ação serve para todas as lojas de homologação que tenham a própria conta verificada. A modalidade Pix nas configurações de pedidos controla a oferta dessa forma de pagamento no checkout.
3. Em H2/H3, conferir `nativeSplit=unknown`, `split_enabled=false`, `allow_ledger_receivable=false` e `FINANCE_LEDGER_POSTING_ENABLED=false`. Usar pedidos de teste do cardápio. As cobranças de teste devem registrar `split_strategy = 'none'` e `commission_cents = 0`.
4. Para suspender novas cobranças em uma loja, clicar em **Pausar Pix** no mesmo painel. Para suspender na API inteira, usar `ONLINE_PIX_CHECKOUT_ENABLED=false`. As cobranças existentes continuam consultáveis.

### Validação do QR Code no cardápio

- Ao escolher **Pix online**, o checkout pede o e-mail do pagador. Ao confirmar o pedido, o checkout envia o e-mail na requisição que gera a cobrança e mostra o QR Code e o código Pix Copia e Cola devolvidos pelo Mercado Pago.
- A API reserva 35 minutos para cobranças novas no fluxo padrão. O prazo inclui margem sobre os 30 minutos mínimos do provedor. Cada tentativa mantém a chave e os dados enviados originalmente durante reenvios.
- Em falhas de conexão ou indisponibilidade, o checkout permite tentar gerar o Pix no mesmo pedido. Uma cobrança já recusada, como a do pedido de homologação #154 da Kigula, deve permanecer no histórico. Para validar a correção após a publicação, usar um novo pedido de teste do cardápio.
- O Mercado Pago pode retornar `rejected` mesmo com os dados do QR na resposta, como no pedido de teste #157 da Kigula. Nesse caso, o cardápio avisa da recusa, oculta o QR e o Pix Copia e Cola e mantém o pedido com pagamento pendente. H2 requer a confirmação de uma transferência pelo provedor.
- Para consultar o motivo depois de publicar a revisão, abra **Financeiro → Conciliação → Pagamentos Online · Mercado Pago**, selecione a cobrança e use **Consultar no Mercado Pago**. O painel mostra o código do motivo quando o provedor o fornece.

### Auditoria do pedido #157 da Kigula

- A consulta ao Mercado Pago confirmou `rejected_high_risk` no Pix de R$ 5,00. O Cloud DEV registra OAuth de produção autorizado, vínculo com o vendedor verificado, `split_strategy=none`, `commission_cents=0` e split desligado. O adaptador envia `application_fee` apenas em cobranças com split nativo verificado e comissão positiva. O código retornado identifica a avaliação de risco. O critério específico usado pelo Mercado Pago permanece desconhecido. [Status e detalhes do pagamento](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/response-handling/query-results)
- O cardápio solicita o Pix diretamente em `POST /v1/payments`. No cadastro da aplicação do PedeHub, selecione **Checkout API (Checkout Transparente) → Payments API** e, para a integração futura do split via OAuth, o modelo **Marketplace**. Checkout Pro hospeda o checkout no Mercado Pago e sua integração por preferências usa `marketplace_fee`. [Configuração da aplicação](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/application-details) · [Split 1:1 no checkout](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace)
- A revisão de auditoria do PR #53 envia identificador, nome, quantidade e preço unitário dos itens reais do pedido em `additional_info.items`. Os valores dos complementos compõem o preço do item. Cada cobrança armazena esses dados junto da chave de idempotência para manter o mesmo corpo nas reexecuções. O Mercado Pago usa o campo para avaliação de risco. [Criar pagamento](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-api-payments/create-payment/post)
- Para retomar H2 na Kigula, confirme o produto e a API cadastrados na aplicação usada para OAuth. Após publicar a revisão no DEV, faça um pedido de teste com o e-mail real de um comprador e split desligado. Registre `approved`, moeda, valor e recebedor na consulta da cobrança e confirme a transição do pedido para pago. A verificação do webhook e a homologação do split têm critérios próprios em H3 e H5.


### Device ID e recusas dos pedidos #161 e #162

A revisão `9c2793c` foi publicada na API DEV em 27/11/2026. As cobranças #161 (`190779667371`) e #162 (`190780268583`) retornaram `rejected_high_risk`, com itens persistidos e comissão zero. A assinatura de webhook foi validada e as notificações foram processadas. A resposta HTTP 400 na criação pública decorre da recusa da cobrança no Mercado Pago.

A revisão seguinte inclui o script oficial `security.js` ao abrir o checkout com Pix online disponível e encaminha `MP_DEVICE_SESSION_ID` ao backend. A criação pública e a autenticada validam o valor, persistem o Device ID na tentativa original e o adaptador o envia em `X-meli-session-id`. Reexecuções usam o valor original. Cobranças anteriores e navegadores que bloqueiam o script seguem aceitando requisições sem Device ID. Esse envio enriquece a avaliação de risco. A causa específica da recusa e a aprovação real continuam pendentes de confirmação externa. [Recomendações de aprovação da Payments API](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/how-tos/improve-payment-approval)

A publicação desta revisão requer API e storefront atualizados para a mesma revisão. Em H2/H3, validar Device ID presente na criação, assinatura do webhook, consulta autoritativa do pagamento e transição para pago. Registrar só presença do Device ID nas evidências.


### Regressão da validação do Device ID no pedido #163

O pedido #163 recebeu HTTP 400 com a mensagem de identificador inválido na revisão `a797b81`. A consulta do Cloud DEV confirmou zero tentativas de cobrança para esse pedido. O limite de 256 caracteres e a restrição a caracteres alfanuméricos, hífen e sublinhado foram introduzidos na revisão anterior.

O hotfix trata o Device ID como valor opaco. Strings utilizáveis em cabeçalho HTTP são preservadas, com limite de segurança de 8 KiB para o valor. Dados ausentes, vazios, temporários do SDK, maiores que esse limite ou que contenham caracteres de controle são omitidos. A cobrança continua usando a conta OAuth e a chave de idempotência original. A normalização atende a rota pública, a autenticada e as requisições anteriores já persistidas. O navegador encaminha apenas valores de tipo string.

O teste de regressão exige gerar QR com identificador longo e pontuação, com objeto temporário do SDK e sem identificador. Também cobre omissão de CR/LF e reenvio com o valor original. Após a publicação, o pedido #163 pode receber sua primeira tentativa pela rota pública existente. A confirmação de pagamento continua condicionada à consulta autoritativa e ao webhook.


### Auditoria da branch de comparação e dos tópicos de webhook

A API publicada foi apontada para `test/mercadopago-qr-36a2499`, enquanto o storefront permaneceu em `876a691`. O pedido #166 criou a operação `191889674848` e exibiu o QR devolvido pelo provedor. O banco guardou `last_provider_status=rejected` e status local `pending`. O webhook assinado foi processado e a consulta autoritativa registrou `status=rejected`. Essa divergência explica o QR voltar a aparecer na versão antiga. A revisão principal já trata a recusa e oculta o QR dessa cobrança.

A simulação `teste-123` usou `type=order`, `action=order.processed`, `data.type=point` e cartão Visa. A assinatura foi validada, mas o recurso ficou em quarentena por ausência de cobrança correspondente. O evento pertence à Orders API. O Pix implementado usa `POST /v1/payments` e o tópico `payment`. [Tópicos e APIs de notificações](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/additional-content/your-integrations/notifications/webhooks)

A revisão seguinte valida o tópico declarado no corpo e na query antes de consultar cobranças ou registrar um evento Pix. Notificações assinadas de Orders, Point, mp-connect ou com tópico conflitante recebem HTTP 200 com `status=ignored` e `reason=unsupported_notification_topic`. Assinaturas inválidas continuam recebendo HTTP 401. Notificações Payments sem o campo type preservam a compatibilidade pelo prefixo de ação e pelo fluxo existente.

A simulação adequada para H3 usa `payment` com um ID de pagamento existente. O retorno HTTP 200 deve ser confrontado com `processing_status`, resultado da consulta ao pagamento e estado do pedido. H2 continua pendente de uma transferência aprovada. O critério específico da recusa da #166 requer consulta ao Mercado Pago pela conta original.

### H4 — Divergência de estorno na Central de Pagamentos (27/11/2026)

- Pedido #171: pagamento real de R$ 5,00 aprovado, eventos assinados e processados; storefront e gestor confirmados pelo proprietário. H2/H3 validados no piloto. Após cancelamento e estorno na Central, pedido marcado localmente como refunded, cobrança confirmada/approved, refunded_cents=0 e nenhum recibo/operação externa. A Central chamou a rotina manual legada.
- Correção proposta: resolver cobranças por tenant, loja e pedido na API; impedir fallback manual em estado incerto; delegar Pix confirmado ao gateway somente com FINANCE_MANAGE (além de CASH_MANAGE); usar chave estável de estorno total e exigir evidência persistida antes de retornar sucesso. Não modificar o pedido #171 nem disparar devolução durante a implantação.
- Gate H4 segue bloqueado até CI, proteção transacional da RPC legada, auditoria/reconciliação do evento manual indevido e estorno total/parcial real autorizado. H5/H6 não homologados.

### H5 — preparação de uma única cobrança piloto (28/11/2026)

Xeque Mate: OAuth de produção autorizado, Pix habilitado, split desativado, nativeSplit=unknown. O responsável informou troca de aplicação principal e decidiu não repetir o pagamento sem split. O piloto experimental é explicitamente separado da capacidade verificada: variável backend opcional MERCADO_PAGO_SPLIT_PILOT_JSON com tenantId, storeId, accountId, oauthGeneration, applicationClientId, pilotId (UUID novo), payerEmailSha256 (SHA-256 do e-mail real normalizado em minúsculas e trim), expiresAt (ISO UTC até duas horas). Somente storefront de produção, R$ 5,00 e comissão de R$ 0,20, conta ativa com split normal desligado e capacidade unknown; chave reservada split-pilot:<pilotId> com unicidade existente no banco, sem fallback para outras cobranças com essa chave. E-mail é filtro de piloto, não autenticação de identidade; usar estabelecimento/horário controlados sem outros compradores. Não habilitar antes da CI e autorização operacional. Após uma tentativa, remover variável; não trocar ID para contornar recusa ou resultado desconhecido. Não marcar verified nem declarar recebimento apenas pelo envio de application_fee. Validar evidência de ambas contas, webhook, taxas e estornos. Sem migration; proteger dados e segredos. A documentação oficial restringe transferências externas no split 1:1: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace. Não ativado nem realizado pagamento nesta preparação.

### H5 — simplificação do ambiente de desenvolvimento (28/11/2026)

Por decisão do responsável, a autorização de uma única cobrança foi substituída por MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED (false por padrão). Com true no backend DEV, as lojas com Pix online ativo e OAuth autorizado podem testar split com a regra vigente, sem restrição de tenant específico, e-mail de comprador, valor, quantidade, UUID ou janela de tempo. Mantêm-se isolamento, controles por loja de Pix, exclusão de marketplace, idempotência e snapshot; capability unknown não é promovida a verified, unsupported permanece bloqueado no modo de homologação, sem fallback recebível. Auditoria anterior à alteração: zero cobranças piloto antigas e zero native_split no Cloud DEV. A flag antiga MERCADO_PAGO_SPLIT_PILOT_JSON deixa de ser usada. Não habilitar a flag de homologação no lançamento comercial. Evidências de recebimento e reversão ainda necessárias; nenhuma alteração de runtime/banco nesta revisão.
# H6 — evidência de auditoria local de 28/11/2026

- Branch sincronizada de `fd28561` para `e5843c0c`, incluindo todos os commits remotos da missão.
- DEV consultado em modo somente leitura: 48 migrations; pagamento #94 confirmado, bruto 399, comissão contratual 20, tarifa e valores liquidados NULL.
- Confirmados: consulta manual sem persistência financeira; normalização sem dados de tarifa; application_fee confundida com comissão liquidada; comparação SQL do líquido sem dedução da tarifa comprovada; ausência de orquestração completa do Release Report.
- Implementados: evidência sanitizada e persistência de tarifas/liberação na consulta manual, fila durável de relatórios, recuperação por lease/fencing, conciliação por responsável financeiro e deltas serializados na outbox canônica. Comissão da plataforma permanece desconhecida até prova independente de liberação.
- Migration #49 preparada e validada em PostgreSQL 17.11 com o schema completo, RLS, fencing, seis claims concorrentes e deltas econômicos. 481 testes offline aprovados, incluindo 359 da API. E2E integral aprovado com relatório, ledger desligado/ativado exclusivamente na fixture, replay, estornos e interface em três larguras. Publicação/CI devem ser conferidas na PR #53 e no relatório final; homologação externa H6 permanece aberta. Procedimento consolidado: [H6_CONCILIACAO_OPERACAO.md](H6_CONCILIACAO_OPERACAO.md).
- Banco DEV atualizado posteriormente sob autorização específica em 28/11/2026: somente #49 aplicada, backup restaurado e teste na cópia aprovados, gate final **49/49**, RLS/grants/RPCs e preservação financeira confirmados. [Evidências operacionais](H6_MIGRATION49_DEV_20261128.md). Essa aplicação não publica a API/painel, não ativa ledger e não encerra a homologação externa.
- Referência oficial consultada: https://www.mercadopago.com.br/developers/pt/reference/reports/overview e https://www.mercadopago.com.br/developers/pt/docs/reports/released-money/api . A API oficial usa POST `/v1/account/release_report`, GET `/task/{task-id}`, GET `/list` e GET `/{file_name}`; o estado `processed` precisa ser reconhecido. Não basta o adapter possuir os métodos.
- Nenhuma migration remota, alteração do pedido #94, pagamento, estorno ou ativação financeira foi executada.

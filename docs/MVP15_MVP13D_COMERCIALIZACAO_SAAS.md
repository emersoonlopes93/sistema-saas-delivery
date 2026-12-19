# MVP-15 + MVP-13D — Comercialização SaaS

## Base e coordenação

- Base atual `origin/main@a465728480cf013491bc9ac157ceba11a1860906`, com a PR #97 integrada. Os três patches de billing de `7c27a11` a `bf00714` foram reaplicados por rebase e conferidos com `git range-diff`. A primeira rodada de validação partiu de `3dccec1e2c1b1a8120c322e3ccb0ba8f5893bedf`.
- Worktree `C:/Projetos/Sistema-SaaS-Billing`, branch `feat/mvp15-mvp13d-commercial-billing`. O SHA da entrega é o commit que contém este relatório.
- O inventário tem 73 migrations na `main` e 75 na branch. A cadeia comum começa pelas mesmas 73 migrations na mesma ordem, com a `#73` idêntica à da `main`. O Self-Hosted DEV está em `73/73` e a logística publicada foi homologada funcionalmente, conforme informado pelo proprietário. [PR #97](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/97)
- A comparação local manteve os contratos de entregas, RBAC, guards de entitlements, aplicativo Entregador e Gestor em sua versão da `main`. Os arquivos compartilhados por ambas as frentes eram os três documentos de status, roadmap e matriz. As mudanças de billing na API, no Merchant e nos contratos de monetização foram reaplicadas integralmente.
- O inventário remoto encontrou a PR #20 do iFood e a PR #98 de encerramento documental da logística. [PR #98](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/98)
- A validação desta rodada usou apenas o stack descartável. Backup com restauração e `migration-gate --target=self-hosted-dev` pertencem ao futuro gate de aplicação das migrations de billing no DEV.
- Referências operacionais [fluxo de engenharia](CI_AND_ENGINEERING_FLOW.md), [gate de migrations](OPERATIONAL_MIGRATIONS_GATE.md) e [cartão MVP-13D](https://trello.com/c/S1S5pBDR).

## Sequência das migrations

| Ordem | Arquivo | Dependência e finalidade |
| --- | --- | --- |
| 73 | `20261218120000_mvp20b_22b_driver_management_remuneration.sql` | Logística integrada na PR #97 e aplicada no DEV conforme informado pelo proprietário. |
| 74 | `20261218203000_mvp15_mvp13d_plan_publication.sql` | Usa as tabelas de assinatura e faturamento da base e introduz publicação, mudanças agendadas e transições auditadas. |
| 75 | `20261218203100_mvp15_mvp13d_billing_reconciliation.sql` | Complementa a emissão da #74 com conciliação histórica, crédito único de estorno e alocação em fatura posterior. |

A cadeia completa foi aplicada em ordem no PostgreSQL 17.11 descartável. Os timestamps são distintos.

## Implementação local

- Editor Admin com faixas contíguas, valores em centavos derivados de BRL e vigência, recursos, limites, adicionais e regras de elegibilidade. Rascunho, agendamento e ativação ficam explícitos. A publicação concorrente usa lock por plano e mantém o vínculo dos contratos já existentes.
- O marcador `originSemantics: independent` ativa a separação de canais. Contratos sem o marcador mantêm o agrupamento histórico de marketplace. O schema identifica Cardápio, PDV, iFood e 99Food. Outros marketplaces permanecem uma categoria residual para uma fonte identificada. Fonte desconhecida vai para conciliação; não há novo conector.
- Descoberta de taxas documentada pela migration de reconciliação. `payment_processing_fee_cents` pode vir nulo e não comprova comissão de marketplace. As novas regras bloqueiam a dedução para esses canais e a apuração falha se a taxa solicitada estiver ausente. A comissão Pix segue no ledger próprio e fica fora da fatura SaaS.
- Prévia do Admin usa funções de contratos no backend, com dados sintéticos. A página do lojista mostra estimativa, versões, limites, adicionais, linhas de cálculo e histórico de faturas. Evidência de baixa e notas administrativas ficam restritas ao Control Plane.
- Planejamento de troca de versão e adicionais para a próxima competência no fuso da assinatura. A aplicação sob lock é idempotente e registra evento e auditoria. Cobertura parcial do mês, uso histórico não demonstrado e divergência de adicionais direcionam a apuração para conciliação.
- Fatura interna para competência fechada, com vencimento ajustável. O dia 5 continua como valor sugerido pelo sistema. Baixa exige comprovante ou protocolo e confirmação do valor integral em centavos. Fatura zero pode ser encerrada sem registro de pagamento bancário. Instruções são inseridas por fatura aberta por um operador com permissão, em texto aprovado para o lojista.
- Rollback de aplicação requer a versão anterior da API e dos frontends como conjunto. Manter a migration aditiva, eventos, faturas e auditoria. Como a API anterior possui outra máquina de estados, manter o faturamento administrativo fora da operação no rollback até revisão.

## Conciliação e créditos pós-fechamento

- A emissão de competência sem cobertura ou insumos históricos comprovados gera uma pendência por tenant e competência. Em Billing, operadores com permissão e MFA podem reabrir para nova apuração, atestar condições históricas verificáveis ou encerrar sem cobrança. Motivo e referência de evidência são obrigatórios. A emissão continua bloqueada se os dados necessários estiverem ausentes. O ateste exige vínculo comprovado da versão à assinatura do mesmo tenant, adicionais do período e métricas históricas aplicáveis. A emissão guarda o contexto utilizado, e a revisão reaproveita a memória original.
- O crédito de estorno parte de um evento canônico positivo registrado após o encerramento da janela de competência de uma fatura paga. A operação assistida registra o valor do impacto comercial aprovado, o motivo e a evidência. O total dos créditos da origem é limitado ao total pago. Cada evento pode gerar um único crédito, com replay idempotente e auditoria. A fatura paga de origem fica preservada.
- O crédito entra como linha separada em uma fatura posterior, a partir da competência do evento no fuso comercial. O saldo segue para a primeira fatura com valor suficiente, em ordem de disponibilidade, sem fracionamento. Revisão mantém o crédito vinculado à competência. Anulação de fatura aberta libera o crédito para reaplicação. O Merchant vê o valor da linha, e as referências internas ficam no Admin.
- Competências atravessadas por mudanças ou trial exigem evidência suficiente ou encerramento sem cobrança. As políticas comerciais de preço real, dia de cobrança, trial, carência, meios e classificação do impacto do estorno dependem de aprovação operacional. O crédito em fatura futura não movimenta saldo em provedor.

## P1 — Provedor de cobrança

- Mercado Pago. Um plano associado com valor fixo exige o valor do plano na assinatura. No plano associado de valor aberto, a documentação descreve a escolha do valor na contratação, com limitação de alteração posterior pelo vendedor. Para faturas por faixa, avaliar Checkout Pro avulso a partir do total interno, sem reproduzir a tabela de faixas no provedor. Verificação de notificações e consulta direta do pagamento são requisitos do adaptador. [Planos e assinaturas](https://www.mercadopago.com.br/developers/pt/docs/subscriptions/integration-configuration/subscription-associated-plan) · [Notificações](https://www.mercadopago.com.br/developers/pt/docs/loja-integrada/additional-content/your-integrations/notifications/webhooks)
- Asaas. Assinaturas geram cobranças periodicamente. Pix Automático tem autorização do pagador e instruções próprias, com modos manual e automático e elegibilidade verificada pelo provedor. Avaliar cobrança avulsa ou instrução manual ligada à autorização para o valor da fatura após fechamento. Validar o cabeçalho do webhook e consultar a cobrança pela API. [Assinaturas](https://docs.asaas.com/docs/assinaturas) · [Pix Automático](https://docs.asaas.com/docs/pix-automatico-implementacao) · [Webhooks](https://docs.asaas.com/docs/sobre-os-webhooks)
- Os próximos testes dependem da conta da plataforma e da confirmação de métodos, custos e regras comerciais. A referência de integração deve ser `invoice_id/revision`. O adaptador precisa confirmar status, valor, moeda e recebedor, deduplicar eventos, limitar novas tentativas e expor divergências para conciliação.
- Emissão fiscal, repasses e recorrência ficam no backlog. O próximo gate técnico exige revisão, CI e autorização de merge. Migration Self-Hosted DEV, deploy, configuração e ativação comercial seguem autorizações próprias.

## Evidências anteriores à sincronização com a PR #97

| Verificação | Resultado observado |
| --- | --- |
| Instalação com lockfile congelado | Aprovada |
| PostgreSQL 17.11 descartável | 73 migrations aplicadas. Publicação concorrente, tentativa antes da vigência, vínculo anterior preservado, agendamento de plano e adicionais, revisão pela memória, instruções de pagamento, baixa concorrente, valor divergente e ACL validados |
| Builds de contratos, API, SaaS Admin e Merchant Web | Aprovados individualmente após a recompilação dos contratos. A rodada inicial do build recursivo havia parado na tipagem do Merchant com uma versão anterior do DTO compilado |
| Regressões direcionadas de contratos e API | 37/37 aprovadas, incluindo faixas, origens legadas e independentes, apuração, baixa manual, isolamento e MFA AAL2 |
| Tipagem dos fontes Admin e Merchant | Aprovada com configuração descartável. A checagem bruta inclui erros em testes preexistentes do Merchant, como `order-kanban.test.ts` e `product-persistence.test.ts` |
| `pnpm.cmd test` | 129 testes de contratos passaram. A rodada integral foi interrompida após timeout do Print Agent e falhas reportadas nos arquivos de teste de importação XLSX 99Food e limpeza de catálogo |
| `node scripts/check-env-docs.cjs` e `git diff --check` | Aprovados |
| Playwright, cenários comerciais | Dois cenários aprovados em execuções direcionadas com API simulada. Admin testou as cinco faixas, conversão de centavos e estimativa. Merchant testou a abertura da fatura. Ambos verificaram 390 px sem rolagem horizontal |
| Playwright, suíte abrangente | A rodada inicial encontrou falha de navegação em Tenants do Admin e timeout em Suporte do Merchant |

Capturas locais com dados sintéticos

- Admin [desktop](../test-results/commercial-billing-final/mvp15-control-plane-Comerc-61af3-om-cinco-faixas-e-simulação/admin-planos-desktop.png) e [390 px](../test-results/commercial-billing-final/mvp15-control-plane-Comerc-61af3-om-cinco-faixas-e-simulação/admin-planos-390px.png).
- Merchant [desktop](../test-results/commercial-merchant/mvp15-control-plane-Comerc-6ba83-fatura-em-desktop-e-celular/merchant-assinatura-desktop.png) e [390 px](../test-results/commercial-merchant/mvp15-control-plane-Comerc-6ba83-fatura-em-desktop-e-celular/merchant-assinatura-390px.png).

## Validação do fechamento local antes da PR #97

| Verificação | Resultado observado |
| --- | --- |
| `node scripts/mvp15-mvp13d-commercial-billing-pg-test.cjs` | 74 migrations aplicadas em PostgreSQL 17.11 descartável. Publicação, vigência, vínculo, adicionais, instruções, revisão e baixa aprovadas. |
| `node --test packages/contracts/dist/monetization.test.js apps/api/dist/mvp15-control-plane.test.js` | 31 testes aprovados após as mudanças finais de apuração. |
| `node --test --test-name-pattern "P1.3" apps/print-agent/dist/agent.test.js` | Aprovado isoladamente. A fixture usa transporte HTTP simulado e espera 2,5 s por estado. A branch não modifica o Print Agent. A causa exata do timeout anterior em execução ampla permanece indeterminada. |
| Suíte de contratos | 129/129 aprovados. |
| Checks de ambiente, classificação da CI e cabeçalhos de segurança | 18/18 aprovados. |
| Build da API, SaaS Admin e Merchant Web | Aprovados. O E2E compila e inicia o Merchant em modo de produção contra a fixture descartável. |
| `node scripts/check-env-docs.cjs` e `git diff --check` | Aprovados. |

Para reproduzir a execução real, instale as dependências com o lockfile congelado e compile os pacotes compartilhados e a API. Disponibilize localmente as imagens `supabase/postgres:17.11.0.011`, `supabase/gotrue:v2.197.0` e `postgrest/postgrest:v14.18`, além do Chromium do Playwright ou Edge. Execute `node scripts/mvp15-mvp13d-commercial-billing-e2e.cjs` na raiz da worktree.

A própria execução em banco descartável cria usuários fictícios no GoTrue, realiza MFA TOTP, cria e publica o plano, contrata dois tenants pela API e ajusta as datas das fixtures para competências encerradas. Os pedidos e eventos históricos de teste são inseridos no banco descartável. Simulação, apuração, emissão, conciliação, baixa, crédito e mudanças de plano usam a API NestJS com persistência real. A fixture confirmou a mesma cobrança de R$ 160,00 na simulação e na emissão, um único registro de baixa nas tentativas concorrentes e um crédito de R$ 80,00 na competência posterior. A revisão manteve uma linha de crédito e a fatura de origem permaneceu idêntica. A tentativa de vincular o histórico de outro tenant foi rejeitada. O encerramento sem cobrança deixou a competência sem fatura. A revisão com operador e a homologação em DEV seguem pendentes.

O E2E real foi aprovado com oito etapas. As operações administrativas foram exercitadas por HTTP. O Playwright abriu o Merchant com uma sessão genuína emitida pelo GoTrue, validou a resposta de billing, a ausência de evidência interna e a exibição do crédito. A página de 390 px passou na verificação de largura. O resultado e as capturas anteriores foram preservados no diretório local `commercial-billing-real-bf00714`. [Resultado JSON anterior](../test-results/commercial-billing-real-bf00714/resultado.json) · [Merchant 390 px anterior](../test-results/commercial-billing-real-bf00714/merchant-390px.png) · [Merchant desktop anterior](../test-results/commercial-billing-real-bf00714/merchant-desktop.png)

## Revalidação sobre a main após a PR #97

| Verificação | Resultado observado |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` com filtros de billing | Aprovado para API, SaaS Admin, Merchant e suas dependências. |
| Contratos e permissões | 129/129 e 14/14 aprovados, respectivamente. |
| API, RBAC, entitlements e diagnóstico de regressões | 27/27 aprovados. Os seis casos dos arquivos de importação XLSX 99Food e limpeza de catálogo passaram isolados na execução direcionada. As falhas anteriores da suíte ampla não foram reproduzidas. |
| PostgreSQL 17.11 descartável | 75/75 migrations. Foram criadas assinaturas de teste na base #73 antes de aplicar #74 e #75. O upgrade preservou a versão contratada e o entitlement `delivery_fleet` do Pro. O adicional conservou preço e módulo após a vigência, e foi recusada a troca para um plano incompatível com o adicional ativo. |
| Checks de ambiente, CI e cabeçalhos de segurança | 18/18 aprovados. |
| Builds de contratos, permissões, API, SaaS Admin e Merchant Web | Aprovados. |
| E2E real reexecutado em 18/12/2026 | 8/8 etapas aprovadas com NestJS, GoTrue, PostgREST, PostgreSQL 17.11 e Playwright. |

A nova rodada confirmou MFA AAL2, simulação em cinco faixas, contratação, publicação e mudança agendada de versão, emissão concorrente, revisão e baixa auditada. Também confirmou o crédito único de estorno, a conciliação com ateste e o isolamento entre tenants. O Merchant consultou a API real e exibiu o crédito em 390 px e desktop. A evidência anterior continua preservada. [Resultado JSON](../test-results/commercial-billing-real/resultado.json) · [Merchant 390 px](../test-results/commercial-billing-real/merchant-390px.png) · [Merchant desktop](../test-results/commercial-billing-real/merchant-desktop.png)

O P0 assistido concentra a próxima revisão. A sequência de preparação e piloto está registrada no [roadmap](ROADMAP.md). A CI da `main` que contém a logística foi concluída com sucesso. A CI da branch de billing depende da publicação para revisão. [CI da main](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/50397383944)

### Publicação para revisão

A branch local reaplica sobre a `main` atual os três patches iniciados em `7c27a11ee78b3d7ac6123642df6902e5a5988867`. O proprietário autorizou a publicação e os Previews automáticos. A PR #99 reúne a revisão independente e a CI. O status dos checks e os links de Preview são vinculados ao SHA da branch no GitHub. [PR #99](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/99) [Configuração de projetos Vercel](https://vercel.com/docs/project-configuration/project-settings)

## Correções da revisão independente da PR #99

- A faturabilidade da competência é reconstruída por intervalos a partir da trilha de ciclo de vida. Cancelamento integral e cobertura parcial ficam bloqueados e exigem decisão registrada. A alteração de estado, o evento e a auditoria usam a mesma transação, com serialização por assinatura.
- O demonstrativo guarda a contribuição por pedido, os estornos considerados e a qualidade dessa evidência. A aprovação confere o pedido e o evento contra a memória da fatura paga e limita o crédito à diferença de faixa comprovável. Uma devolução de R$ 0,01 ainda pode reduzir a mensalidade em R$ 80,00 se cruzar a faixa da fixture. Evidência ausente ou ambígua gera referência de conciliação no log de auditoria.
- A substituição de fatura anulada exige identificar a revisão corrente anulada e registrar um motivo. Uma nova revisão preserva a anterior e usa seu demonstrativo. O crédito já realocado em outra competência permanece naquela competência.
- A disponibilidade comercial exige versão mensal publicada e vigente. Publicar sincroniza o preço de referência para consumidores legados. Aposentar a última versão fecha a oferta e mantém os vínculos e entitlements das assinaturas existentes.
- As migrations #74 e #75 continuam candidatas na PR. A `main@0b1612bde8c40ef66144b47cf18eec85501e7246` contém até a #73, também a última migration do Self-Hosted DEV informada pelo proprietário. As alterações ficaram nos dois arquivos candidatos e foram avaliadas somente em banco descartável. O pré-check remoto de leitura parou antes da conexão por falta dos arquivos SSH locais.

A revisão passou na cadeia de 75 migrations em PostgreSQL 17.11 descartável. O teste SQL confirma que um erro de auditoria reverte a transição de assinatura, que uma versão expirada não pode ser publicada e que a aposentadoria não altera os vínculos históricos. Passaram 129 testes de contratos e 21 testes direcionados do Control Plane. O E2E da revisão passou em dez etapas, incluindo realocação antes da substituição da fatura anulada, estorno legado já registrado, cancelamento seguido de reativação e consulta no Merchant em 390 px e desktop. O ambiente e as faturas são sintéticos. [Resultado da revisão](../test-results/commercial-billing-real/resultado.json) · [Merchant 390 px](../test-results/commercial-billing-real/merchant-390px.png) · [Merchant desktop](../test-results/commercial-billing-real/merchant-desktop.png)

## Estornos acumulados

A apuração dos eventos de estorno é registrada separadamente dos créditos. Um evento que reduz a base elegível sem mudar a faixa permanece auditado para compor a apuração posterior, sem gerar crédito financeiro. A operação é serializada por tenant e o evento é único. Quando há impacto comercial, a aprovação exige o valor integral da diferença de faixa, limitado ao total pago, evitando perda de saldo por aprovação parcial. A memória original, a política de estornos e a fatura paga permanecem preservadas.

A reprodução anterior à correção retornou 409 para um primeiro estorno de R$ 0,60 sem alteração imediata de faixa. A prova integrada cobre duas reduções de R$ 0,30 no mesmo pedido e R$ 0,60 em outro pedido da mesma fatura. A apuração concorrente de um evento sem crédito é idempotente. O crédito de R$ 80,00 é aplicado em competência posterior e a fatura paga original permanece intacta. Valores parciais são recusados para preservar a diferença comercial integral.

## Publicação DEV e fechamento operacional — 19/12/2026

### Main, migrations e backup

- PR #99 integrada; CI pós-merge aprovada. Durante esta execução, a main avançou por integração independente da PR #100 (logística), para `d29c01d981b5d46edac34d2fbd4095504e5e2bd4`, ancestral de `1d348876d5638ad55bb9eab436c4fe1306965705`. O workspace paralelo não foi alterado.
- O migration-gate oficial, por SSH com strict host key checking, confirmou Self-Hosted DEV `75/75` antes e depois. #74 `20261218203000_mvp15_mvp13d_plan_publication.sql` e #75 `20261218203100_mvp15_mvp13d_billing_reconciliation.sql` já estavam aplicadas. Backup lógico criptografado verificado antes da aplicação: `pedehub-self-hosted-dev-pre-migration-74-75.dump.gpg`, 5.635.110 bytes, SHA-256 `40352ca43e2130bee34e99cc1273bf8823c8e90188e852bf24be983b8980ee4e`; não foi feito ensaio de restauração completa, dispensado pelo escopo autorizado.
- Auditoria anterior permanece aplicável: tabelas novas com RLS; `service_role` com leitura necessária, sem leitura direta para `anon`/`authenticated`; RPCs novos restritos ao serviço. Função trigger de #39 conserva ACL EXECUTE herdada, sem possibilidade de chamada direta como função; fica como hardening futuro, sem evidência de exposição de dados. Nenhuma migration foi editada ou reaplicada.

### API Dokploy

- Aplicação Dokploy `backend API` verificada com repositório `emersoonlopes93/sistema-saas-delivery`, branch `main`, Dockerfile `apps/api/Dockerfile`, context `/`. Deployment `qsAL_MGdKBXjUPXVIZ4yo` finalizou `done` em 19/12/2026 08:23:49 UTC; `autoDeploy` retornou a `false` após o disparo manual.
- A imagem executada tem ID `sha256:804ec4030b8d6befe39cde9e5d9e53a3ac72f9edd27c7a6508b12834d2f66837`, criada 08:23:37 UTC. O trigger foi iniciado após o merge da PR #100; a fonte configurada permaneceu `main`. Container Swarm `running`, health `healthy`; endpoint `/api/health` HTTP 200; rota protegida `/api/platform/billing/reconciliation` respondeu 401 sem credenciais, confirmando rota e guard; strings de reconciliação e crédito presentes no bundle; nenhum marcador de erro/exception/fatal nos logs recentes. Imagem não tem label OCI de revision, portanto SHA não foi embutido no artefato; o commit de origem confirmado para a janela de build é `main@d29c01d981b5d46edac34d2fbd4095504e5e2bd4`.

### Flags e risco de processamento automático

Nenhuma variável ou credencial foi alterada; configuração e flags foram preservadas. Inspeção só de nomes/booleanos, sem revelar segredos:

- `ONLINE_PIX_CHECKOUT_ENABLED=true` habilita rotas de checkout, não inicia tarefa no boot; `ONLINE_PIX_ENVIRONMENT=sandbox`. Não houve cobrança.
- `INTEGRATIONS_WORKER_ENABLED=true` inicia ciclos periódicos de integração; `NINE9FOOD_POLLING_ENABLED=true` habilita polling dentro desses ciclos. A fila `integration_sync_jobs` tinha 24 completadas e 1 dead letter, sem pendentes. O restart retoma polls externos já existentes, mas não havia job ativo a drenar.
- `NINE9FOOD_FINANCIAL_API_ENABLED=true` disponibiliza a API; `NINE9FOOD_FINANCIAL_WORKER_ENABLED=true` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=true` iniciam worker e agendamento de consultas de dados financeiros da 99Food. As 12.182 execuções observadas estavam concluídas ou dead letter (12.176 concluídas, 6 dead letter); não havia execução pendente. São leituras/sincronização de dados, sem movimento de fundos.
- `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=true` permite recuperar tarefas de relatório e pode fazer chamadas ao provedor. Havia um relatório concluído e um `unknown`, este com 12/12 tentativas e inelegível para novo retry; logo, o restart não inicia a recuperação desse job.
- `FINANCE_LEDGER_POSTING_ENABLED=true` habilita postagem global, mas não havia política de rollout habilitada por loja. Existia uma tarefa de evento `released` pendente e cinco em `skipped_shadow`, todas sem política; o fail-closed da aplicação impede postagem. `finance_ledger_outbox` estava vazio. Portanto nenhuma postagem contábil é iniciada automaticamente.
- `MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED=true` habilita disponibilidade de capabilities de homologação, sem timer ou worker de split. `OPERATIONAL_ALERTS_WORKER_ENABLED=true` executa avaliação periódica via RPC no próprio banco; não contata provedor financeiro.

Esses dados não indicaram risco concreto de cobrança, transferência, postagem elegível ou repetição de job de relatório; as flags foram mantidas inalteradas. A sincronização 99Food e o polling de integrações podem continuar fazendo leituras externas rotineiras, já previstas pela configuração corrente.

### Vercel e smoke funcional

- GitHub reportou Platform Admin `success` para o SHA de billing `1d348876d5638ad55bb9eab436c4fe1306965705` (deployment Vercel `BgKy67rtsVicBA6rtqdx19oTCjkx`). No novo SHA `d29c01d` os projetos Admin, Storefront e Entregador reportaram `Skipped - Not affected`, coerente com a PR #100 não tocar nesses frontends.
- Não apareceu status de deployment Merchant no SHA de billing. O Preview da PR #99 havia sido `Ready`, mas isso não prova associação ao alias DEV. Não há CLI/token/sessão Vercel disponível nesta execução para verificar o deployment/alias do Merchant ou republicá-lo. URLs consultadas: Admin `https://pedehub-admin.vercel.app/` redireciona para proteção SSO; Merchant `https://pedehub.vercel.app/settings/billing` redireciona para login. Os domínios respondem, mas commits/aliases exatos não foram confirmados pelo dashboard.
- Smoke remoto objetivo: API health 200; rota admin billing protegida respondeu 401 sem sessão; Admin e Merchant encaminham para autenticação. Não houve teste visual/autenticado nem alterações de plano/assinatura/fatura em tenant DEV. O E2E real e SQL PostgreSQL 17.11 já aprovados para a PR #99 não foram repetidos. Nenhum APK, Storefront ou Entregador foi republicado.
- Homologação humana sugerida após login: Admin `https://pedehub-admin.vercel.app/plans` (criar/editar plano de teste com cinco faixas, canais, simular e publicar) e rota `/tenants/<tenantId-de-teste>` (contratar/alterar usando tenant de teste autorizado); Merchant `https://pedehub.vercel.app/settings/billing` (conferir previsão, emitir/consultar fatura e baixa manual auditada via Admin/Billing). Não utilizar tenant de cliente nem efetuar pagamento externo.

### Pendências e próxima etapa

- Confirmar no Vercel dashboard se `pedehub.vercel.app` aponta para deployment Merchant contendo a PR #99; se estiver desatualizado, publicar apenas Merchant por workflow Vercel autorizado. Após acesso autenticado/MFA, executar o fluxo com tenant de teste e registrar evidências visuais. Trello não tinha integração/sessão disponível; resumo para atualização: PR #99 integrada; DEV 75/75; API healthy na main d29; Admin Vercel success no SHA billing; Merchant alias e smoke autenticado pendentes; sem cobrança real.
- A ACL herdada de #39 fica como hardening futuro por não apresentar execução direta nem exposição efetiva. A cobrança externa automática/fiscal permanece fora do MVP assistido.
- Próxima etapa estratégica preservada: **MVP-24A — Notificações transacionais ao consumidor via WhatsApp**.

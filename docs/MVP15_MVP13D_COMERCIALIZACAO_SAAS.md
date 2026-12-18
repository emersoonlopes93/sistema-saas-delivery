# MVP-15 + MVP-13D — Comercialização SaaS

## Base e coordenação

- Base sincronizada `origin/main@3dccec1e2c1b1a8120c322e3ccb0ba8f5893bedf`, PR #96 integrada.
- Worktree `C:/Projetos/Sistema-SaaS-Billing`, branch `feat/mvp15-mvp13d-commercial-billing`. O SHA da entrega é o commit que contém este relatório.
- A base tem 72 migrations SQL na raiz. A [PR #97 de logística](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/97), em `8c533f73223d6f6dba0d7a0c24b3b5d8ea96e3af`, contém `20261218120000_mvp20b_22b_driver_management_remuneration.sql`. Esta entrega adiciona `20261218203000_mvp15_mvp13d_plan_publication.sql` e `20261218203100_mvp15_mvp13d_billing_reconciliation.sql`. A comparação com `git merge-tree` encontrou timestamps distintos e mesclou automaticamente os três documentos compartilhados. As duas frentes devem entrar sequencialmente com nova verificação de diffs e CI.
- PR #20 de iFood era o único aberto na consulta inicial. Os arquivos de trabalho das outras worktrees foram preservados.
- O gate `--target=self-hosted-dev --json` parou antes de acessar o remoto. A execução requer identidade SSH e arquivo de hosts conhecidos. A presença da migration de logística na árvore Git comprova apenas o inventário do repositório.
- Referências operacionais [fluxo de engenharia](CI_AND_ENGINEERING_FLOW.md), [gate de migrations](OPERATIONAL_MIGRATIONS_GATE.md) e [cartão MVP-13D](https://trello.com/c/S1S5pBDR).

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

## Evidências de validação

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

## Validação do fechamento local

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

O E2E real foi aprovado com oito etapas. As operações administrativas foram exercitadas por HTTP. O Playwright abriu o Merchant com uma sessão genuína emitida pelo GoTrue, validou a resposta de billing, a ausência de evidência interna e a exibição do crédito. A página de 390 px passou na verificação de largura. O resultado e as capturas são artefatos locais gerados pelo script. [Resultado JSON](../test-results/commercial-billing-real/resultado.json) · [Merchant 390 px](../test-results/commercial-billing-real/merchant-390px.png) · [Merchant desktop](../test-results/commercial-billing-real/merchant-desktop.png)

### Publicação para revisão

A branch local parte de `7c27a11ee78b3d7ac6123642df6902e5a5988867`. O GitHub ainda não recebeu o incremento. Na integração Git consultada, o mesmo commit da PR #97 teve Previews automáticos no Merchant, Storefront e Entregador. A publicação pode consumir cota de build e gerar URLs de Preview. A configuração do SaaS Admin para esta branch não foi confirmada. A abertura de PR e a execução da CI ficam para a publicação. [Configuração de projetos Vercel](https://vercel.com/docs/project-configuration/project-settings)

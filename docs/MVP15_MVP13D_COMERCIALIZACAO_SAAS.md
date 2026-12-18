# MVP-15 + MVP-13D — Comercialização SaaS

## Base e coordenação

- Base sincronizada `origin/main@3dccec1e2c1b1a8120c322e3ccb0ba8f5893bedf`, PR #96 integrada.
- Worktree `C:/Projetos/Sistema-SaaS-Billing`, branch `feat/mvp15-mvp13d-commercial-billing`. O SHA da entrega é o commit que contém este relatório.
- A base tem 72 migrations SQL na raiz. A frente de logística tem a migration local `20261218120000_mvp20b_22b_driver_management_remuneration.sql`. Esta entrega usa `20261218203000_mvp15_mvp13d_plan_publication.sql` e deve ser reintegrada sequencialmente com a logística.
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

## Pendências do P0 e validação operacional

- Fechar regras e fixtures de competência atravessada por mudanças contratuais, reativação ou trial. A emissão comercial desta versão pode exigir conciliação quando o histórico atravessa o corte.
- Completar a compensação financeira única de estornos após fechamento. O recálculo de fatura aberta preserva a memória e as linhas originais e admite ajuste ou desconto auditado. A emissão inicial depende dos registros operacionais e exige conciliação quando faltam evidências.
- Concluir teste integrado de navegador com API e persistência reais, incluindo autorização AAL2, isolamento entre tenants, emissão, consulta e baixa. Os testes de navegador com dados interceptados verificam interface e payloads.
- Consolidar com o proprietário tarifas reais, dia de cobrança, condições de teste e carência e meios aprovados antes de habilitar operação comercial.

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

A abertura de PR e a CI permanecem pendentes. A publicação da branch pode iniciar Preview no Vercel, conforme a configuração Git dos projetos. [Documentação de Preview](https://vercel.com/docs/deployments/environments)

# MVP-17.2 — Publicação oficial no DEV (07/12/2026)

**Implementado, revisado, integrado e publicado no DEV — aguardando homologação humana.**

## Código e integração

- [PR #66](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/66), retirada de Draft e integrada por squash, sem forçar verificações.
- Main anterior: `6c0bb580eb2facbf2a284623a107d373320d75d7`.
- HEAD aprovado: `885b7f9de4df5f76e15a6e270a935a247137e331`; [CI pré-merge aprovada](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47742354737).
- Main publicada: `1ed0e1396e35b705262ab7237a2b6e7a92a65b85`.
- Árvore aprovada e integrada, idênticas: `648624196eff7e2e7b906a2f67583d794caf7243`.
- [CI pós-merge](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47749339282): primeira tentativa falhou no E2E de revisão após HTTP 429 em onboarding/user-tenants, seguido de timeout ao abrir a segunda configuração de loja. Build, testes offline, SQL anteriores e demais E2Es até esse ponto passaram. Segunda tentativa **aprovada**, job `146408245216`, incluindo E2E completo, SQL de pizzas e regressão de permissões/isolamento 99Food. Uma única repetição, sem alterar código, timeout ou asserções. [Registro da CI](evidence/mvp17.2/published-ci.json).

## Banco autorizado

Somente o Self-Hosted oficial `https://supabase-dev.kigula.dpdns.org` foi utilizado. PostgreSQL remoto 17.6 aarch64 preservado; validações descartáveis prévias executadas em 17.11. Não houve upgrade de infraestrutura, reset, limpeza, alteração de segredos ou uso operacional do Cloud.

Aplicada exclusivamente `20261206215855_mvp17_2_fractional_pizzas.sql`, 54.657 bytes LF, SHA-256 **b69c2517121e048a03fb1ab630b0fa00f69078e033c45cbb0e2cf9a199a855a0**. Conteúdo e identificador aprovados preservados. Histórico passou de 57 para 58 versões, com texto integral aprovado registrado e hash conferido no banco. DDL e histórico foram gravados atomicamente, com validação da baseline dentro da transação e reload do schema PostgREST.

A chave temporária SSH havia expirado; o CLI `migration-gate.cjs --target=self-hosted-dev` não passou por falta de autenticação SSH. O pré-check autorizado foi feito pela interface administrativa pg-meta existente, autenticada com Basic e chave de API, alvo Self-Hosted fixado e credenciais carregadas somente em memória. Não se declara execução bem-sucedida do gate SSH. Conferidos identidade do banco, 57 versões exatas da baseline, ausência das tabelas de pizzas, conta existente e integridade do arquivo aprovado antes da transação.

Backup existente verificado, sem novo checkpoint ou repetição de restauração: objeto R2 `pedehub/supabase-dev/infra-dev01_20261206T072412Z.tar.gz.gpg`, 4.600.899 bytes, SHA-256 `0a686155cb3d197145492eaea06c081467afacb80d12b882ba7bda0c0d811b27`. Download conferido, descriptografia GPG e os 13 membros do manifesto SHA256SUMS íntegros. A restauração testada de INFRA-DEV-01 permanece a referência; não foi reexecutada nesta publicação. Agendamento diário, criptografia e destino R2 não foram alterados.

Pós-check: oito tabelas com RLS; SELECT anon e escrita direta authenticated/service negados; 11 funções de pizzas sem EXECUTE anon e search_path vazio; seis triggers, 44 constraints e revisão integer por unidade conferidos. Resolvedor autoritativo exercitado pelas cotações e pedidos reais. Usuários: 318 antes/depois. Pedidos: 995 antes/depois da migration, 997 após dois pedidos identificados de smoke. Conta do proprietário preservada, sem criação de memberships, troca de senha ou exclusão de dados existentes.

A migration paralela `20261206180000_mvp14_print_agent_api_base_url.sql` continua **não aplicada**, com timestamp anterior à de pizzas. Não foi incorporada à PR #66. Procedimento futuro está no [gate operacional](OPERATIONAL_MIGRATIONS_GATE.md); não renumerar nem inventar histórico.

## Serviços publicados

| Serviço | URL oficial DEV | Deployment | Estado / commit |
| --- | --- | --- | --- |
| API Dokploy | https://api2.kigula.dpdns.org | `lVkKKzkAWwJaOaMFFIzpl` | done / `1ed0e139` |
| Merchant | https://pedehub.vercel.app | `dpl_HB9eZPV19oRiPytR7F1ygnrUVDCh` | READY / `1ed0e139` |
| Storefront | https://cardapio-pedehub.vercel.app | `dpl_Axc5sbniAKYz8KkaehCCagYShbnw` | READY / `1ed0e139` |
| Platform Admin | https://pedehub-admin.vercel.app | `dpl_5EhgE2RBBx3yFiwJNezdJ843VeuL` | READY / `1ed0e139` |

Dokploy autoDeploy estava desligado. Uma única solicitação foi feita: o conector devolveu INVALID_ARGUMENT, mas enfileirou e concluiu o deployment; não foi repetida. Registro do deployment identifica o commit integrado. Início 04:27:17Z; término 04:32:46Z. API /api/health/ready responde 200, config/database ok; endpoints de pizzas disponíveis.

Vercel tinha publicação automática em main. Foram canceladas somente as filas iniciais do Merchant e Storefront para aguardar a API; depois, redeploys de produção foram criados a partir dessas mesmas versões do commit integrado. Platform Admin foi publicado pelo pipeline já existente. Os três domínios oficiais estão atribuídos aos deployments READY acima. [Recibo dos frontends](evidence/mvp17.2/published-deployments.json) e [recibo da API](evidence/mvp17.2/published-api-deployment.json). O slot Vercel production hospeda o ambiente lógico DEV; APP_ENV não foi promovido para prod.

## Smoke real publicado

Fixture preservada para homologação: **MVP17.2 SMOKE 20261207**, produto `e14fed44-e4e6-469e-9382-b46af7a239ca`, em https://cardapio-pedehub.vercel.app/menu/xeque-mate/xeque-mate . Nenhum dado preexistente foi excluído.

- Sessão autenticada da conta existente, listagem, cadastro/publicação de fixture e disponibilidade/preço por unidade pela API real.
- Inteira R$ 50,00; maior preço meia a meia R$ 60,00; proporcional meia a meia R$ 55,00; 3/4 + 1/4 R$ 52,50.
- Checkout em retirada/cartão já habilitados: pedido `c1f901e5-3a47-4721-b74c-540fe89db93c`. Pagamento offline pendente, sem captura ou ativação financeira.
- PDV sem confirmação de pagamento: pedido `95ea7df0-a63a-4a08-95d2-0f344e699e38`, R$ 52,50; composição presente no detalhe e KDS.
- Navegador nos domínios oficiais: editor autenticado, cotação PDV de quartos, cardápio móvel 390 px, meia a meia, sacola com composição, fixture em pedidos e KDS. Sem pageerror ou chamadas a supabase.co. As capturas são evidência técnica; avaliação visual final cabe ao proprietário.
- Produtos simples e combos: menu e detalhes existentes respondem 200, com preços iniciais R$ 15,00 / R$ 29,40 preservados. Não é repetição integral de todos os fluxos legados nem homologação comercial.
- Platform Admin disponível por HTTP 200; autenticação/MFA administrativa completa não foi repetida nesta rodada.
- Payload somente leitura do pedido publicado renderizado pelo código aprovado em ESC/POS 58/80 mm: composição 3/4 + 1/4 presente, 790/832 bytes. **Nenhuma fila física ou impressora foi acionada**; não é comprovação de impressão física.

Evidências sanitizadas: [API](evidence/mvp17.2/published-api-smoke.json), [navegador](evidence/mvp17.2/published-browser-smoke.json), [regressão objetiva](evidence/mvp17.2/published-regression-smoke.json), [migration](evidence/mvp17.2/published-migration-applied.json), [schema/permissões](evidence/mvp17.2/published-database-after.json), [contagens finais](evidence/mvp17.2/published-database-final.json), [preservação Print](evidence/mvp17.2/published-print-preservation-final.json).

## Preservação e limites

31 arquivos do trabalho paralelo foram conferidos por hash e HEAD e permanecem intactos. Não foi publicado instalador Windows nem iniciada outra etapa de produto. PROD futuro será independente e inicialmente limpo, sem migração de dados comerciais DEV.

Não foram alteradas variáveis, credenciais, permissões ou flags. Snapshot protegido anterior à publicação registra NODE_ENV=production, APP_ENV=dev, ENV_GUARD_STRICT=true, URL/pin Self-Hosted, Pix sandbox, ONLINE_PIX_CHECKOUT_ENABLED=false, INTEGRATIONS_WORKER_ENABLED=false, NINE9FOOD_FINANCIAL_API_ENABLED=false, NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false, NINE9FOOD_FINANCIAL_WORKER_ENABLED=false e FINANCE_LEDGER_POSTING_ENABLED=false. A API iniciou e ficou pronta; smokes confirmam onlinePixEnabled=false e os três flags efetivos de 99Food false. **Inspeção direta das variáveis e logs do container permanece limitada pela chave SSH expirada e pelo conector sem logs implementados.** Não se certifica ausência global de erros nos logs nem se altera acesso/infraestrutura para contornar essa limitação.

Incidente de inspeção: uma credencial legada do Cloud presente em um script privado apareceu na saída da ferramenta. O proprietário foi informado; o valor não é reproduzido nesta documentação, não foi utilizado nem incluído no repositório. Não houve rotação sem autorização. Leituras privadas seguintes foram filtradas. Preservação das credenciais não equivale a afirmar que não houve exposição nessa saída.

## Homologação humana pendente

Conferir cadastro e publicação real de tamanhos/sabores/grupos; disponibilidade/preço por unidade e conflitos de edição; compra inteira, meia a meia e quartos; pedidos mistos, atualização de preço e indisponibilidade; gestor/KDS/histórico/recompra; baixa e reversão; impressão física 58/80 mm com o Print Agent; temas e larguras de celular/tablet/desktop. Homologação visual, comercial e física permanece do proprietário. Nenhuma operação financeira real foi ativada.

Documentação final registrada na branch de entrega e PR #66, seguindo o precedente do incremento anterior. Main e serviços permanecem no commit aprovado integrado, sem nova publicação motivada apenas pelo relatório. Trello complementar deve registrar o estado publicado aguardando homologação, mantendo o plano futuro de CRM/automações.

# H6 — atualização silenciosa da conciliação (29/11/2026)

A recarga automática do painel limpava o overview e ativava o carregamento inicial a cada dez segundos. Isso retirava os indicadores e as linhas da tela até a resposta chegar. A correção fica exclusivamente no frontend, preservando os cálculos financeiros homologados.

O recurso de consulta mantém o último resultado válido da mesma chave durante a revalidação. Dados iguais preservam a referência do estado; falhas de atualização mantêm o conteúdo e exibem aviso discreto com opção de tentar novamente. Carregamento inicial e resposta de outra consulta permanecem separados. Cada recurso aceita uma requisição em voo e, após uma ação do usuário, no máximo uma recarga adicional pendente.

Demonstrativos e Histórico consultam os jobs ao abrir. Enquanto houver tarefa ativa com tentativas disponíveis, overview e jobs são revalidados a cada dez segundos após a conclusão do ciclo anterior. Sem tarefa ativa, o intervalo é suspenso. Ações do usuário, retorno ao foco, visibilidade e reconexão provocam nova consulta. A página oculta suspende o polling. Timers e listeners são liberados ao sair.

Troca de tenant/loja desmonta o escopo anterior no mesmo render, limpando dados, formulários e diálogos. Respostas de consultas anteriores são abortadas/ignoradas; respostas antigas dos detalhes também são ignoradas. Dentro do mesmo escopo, polling não altera aba, filtros, paginação, formulários, modais ou rolagem.

O campo `totalEstimatedNetCents` agrega `merchant_net_cents`, calculado a partir do snapshot contratual antes das tarifas do gateway. O rótulo passa a **Recebível antes das tarifas** nos indicadores, tabela e detalhe. Comissão contratual, tarifa efetiva e líquido liberado mantêm campos e cálculos existentes.

## Validação e limites

`node scripts/h6-ui-test.cjs` compila o Merchant Web com URLs exclusivamente loopback e executa Playwright contra a aplicação real com Auth/API simuladas, sem conexão com o banco remoto. A suíte cobre carregamento inicial, respostas atrasadas, identidade/permanência dos nós dos indicadores, dados alterados/inalterados, concorrência, fim do processamento, falha transitória, recuperação, foco/visibilidade, solicitação após ociosidade, filtros, formulários, troca de tenant/loja e responsividade. Essa regressão também integra a CI.

Validação local desta revisão: instalação frozen, build completo do monorepo, 481 testes offline (359 API), oito cenários Playwright, checagem de variáveis e `git diff --check` aprovados. O roteiro existente `scripts/mvp13bc-real-api-e2e.cjs` também passou com PostgreSQL 17.11, PostgREST, API e provedor simulado, incluindo relatório durável, ledger sombra/ativado na fixture, estornos parcial/integral, replay e interface em três larguras (`H6_REAL_LEDGER_RUNTIME_PASS`, `MVP13BC_FULLSTACK_E2E_PASS`). Sua primeira tentativa foi interrompida por ECONNRESET local; a repetição integral passou em fixture nova, sem alterar backend ou acrescentar retries financeiros. A CI da revisão é acompanhada na PR #53.

A documentação da aplicação autorizada da migration #49 foi preservada e incluída nesta entrega: [registro operacional](H6_MIGRATION49_DEV_20261128.md). O proprietário informou que a API e o Merchant Web dessa base já foram publicados e testados. Esta correção visual requer publicação posterior sob gate próprio; nesta execução não se altera banco, migration, backend, variáveis remotas ou deploy. Backups, inventários privados e credenciais permanecem fora do repositório.

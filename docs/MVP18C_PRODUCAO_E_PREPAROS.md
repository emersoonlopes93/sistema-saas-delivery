# MVP-18C — Produção e estoque de preparos

> **13/12/2026 — publicado no Self-Hosted DEV; homologação humana autenticada pendente.** PR #83 integrada por squash em `e20a76791642441a15f2c9040d98e1485309ac57`, árvore `ef095780131b91c4d270a2b8dbd2334b6273cbe5` igual à revisada; CI pós-merge `49143059771` SUCCESS. Esta atualização prevalece sobre estados anteriores abaixo.

Checkpoint final `infra-dev01_20261213T191931Z.tar.gz.gpg`, 4.904.730 bytes, SHA-256 `ece1bdd985577c375e4838abfcc9da66cce1acce0345762234a9cf16c7f436a7`, verificado externamente sob contenção. Restauração fiel e ensaio prévios usaram a mesma imagem DEV `supabase/postgres:17.6.1.136`, preservando ownership, ACLs e memberships. Migration `20261213055928` (SHA-256 canônico `ede3eff8642264d994e773e57181403eae5a2606fe81d9876b5237b62dc470ab`) aplicada como `supabase_admin` atomicamente com o histórico; gate 66/66, zero pendentes ou não rastreadas. RLS, ACLs, triggers, constraints, ownership e reload do PostgREST conferidos; fingerprints de pedidos, saldos, movimentos, receitas e snapshots existentes permaneceram iguais durante a aplicação.

API Dokploy deployment `XBT-ibTTBn5bZL3Leeb7p`, imagem `sha256:f13d4b5d8e26d0adb7ec166776e80f52c3053471ce520974b9ca49808879c8a9`, construída do commit funcional e pronta; Merchant Web `dpl_6wWBhG5wCHRLyiiCH7UkKQc1Mmec` associado a `pedehub.vercel.app`. Smoke sintético com rollback no banco oficial: configuração física/virtual por loja, produção e custo, rendimento real, correção, consumo sem dupla baixa e reversão idempotente por snapshot. HTTP público e rota de produção protegida conferidos; telas autenticadas e indicadores dependem de homologação humana.

Na janela, webhooks 99Food e Mercado Pago passaram temporariamente por inbox cifrado validado; as rotas voltaram à API compatível e o inbox terminou vazio, sem replay real necessário. API, PostgREST e Storage voltaram à operação; ambiente, mounts e política de atualização do serviço coincidem com os originais. Arquivos privados e escrow do inbox permanecem protegidos para recuperação do checkpoint. A especificação detalhada de callback e reentrega da 99Food não foi comprovada. Cloud de recuperação, flags financeiras e outras aplicações não foram alterados. [Registro operacional](MVP18C_PUBLICACAO_DEV_ENSAIO.md).

> **13/12/2026 — publicação coordenada:** PR #83 integrada em `e20a76791642441a15f2c9040d98e1485309ac57`, árvore igual à revisada e CI pós-merge `49143059771` aprovada. Migration e deploy não realizados; janela pendente de contenção segura das integrações 99Food. [Evidências e próximo passo](MVP18C_PUBLICACAO_DEV_ENSAIO.md). Este registro prevalece sobre o estado de revisão abaixo.

> Revisão independente posterior ao HEAD `af83f13`: isolamento por loja reforçado. Preparos virtuais ou sem configuração não aparecem na listagem operacional nem nos alertas; o histórico permanece acessível. Abrir, movimentar ou inventariar exige modo físico. A troca para virtual bloqueia saldo, inventário aberto, referências diretas e consumos de pedidos passíveis de reversão; marketplace é considerado inclusive em estados avançados. Um lock do saldo coordena a verificação com movimentações e inventários; reversões históricas continuam permitidas. Salvar virtual sem vínculo não cria item. A CI do novo HEAD deve ser verificada na PR.

**Situação: código implementado e validado localmente, preparado para revisão.** Nenhuma migration oficial, API publicada ou homologação humana deste incremento.

## Diagnóstico da baseline (preservado)

- As receitas reutilizáveis existentes são virtuais. `inventory_expanded_recipe_items` recebe apenas o tenant; para respeitar o modo escolhido por loja, a resolução de fichas precisa receber também a loja tanto no consumo de pedidos quanto nas estimativas da API.
- A reversão de pedidos utiliza o snapshot original e não deve ser reinterpretada após mudança de modo ou edição da receita.
- `inventory_valuation_step` guarda valor conhecido em `numeric`, com seis casas decimais em centavos. Uma produção deve transferir exatamente o valor conhecido baixado dos componentes para o preparo e bloquear componentes sem cobertura integral de custo. Custo conhecido zero permanece válido.
- A entrada em um saldo negativo pode absorver parte da quantidade sem incorporar todo o valor: a produção deve ser bloqueada nesse caso, antes de movimentar qualquer componente.
- A confirmação deve travar todos os saldos envolvidos em ordem determinística, verificar novamente revisão e disponibilidade, e gravar movimentos e snapshot na mesma transação. A chave de idempotência deve identificar também o hash do conteúdo.
- A validação de ciclos precisa considerar vínculos diretos entre receitas e referências indiretas ao item de estoque associado a uma receita produzida. Alterações concorrentes do grafo e do vínculo devem compartilhar uma estratégia de bloqueio.

## Gates pendentes

Os resultados abaixo substituem as pendências do diagnóstico inicial. Revisão e CI são registradas na PR; a publicação depende dos gates independentes. Merge, migration no DEV e publicação exigem autorizações posteriores.

## Implementação

O responsável confirmou a homologação integral dos MVP-18B e 18B.1 no pedido deste incremento. A biblioteca permanece virtual por padrão. A configuração explícita por loja cria uma identidade única de item produzido por receita, sem criar saldo. A abertura inicial reutiliza o fluxo anterior e não consome retroativamente componentes.

A aba Produção permite selecionar receita, informar receitas ou rendimento desejado, rendimento real, quantidades efetivamente utilizadas, observações e justificativa. Há conversão por unidade ou embalagem e entrada de números brasileiros. O backend valida novamente os dados na confirmação. O histórico apresenta revisão, componentes, rendimentos, custos, operador, data e movimentos vinculados. A biblioteca contém o seletor de modo por loja.

Tags com ícones diferenciam normal (verde), baixo (âmbar), zerado (vermelho), negativo (vermelho escuro) e arquivado (cinza), nos dois temas. A visão geral oferece contagens e acesso às listagens filtradas. Os insumos distinguem matéria-prima, embalagem e preparo; a classificação de embalagem pode ser ajustada na edição. Preparos usam o mesmo saldo, valorização, abertura, mínimo, inventário, perdas e apresentações existentes.

## Schema e operações

Migration: 20261213055928_mvp18c_production_and_prepared_stock.sql, criada pela Supabase CLI. SHA-256: ede3eff8642264d994e773e57181403eae5a2606fe81d9876b5237b62dc470ab.

- inventory_preparation_stock_items: identidade tenant/receita/item, FKs compostas, vínculo imutável e unidade protegida.
- inventory_preparation_store_modes: modo virtual/físico por tenant, loja e receita, com verificação de escopo e dependências.
- inventory_productions: snapshot imutável, hash e chave de idempotência, movimentos e operador.
- inventory_production_corrections: registro compensatório separado e imutável.
- inventory_ingredients.item_kind: classificação raw/packaging/prepared.

RPCs de configuração, prévia, confirmação e correção ficam acessíveis somente a service_role. Novas tabelas possuem RLS e acesso direto revogado de anon/authenticated. API deriva tenant, loja e operador dos guards; leitura exige INVENTORY_VIEW, configuração exige INVENTORY_MANAGE e confirmação/correção exigem INVENTORY_ADJUST. Nenhuma nova permissão ou variável remota é necessária.

A confirmação compartilha o lock de grafo por tenant, adquire todos os saldos em ordem determinística e recalcula a prévia sob locks. O hash do payload é comparado para replay. Confirmação e snapshot pertencem à mesma transação. Falha não deixa baixa parcial.

## Valorização, pedidos e correção

As baixas e entradas usam inventory_post_movement e inventory_valuation_step. O valor transferido é a soma dos valores efetivamente retirados, preservando seis casas decimais em centavos; não se arredonda cada componente a centavos inteiros. A entrada usa o rendimento real e participa da média ponderada da loja. Componentes precisam de cobertura física integral de custo; zero conhecido é válido. Saldo negativo preexistente do preparo bloqueia produção. Produção não gera compra, despesa, conta a pagar ou lançamento financeiro.

Exemplo validado: cinco receitas de creme de Ninho consomem R$ 95,00 e rendem 4,5 kg; custo de aproximadamente R$ 21,111111/kg e consumo de 90 g a R$ 1,90. Custo previsto da receita, custo real da produção e custo médio do estoque são apresentados separadamente.

O resolvedor por loja expande sub-receitas virtuais e encerra a expansão no item associado às físicas. Pedidos e estimativas de fichas usam esse resolvedor. Não existe fallback de falta do preparo para ingredientes. O consumo central mantém os ramos de produtos, adicionais, combos e pizzas; a reversão de pedidos permanece a função existente baseada no snapshot original.

A correção de registro por engano é conservadora: só permite saída de preparo cuja entrada anterior partiu de saldo zero, e exige a versão de saldo de todos os movimentos originais sem operações posteriores. Transfere os valores originais de volta por movimentos compensatórios. Não serve para desfazer uma preparação realmente realizada; desperdício exige perda. Produções com estoque pronto anterior devem ser tratadas operacionalmente, sem reversão automática ambígua.

A troca de modo exige saldo zerado, ausência de inventário aberto e de referências diretas ao item produzido nas composições. Identidade do item e snapshots não são apagados. Ciclos são verificados também por referências ao item associado. Alterações de unidade de uma receita vinculada são bloqueadas.

## Validação e evidências

- Instalação com lockfile congelado, build completo do monorepo, pnpm test (496 testes de API), check-env-docs e diff-check executados. Rodada final sequencial aprovada antes do push, sem build e E2E compartilhando dist/.next.
- scripts/mvp18c-production-pg-test.cjs: PostgreSQL 17.11 descartável, rendimento 4,5 kg, transferência de valor, média ponderada, estoque insuficiente, custo parcial, replay e conflito, correção e bloqueio de histórico, venda física sem dupla baixa, edição e reversão pelo snapshot, concorrência e sub-receitas. PASS também para disputa pelo último saldo, custo zero, escopo, abertura inicial sem baixa retroativa e sem duplicação, saldo negativo e produção parcial de meia receita com consumo real alterado (R$ 20,50 no custo da segunda loja).
- scripts/mvp18c-compat-pg-test.cjs: instalação limpa, upgrade65, restauração lógica preservando ownership/ACL, owners mistos postgres/supabase_admin, duas ordens das fixtures paralelas fixadas do MVP-21B e comparação estrutural de funções, ACL, tabelas, colunas e triggers. PASS.
- Revisão de modo por loja: lista e alerta sem falso zerado; configuração virtual sem novo item; bloqueio de abertura, ajuste e inventário em loja virtual; saldo legado na primeira configuração; pedido que consome o saldo integral e ainda pode ser cancelado, inclusive marketplace em estado avançado; reversão por snapshot; transição após resolver saldo; duas ordens de concorrência entre transição e movimentação, sincronizadas por observação da sessão bloqueada. PostgreSQL 17.11 e teste de serviço aprovados localmente.
- Contratos e testes da API cobrem payload sem escopo confiado ao cliente e separação de permissões/guards.
- scripts/mvp18c-production-e2e.cjs: fluxo local PostgreSQL + PostgREST + API + Merchant Web + Chromium; configuração, produção, consulta, correção e capturas em claro/escuro e desktop/tablet/celular. PASS: confirmação e correção pela interface, sem linhas financeiras; 13 capturas locais em docs/evidence/mvp18c, com formulários e histórico nos dois temas e nas três larguras.
- scripts/mvp17-2-pizza-pg-test.cjs: 215 checks aprovados com as 66 migrations, incluindo preparo físico em sabor fracionado e reversão. scripts/mvp17-phase3-pg-test.cjs: combo e adicional compartilhando preparo físico, agregação e reversão aprovados; os ensaios preservam as regressões anteriores.
- A CI recebe os três novos ensaios. Sua conclusão deve ser consultada na PR deste incremento, sem confundir êxito local com CI aprovada.

## Preparação para publicação no DEV

1. Revisar a PR, exigir CI verde e autorizar o merge separadamente.
2. Conferir o estado real, versões paralelas e hashes. Obter backup lógico atualizado, manifesto e restauração isolada fiel com owners, ACLs e memberships relevantes. Não usar --no-owner/--no-acl como comprovação.
3. Ensaiar a migration exata nessa restauração com supabase_admin (executor superusuário observado no 18B), preservando a propriedade dos objetos de postgres e supabase_admin. Conferir atributos reais novamente: o ensaio sintético de 17.11 não substitui backup fiel do destino 17.6 nem autoriza promoção.
4. Executar scripts/migration-gate.cjs --target=self-hosted-dev com a configuração segura existente. Cloud permanece recuperação. Contenção de escritas, aplicação e registro de histórico devem ser atômicos na janela autorizada; não alterar roles/ownership como atalho.
5. Após autorização específica de migration, aplicar apenas a versão aprovada, verificar histórico, FKs, RLS, ACLs e reload PostgREST. Publicar API e Merchant do mesmo commit aprovado somente após gate separado de deploy e validação das variáveis.
6. Homologar em uma loja autorizada: modo, abertura inicial, produção, venda e cancelamento, custos, perda e correção. Não ativar flags financeiras. Se houver falha após movimentação física, suspender operações e usar o plano ensaiado; não reverter somente a API para um resolvedor virtual enquanto há consumo de preparos.

## Limites

Sem lotes/validade, planejamento avançado, transferências, compras/fornecedores, contas a pagar, precificação por canal, Android ou integrações novas. A central de notificações permanece reservada ao MVP-18D. Histórico na tela exibe as últimas 200 produções da loja. Fixtures paralelas são snapshots, não autorização para promover o MVP-21B. Nenhuma worktree paralela foi alterada.

# MVP-18B — Receitas e fichas técnicas avançadas

Data: 12/12/2026. Base: main e30acd5e2c49e518ba491d638e25df55fb30ab25 (PR #78 integrada e CI pós-merge aprovada).
Branch: feat/mvp18b-advanced-recipes-and-cost-sheets. Worktree exclusiva Sistema-SaaS-MVP18B.

A homologação humana do MVP-18A e do MVP-18A.1 foi confirmada pelo proprietário no pedido deste incremento. O MVP-18B ainda depende de revisão e dos gates de publicação; implementação e testes descartáveis não equivalem a publicação ou homologação humana.

## Comportamento entregue

- Biblioteca por tenant com nome, descrição, categoria, rendimento, modo de preparo, composição de insumos e sub-receitas, consulta, edição com revisão otimista, duplicação, arquivamento e reativação.
- Busca, indicação dos produtos/adicionais e receitas que usam cada preparo, custos exclusivos da loja selecionada e cobertura conhecida, parcial ou indisponível. Arquivar mantém as referências e o consumo existente.
- Fichas de variações e complementos combinam insumos, embalagens/descartáveis e receitas. A cópia seleciona destinos compatíveis e explica a substituição da ficha. Fichas legadas são carregadas sem recadastro.
- Prévia por componente, total, custo por unidade de rendimento e simulação de quantidade usada. O rendimento é a quantidade pronta, não a soma das entradas. Massa e volume nunca são convertidos entre si.
- Combos continuam consumindo as fichas dos componentes reais; o pai do combo não aceita uma segunda ficha. Pizzas mantêm bases, sabores, tamanho e frações no resolvedor existente.
- Layout móvel/tablet/desktop, temas claro/escuro, labels, foco inicial, contenção de Tab e Escape nos diálogos, retorno de foco e mensagens de erro/status.

## Arquitetura e integridade

Três tabelas aditivas: inventory_preparations, inventory_preparation_components e inventory_sheet_preparations. A última liga os preparos às inventory_recipes existentes; inventory_recipe_items continua representando os insumos diretos. Não há migração de dados legados nem novo saldo físico de preparo.

As FKs compostas incluem tenant_id. As tabelas têm RLS e acesso exclusivamente pelo service_role na API; funções novas revogam PUBLIC/anon/authenticated. Auth, tenant, store, permissões INVENTORY_VIEW/INVENTORY_MANAGE e entitlement inventory são os guards existentes. Schemas Zod estritos impedem injetar tenant/store no corpo. Erros SQL não são retornados ao cliente.

As RPCs save_inventory_preparation e save_inventory_advanced_sheet substituem composições em transação. Advisory lock por tenant serializa alterações do grafo; revisão otimista evita sobrescrever uma receita editada por outro operador. O guard rejeita ciclos inclusive concorrentes. Limites: 500 receitas por tenant, 60 componentes por composição, oito níveis de sub-receitas e 1.024 posições expandidas por raiz. Leituras são paginadas e cotações da biblioteca têm concorrência limitada a dez RPCs. Não é implementada exclusão destrutiva de receitas.

inventory_expand_preparation mantém numeric ao multiplicar quantidade utilizada / rendimento e expande folhas reais. inventory_expanded_recipe_items junta folhas com itens diretos antes da agregação do pedido. A nova migration adapta a função de consumo existente com verificações explícitas da definição esperada; as quantidades só passam a bigint após a agregação final por ingrediente. Os bloqueios de saldo, snapshots, valoração e idempotência existentes permanecem no mesmo fluxo. A definição da RPC de reversão permanece idêntica e o cancelamento usa seu snapshot histórico.

Custo autoritativo: quantidade demandada × valor conhecido do saldo / quantidade física do saldo da loja. Cobertura parcial conserva apenas a parcela conhecida e deixa o total indisponível; custo desconhecido não vira zero nem usa o custo global do insumo. O cálculo usa numeric no PostgreSQL e só arredonda o total monetário na saída. Não há lançamentos financeiros, contas a pagar, compras fictícias ou flags novas.

Exemplo validado: 600 g de leite (R$ 9,00) + 400 g de creme (R$ 6,00) + 100 g de leite em pó (R$ 4,00), rendimento 1.000 g: R$ 19,00; consumo de 90 g: R$ 1,71. Na segunda loja, com valores dobrados, os mesmos 90 g custam R$ 3,42. Sem saldo valorizado, o total é indisponível. Com metade da cobertura conhecida, a parcela de 90 g é R$ 0,855, sem apresentá-la como custo integral.

## Migration e coexistência

Arquivo: supabase/migrations/20261212142239_mvp18b_advanced_recipes.sql, criado com Supabase CLI. Nenhuma migration integrada foi editada, inclusive a #64. Em main isolada são 65 arquivos; os números ordinais mudam se o MVP-21B for promovido antes. Identificar sempre a versão completa.

As duas versões reservadas da PR #75 são 20261211090100 e 20261211090200, anteriores à nova versão. O teste instala a base de 64 migrations, aplica essas duas versões capturadas do commit fixo 94b24ded294f2027be18c511b8bdfc86c5961a02 em scripts/fixtures/mvp18b (somente teste, reproduzível após exclusão da branch paralela) e depois a nova migration. Isso verifica compatibilidade sem integrar a branch nem editar a worktree paralela. Antes da promoção, revalidar o HEAD efetivo da PR #75 e a lista oficial de versões: o ensaio não autoriza aplicá-las.

## Verificação

- Instalação frozen-lockfile, build do monorepo, testes offline, check-env-docs e git diff --check.
- scripts/mvp18b-recipes-pg-test.cjs: PostgreSQL 17.11 descartável; upgrade da base 64, instalação limpa, ordem posterior ao MVP-21B; rendimento, sub-receitas, conversões g/kg, custos em duas lojas, ausência/cobertura parcial, unidades incompatíveis, ciclos diretos/indiretos/concorrentes, limite de profundidade, conflitos de revisão, ACL e impossibilidade de exclusão direta.
- Consumo real de pedido com receita + mesmo ingrediente direto, agregação de três folhas, custo de R$ 1,86, alteração da receita sem mudar snapshot, reaplicação e dupla reversão sem duplicidade; recuperação integral de quantidade/valor; ausência de linhas financeiras artificiais.
- Contratos: referências exclusivas, quantidades/rendimento positivos, componentes duplicados, revisão e destino; API: escopo derivado dos guards e sanitização/conflitos.
- scripts/mvp18a-inventory-e2e.cjs: PostgreSQL + PostgREST + API + Merchant Web + Chromium; preserva abertura, valoração, inventário e assistente 18A.1 e adiciona criação/duplicação/arquivo, sub-receita, edição de rendimento, ficha, cópia e troca de loja. Capturas de receitas em 390/768/1440 px nos dois temas, sem overflow, em docs/evidence/mvp18b.
- A CI inclui o novo ensaio PostgreSQL e o E2E ampliado, além das regressões existentes de combos e pizzas fracionadas.

Resultados finais de execução, commit, PR e CI ficam vinculados à PR desta branch e ao relatório consolidado de entrega. Nenhum ensaio utiliza banco oficial, dados comerciais ou Supabase Cloud.

## Preparação para publicação no DEV

1. Revisar a PR e exigir CI verde; autorizar merge separadamente.
2. Confirmar o histórico real do Self-Hosted DEV e versões pendentes do MVP-21B. Não fazer deploy da nova API antes da nova migration.
3. Obter backup lógico recente, conferir manifesto/integridade e testar restauração isolada. Ensaiar esta migration sobre essa restauração e executar scripts/migration-gate.cjs com a configuração do destino; evidências descartáveis sintéticas não substituem esse gate.
4. Após autorização específica, aplicar somente as versões aprovadas em transação. A migration notifica o PostgREST para recarregar o schema; conferir objetos, grants, RLS, histórico e saúde.
5. Validar variáveis existentes e publicar API e Merchant Web do mesmo commit aprovado; nenhum segredo ou variável nova é necessário. Fazer smoke autenticado de receita/ficha, custos em duas lojas, pedido e cancelamento; homologação humana específica do 18B vem depois.
6. Em falha, suspender a promoção e usar o plano de restauração ensaiado. Reverter somente a interface/API após gravar fichas novas deixaria dados sem interpretação no consumo antigo; coordenar rollback com a compatibilidade do banco e pedidos novos.

Não houve merge, migration oficial, deploy, alteração financeira/comercial ou ativação de produção neste incremento. Ordens de produção, estoque físico de preparos, lotes/validade, compras avançadas, transferências e precificação por canal permanecem fora do escopo.

## Ajustes da revisão independente

A gravação legada usa save_inventory_legacy_sheet, que adquire o mesmo advisory lock por tenant do editor avançado e verifica os vínculos dentro da transação. Se houver preparo reutilizável, responde conflito orientando atualizar a interface e usar o editor avançado; os vínculos e ingredientes existentes permanecem intactos. Fichas tradicionais continuam editáveis, e a gravação avançada continua podendo substituir sua composição. O teste inclui duas sessões concorrentes.

As fixtures fixadas do MVP-21B são executadas em PostgreSQL descartável nas duas ordens: base 64 → 20261211090100 → 20261211090200 → MVP-18B e base 64 → MVP-18B → 20261211090100 → 20261211090200. A comparação abrange definições e ACL de funções públicas, colunas, tabelas/RLS/ACL e triggers. Isso testa conteúdo dos arquivos fixados, não autoriza a promoção nem garante equivalência de versões futuras modificadas.

Se versões cronologicamente anteriores forem promovidas depois do MVP-18B, não presumir que o fluxo normal de migração as reconhecerá: comparar o histórico real e os hashes com as versões aprovadas, conferir o comportamento do migration-gate e da ferramenta para versões ausentes anteriores, ensaiar a ordem exata sobre restauração isolada e definir explicitamente como aplicar e registrar cada versão em transação. Não marcar histórico artificialmente nem aplicar outra branch sem seu gate e autorização próprios. Revalidar a convergência com o HEAD efetivamente aprovado antes de qualquer operação oficial.

Para publicação coordenada: registrar os SHAs aprovados e a ordem efetiva; fazer backup lógico atualizado e verificado, restauração isolada e ensaio da migration com pré-check; validar variáveis e builds; durante janela controlada aplicar a migration autorizada, conferir histórico, ACL e reload do PostgREST, e publicar API e Merchant Web compatíveis do mesmo commit. Não encaminhar tráfego à API nova com banco antigo nem retomar consumo com API antiga após gravar vínculos novos. Executar smoke autenticado por loja, incluindo ficha legada, ficha avançada, pedido e cancelamento; registrar evidências e plano de recuperação ensaiado. Cada gate permanece dependente da autorização correspondente.

## Tentativa de publicação — 12/12/2026

PR #79 integrada por squash em 631ed95d581b71236ddd6f194355c93512691b93, árvore 84f0590c8da555e198be8f8725295a8c3f713b99, CI pós-merge 49024904258 aprovada. O deployment Vercel dpl_3WMyeZaTqfhjxjEyfNALja1r7t51 ficou READY com alias da branch; o domínio oficial pedehub.vercel.app permaneceu no deployment anterior. A promoção automática para o domínio oficial não está habilitada.

O gate Self-Hosted DEV indicou 64 aplicadas, uma pendente (20261212142239) e zero não rastreadas. Com API temporariamente contida, backup infra-dev01_20261212T211734Z.tar.gz.gpg, 4.872.659 bytes, SHA-256 201fcf5663a64000ba45207cfda3937ea5206b3b323445b741442090ea97c61c, foi verificado externamente. Dump restaurado em PostgreSQL 17.11 descartável usando --no-owner --no-acl, com hash de dump 9fa91b4aded4122c4d85c498031f1612558a10c733cb434c22fc3ec6b91058df, histórico 64 e ensaio da migration concluído; esse ensaio não comprovou ACL/ownership originais.

A aplicação oficial transacional falhou: role postgres não é proprietário de public.inventory_ingredients_guard, pertencente a supabase_admin. A transação foi abortada; gate posterior confirmou 64 aplicadas, uma pendente, zero não rastreadas, e ausência das três tabelas novas. API anterior foi liberada e readiness retornou 200. Nenhuma migration foi registrada, API nova implantada ou domínio oficial promovido.

Próxima janela: revisar e ensaiar de modo fiel ownership e privilégios do executor, incluindo substituição das funções existentes (supabase_admin é superusuário na instância observada), confirmar autorização e estado de destino, obter checkpoint atualizado e testado, repetir pré-check, conter escritas e executar a operação transacional. Prosseguir com validação de histórico/RLS/grants/cache, deploy de API e promoção Merchant apenas após êxito. Não alterar ownership ou conceder privilégios permanentes como atalho.

## Retomada e publicação DEV — 12/12/2026

PR #79 integrada em 631ed95d581b71236ddd6f194355c93512691b93, árvore 84f0590c8da555e198be8f8725295a8c3f713b99, CI pós-merge [49024904258](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/49024904258) SUCCESS. Migration 20261212142239_mvp18b_advanced_recipes.sql, blob 2c2ace46b744fb44b2ee02ad591903fc635b2ee7, SHA-256 14ae259432350ecdac63c4745ab02f6d380127cf85ff3eed0eeb2f9b7cd14c64.

A função inventory_ingredients_guard pertencia a supabase_admin e apply_order_inventory_consumption a postgres. O usuário postgres não era superusuário; supabase_admin era superusuário. O checkpoint anterior foi restaurado em container isolado sem rede usando a mesma imagem oficial supabase/postgres:17.6.1.136, preservando ownership e ACLs e reproduzindo memberships/atributos de roles. Foi comparado o estado relevante de funções, tabelas, privilégios e memberships com o oficial e ensaiada a migration e histórico como supabase_admin, com sucesso, sem modificar roles oficiais.

Com a API oficial temporariamente contida, checkpoint atualizado infra-dev01_20261212T214742Z.tar.gz.gpg, 4.872.683 bytes, SHA-256 2f18afd29e5025d680b9f53aed473a40387b6d8fe2992892120b7a1dd80718ff, verificado externamente. A restauração fiel e o ensaio da migration foram repetidos com esse checkpoint. Pré-check: 64 aplicadas, somente 20261212142239 pendente, nenhuma não rastreada. A migration e a linha de histórico foram aplicadas na mesma transação como supabase_admin; gate posterior 65/65, nenhuma pendente ou não rastreada.

As três novas tabelas possuem RLS ativo, owner supabase_admin, sem SELECT de anon/authenticated e com SELECT service_role. As RPCs novas têm execução para service_role e revogada para anon/authenticated; funções existentes mantiveram owners postgres e supabase_admin respectivamente. Zero FKs não validadas. PostgREST recebeu e concluiu reload do schema às 21:49 UTC.

API Dokploy deployment zl4a2ZXKIrl7FdY2uerh5, commit 631ed95d581b71236ddd6f194355c93512691b93, done; health/readiness 200, endpoints protegidos de estoque antigo e receitas 401 sem sessão. O conector reportou INVALID_ARGUMENT mas o mesmo deploy foi enfileirado e acompanhado; nenhuma segunda execução. Merchant Web deployment dpl_3WMyeZaTqfhjxjEyfNALja1r7t51 READY promovido sem rebuild; alias pedehub.vercel.app confirmado nesse deployment e domínio retorna 200. A operação foi restabelecida pelo novo serviço.

Smoke SQL sintético controlado no banco oficial, em transação integralmente revertida: criação de receita/sub-receita e rendimento, custo 171 centavos para 90 g e 27 centavos em sub-receita, ficha com preparo e insumo, rejeição de gravação legada preservando vínculo, consumo, edição sem alteração do snapshot, reversão idempotente e restauração do saldo. Confirmação após rollback de ausência do tenant sintético. Inventário após publicação: 7 insumos, 7 balances, 7 movimentos, zero preparos permanentes e zero FKs inválidas; números são observação posterior, não prova isolada de ausência de escritas concorrentes.

Não foi executado smoke autenticado no Merchant com credencial real disponível; homologação humana da interface e loja permanece pendente. O smoke sintético não comprova dispositivos físicos ou jornadas com usuários reais. Sem migration de outros incrementos, Cloud, flags financeiras, alteração de credenciais ou restauração destrutiva.

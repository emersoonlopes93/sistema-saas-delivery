# MVP-17.2 — Pizzas fracionadas

## Estado desta entrega

**07/12/2026 — correções da revisão independente da mesma Draft PR #66:** P1.1 (rascunho/publicação), P1.2 (referências retiradas nas lojas) e P1.3 (CAS por unidade) corrigidos no código e na migration ainda não integrada. Validação local desta rodada aprovada; o resultado remoto e o HEAD final estão vinculados na PR #66. Os resultados iniciais de `8c1e5c6` abaixo são históricos; a evidência desta revisão prevalece para o arquivo SQL corrigido.

Implementação integrada e validada localmente na branch `feat/mvp17.2-fractional-pizzas`, worktree `C:\Projetos\Sistema-SaaS-MVP17.2`, derivada de `origin/main@6c0bb580eb2facbf2a284623a107d373320d75d7` (PR #65). O MVP-17.1.2 está encerrado conforme autorização e registro operacional do proprietário. Seus indicadores publicados de 34/55 ms não foram reproduzidos nem recertificados nesta entrega.

Este documento distingue código local, testes locais, publicação da branch, CI, merge, migration remota, deploy e homologação humana. **Não houve merge, migration remota, deploy oficial, alteração de configuração remota ou ativação financeira.** Self-Hosted é o DEV oficial; Cloud permanece para recuperação.

## A. Baseline, isolamento e Git

A sincronização inicial confirmou a baseline acima; somente a antiga Draft PR #20 estava aberta. A implementação não utiliza o diretório de trabalho do proprietário. O inventário anterior inclui a branch original `fix/mvp17d1.1-catalog-ux-polish@5db2f46` e o diretório `C:\Projetos\Sistema-SaaS`, ambos com alterações legítimas preservadas.

O SHA final, árvore Git, commits, Draft PR e execução de CI serão registrados no relatório de entrega e na PR após os checks finais. Não se deve interpretar este registro local como CI aprovada ou autorização de promoção.

## B. Preservação da impressão e coordenação

A migration paralela é `20261206180000_mvp14_print_agent_api_base_url.sql`. Ela altera somente a configuração central da URL da API do Print Agent, sem dependência das estruturas de pizzas.

A migration de pizzas, criada pela CLI, é `20261206215855_mvp17_2_fractional_pizzas.sql`, cronologicamente posterior. A branch isolada possui 58 migrations; com a entrega paralela, o conjunto terá 59. A posição ordinal não substitui a ordenação por timestamp.

A sequência recomendada é impressão → pizzas. O teste descartável aceita o caminho da migration paralela como entrada somente leitura e verifica sua compatibilidade sem incorporá-la à branch. A implementação de pizzas não altera instalador, bandeja, runtime incorporado, pareamento, atualização ou distribuição do agente Windows. A mudança em `PrintingService` trata exclusivamente da composição histórica para renderização.

O inventário [antes/depois](evidence/mvp17.2/print-preservation.json) confirmou HEAD, status e bytes inalterados: 25 arquivos no worktree do Print Agent e seis no diretório original. Como os dois trabalhos podem modificar arquivos compartilhados de documentação/serviço de impressão, eventual integração deve conciliar ambos os diffs; não substituir o trabalho paralelo pela cópia desta branch.

## C. Arquitetura e estruturas reutilizadas

Pizza é uma especialização própria de `catalog_products.product_kind='pizza'`; cada tamanho referencia uma variante do mesmo produto. Sabores são cadastros reutilizáveis explícitos, sem simular complementos ou combos.

Reutilizados: categorias, variantes, grupos/opções de complementos, imagens e CAS/limpeza, permissões comerciais, `CommercialScopeService`, entitlements, `orders`, `order_items`, snapshots/hashes, RPCs de checkout/PDV, KDS, jobs de impressão, ESC/POS, receitas e consumo/reversão de estoque.

O configurador React de `@saas/ui` é compartilhado entre storefront e PDV. Storefront importa seu módulo diretamente para evitar incluir o restante do pacote visual no bundle. As opções são carregadas ao abrir o produto; a cotação utiliza debounce, descarta respostas antigas e impede confirmar uma cotação de seleção anterior.

O editor usa o provider e as query keys existentes. Alterações de tenant/loja descartam o estado; revalidação da mesma identidade não hidrata o formulário sobre o rascunho. Uma mutation em andamento bloqueia reenvio. UUIDs de criação são mantidos nas tentativas recuperáveis.

## D. Modelo de dados e migration

Arquivo: `supabase/migrations/20261206215855_mvp17_2_fractional_pizzas.sql`, versão `20261206215855`, **54.657 bytes LF**, SHA-256 `b69c2517121e048a03fb1ab630b0fa00f69078e033c45cbb0e2cf9a199a855a0`. O atributo Git desse arquivo fixa LF para preservar o hash entre Windows e CI. A própria migration não integrada foi corrigida; nenhuma migration histórica nem a migration paralela de impressão foi reescrita.

| Estrutura | Responsabilidade |
| --- | --- |
| `catalog_pizza_flavors` | Nome, descrição, atividade e versão temporal do sabor por tenant. |
| `catalog_pizza_definitions` | Rascunho, revisão otimista, publicação atual, estado e criação idempotente. |
| `catalog_pizza_sizes` | Relações explícitas de tamanho/variante nos estados draft/published. |
| `catalog_pizza_size_flavors` | Sabor, preço integral e variante de receita por tamanho; FKs compostas. |
| `catalog_pizza_size_groups` | Grupos de complementos por tamanho, protegidos também pela associação ao produto. |
| `catalog_pizza_stores` | Disponibilidade, política, pausas de sabores/tamanhos e preços específicos da unidade. |
| `catalog_pizza_publications` | Histórico de configurações publicadas, autor e versão. |
| `catalog_pizza_audit` | Auditoria de criação, edição, publicação, estado e configuração da unidade. |

Todas as novas tabelas possuem RLS; `anon`/`authenticated` não recebem leitura/escrita direta. O backend tem leitura nas tabelas novas e executa escritas pelas RPCs transacionais. FKs incluem tenant e as identidades relacionadas. Variantes de receita de sabores são de produtos simples; referências a outro domínio composto são rejeitadas.

As funções novas/alteradas usam `search_path=''`. Funções privilegiadas não são executáveis por `PUBLIC`, `anon` ou `authenticated`. Grupos são vinculados transacionalmente e suas relações normalizadas acompanham rascunho/publicação.

O diff SQL estende `item_kind` com `pizza`, acrescenta `pizza_version`, preserva os campos legados e a imutabilidade da composição. Leitores antigos recebem ainda `variant_name` com tamanho e frações, além dos complementos nas linhas existentes; leitores novos usam o snapshot. A definição de produto pizza não pode ser ativada pelo caminho genérico de produtos simples.

As RPCs consolidadas de pedidos recebem alterações pontuais e verificadas sobre sua definição existente. A resolução legada de combos é preservada sob nome interno, sem permissão direta para clientes. Replays confirmados continuam retornando antes dos locks de catálogo. O PDV rejeita explicitamente combos; esta entrega não habilita sua venda nesse canal.

## E. Configuração, preços e contratos

Cada tamanho define nome, descrição, diâmetro e fatias informativos, divisões comerciais permitidas de 1 a 4, sabores, preços integrais e grupos compatíveis. Fatias físicas não determinam as frações comerciais.

O payload identifica versão, tamanho, número de partes, um sabor por parte e complementos da pizza inteira. Sabores podem se repetir. A normalização agrega por ID, reduz numerador/denominador pelo MDC e ordena deterministicamente. Soma incompleta/excedente ou divisão não permitida é rejeitada. O navegador não envia preços autoritativos.

RN-020 tem exatamente duas políticas por unidade:

- **Maior preço:** maior preço integral efetivo dos sabores escolhidos.
- **Média proporcional:** soma dos preços integrais multiplicados pela fração correspondente.

Dinheiro usa centavos inteiros. A média arredonda half-up uma única vez após a soma racional completa. Pizza inteira usa o preço do sabor. Overrides por loja substituem o preço daquele sabor/tamanho. Limites monetários e totais são verificados.

O motor existente de complementos recebe um filtro opcional de grupos. As assinaturas legadas delegam à mesma implementação, mantendo limites, cotas gratuitas, ordem de cobrança e preços. Assim cada tamanho pode selecionar diretamente seus grupos de massa, borda e adicionais, sem exigir produto artificial. Também é possível reutilizar todos os grupos de um produto existente. Grupos distintos permitem preços/opções diferentes por tamanho.

Grupo obrigatório pausado ou sem opções suficientes torna o tamanho indisponível. O preço inicial anunciado inclui o custo mínimo de escolhas obrigatórias e deriva de tamanho/sabor realmente vendável. O indicador `priceFrom` compara preços e alternativas obrigatórias, reutilizando também o motor existente de custo máximo; preço único dispensa “a partir de”. Adicionais opcionais continuam discriminados no configurador. Alterar tamanho/divisão limpa escolhas incompatíveis.

As rotas `/catalog/pizzas` usam guards de auth, tenant, loja, permissões e catálogo; operações globais exigem escopo sobre o tenant. Configurações de unidade restringem a escrita à loja ativa. Rotas de PDV usam permissões de PDV. Nenhum papel, membership artificial, plano comercial ou exceção de assistência foi criado.

## F. Fluxos e snapshots

**Merchant:** cadastro de pizza e sabor; edição dos dados básicos; matriz de preços; divisões; grupos por tamanho; receitas; imagens; publicação; disponibilidade/preços da loja; pausa, retomada e arquivamento.

**Storefront:** cards integrados às categorias, busca e favoritos; configurador; observações; quantidade; carrinho persistido no isolamento tenant/loja; reabertura/edição; revalidação; checkout com subtotal reconfirmado. A chave da linha contém composição e observação, evitando misturar configurações diferentes.

**PDV:** catálogo com capacidade calculada pelas pizzas publicadas/vendáveis na unidade; configurador compartilhado; edição da composição; cotação e venda nas operações existentes de caixa/pagamento. Não há constante `true` global.

**Transação:** `resolve_pizza_sale` é a fonte autoritativa. Checkout/PDV a executam novamente na transação, conferem preços e persistem o pedido atomicamente. Locks compartilhados de leitura coexistem entre vendas; mutações de configuração/loja/sabor usam o mesmo protocolo de escrita do tenant. Relações de catálogo/complementos também usam os locks existentes e locks de linhas para impedir alterações/phantoms relevantes.

**Snapshot:** identidade/nome, tamanho, versão de pizza, frações reduzidas, nomes e preços integrais dos sabores, política, receitas, complementos e cobranças, preço unitário e hash. Quantidade, total e observação são preservados na linha do pedido. Mudanças futuras no catálogo não reconstroem o histórico.

**Gestor, KDS, acompanhamento, pagamentos e impressão:** usam a descrição histórica, incluindo frações. Complementos e notas seguem os leitores existentes. ESC/POS reutiliza quebra de linhas e comandos atuais em 58/80 mm; nenhuma homologação física nova é presumida.

**Recompra:** recupera IDs/frações/opções históricos, consulta a versão atual e recalcula. A composição somente volta ao carrinho quando ainda válida; caso contrário, informa necessidade de reconfigurar. Preço histórico não é preço de nova venda.

**Comercial:** pizzas participam de vitrines, etiquetas existentes, favoritos e regras de upsell/cross-sell, sempre abrindo configurador. Telemetria e atribuição reconhecem `pizza`. Cupons, cashback, pontos e relatórios operam sobre a única linha comercial, sem transformar sabores internos em vendas. Combos não podem conter pizzas; marketplace não recebe associação incapaz de representar a composição, preservando pedidos legítimos como não associados.

## G. Estoque e segurança operacional

O consumo inclui receita integral da variante do tamanho, receitas proporcionais de sabores e complementos escolhidos, multiplicados pela quantidade de pizzas. Nenhuma receita implica ausência de baixa correspondente, sem bloqueio comercial global.

Frações de estoque são acumuladas em unidades inteiras equivalentes de doze partes antes da conversão final para milli-unidades por ingrediente. Isso evita perder precisão ao somar terços com quartos/metades em linhas diferentes. O mecanismo existente registra o snapshot de consumo. Reversão utiliza esse snapshot, incluindo após alteração das receitas, e permanece idempotente conforme a política atual de cancelamento.

Fichas técnicas de tamanhos podem ser preparadas ainda no rascunho. Sua margem não é inferida do preço zero técnico da variante: preço e margem dependem da composição efetivamente vendida, e a interface informa essa condição.

Proteções adicionais: rejeição de venda como item simples, troca de identidade/versão do snapshot, referências de outro tenant, sabor pausado/incompatível, tamanho ou complemento indisponível, preço alterado entre cotação e confirmação e escrita direta nas estruturas novas.

## H. Validação e limitações

Resultados já obtidos durante a implementação:

Registro consolidado verificável: [local-validation.json](evidence/mvp17.2/local-validation.json).

- 8 testes novos de contratos/cálculo/renderização, incluindo 1/2/3/4 partes, repetição, half-up e ESC/POS 58/80 mm.
- PostgreSQL 17.11: 98 verificações de pizzas em cada ordem das migrations paralelas (impressão → pizzas e pizzas → impressão), incluindo grupos por tamanho, preço único/inicial, maior preço/média, override, disponibilidade, estoque proporcional, reversão, precisão, publicação, grants, isolamento, concorrência, replays, auditoria e escrita por RPC. Inclui pedido misto de simples/combo/pizza, cupom exclusivo da linha pizza, PDV misto e rejeição de combo nesse canal; upgrade com pedido legado criado antes da migration e replay após ela.
- Regressões SQL existentes de catálogo, fase 3 e fase 4 aprovadas sobre a migration nova.
- Auditoria final de segurança do banco aprovada em PostgreSQL 17.11, 58 migrations e nenhum novo achado; baseline de exceções preservada.
- Suíte offline completa: 647 testes aprovados (8 utils, 113 contratos, 13 permissões, 4 print-agent, 471 API e 38 scripts/gates).

O E2E completo `node scripts/mvp17-e2e.cjs` passou: produtos/combos e seus cenários de falha preservados, imagens/temas, vitrines, regras, atribuição, publicação de pizza, checkout de meia calabresa/meio frango a R$ 55 com observação, gestor, PDV de pizza inteira a R$ 50 e KDS. O editor passou nas larguras 360/768/1280; PDV em 390/768/1280; configurador público em 390. Capturas em [evidências](evidence/mvp17.2/). A infraestrutura usa PostgreSQL/PostgREST/API reais locais, com Auth/Storage simulados; não substitui homologação de sessão e Storage no DEV publicado. A CI da Draft PR deve ser consultada para o resultado remoto do HEAD entregue.

Comandos reproduzíveis: `pnpm.cmd install --frozen-lockfile`, `pnpm.cmd -r run build`, `pnpm.cmd test`, `node scripts/check-env-docs.cjs`, `git diff --check`, `node scripts/mvp17-2-pizza-pg-test.cjs`, `node scripts/db-security-audit.cjs --json`, `node scripts/mvp17-catalog-pg-test.cjs`, `node scripts/mvp17-phase3-pg-test.cjs`, `node scripts/mvp17-phase4-pg-test.cjs` e `node scripts/mvp17-e2e.cjs`. As duas ordens da migration paralela foram executadas com as entradas de teste documentadas no inventário de ambiente.

Falhas corrigidas durante o fechamento: precisão de terços no estoque; referências e grupos próprios por tamanho; criação/salvamento idempotentes; confirmação antes da hidratação do cardápio; identificação de campos ambíguos no teste; cadastro de disponibilidade duplicada na fixture de upgrade; preparo da rota protegida com a sessão da fixture; indicador de preço único/inicial. Os timeouts das ações/assertions e os testes anteriores não foram reduzidos nem removidos.

Limitações deliberadas: no máximo quatro partes iguais; nenhuma geometria arbitrária; adicionais para a pizza inteira; sem pizza em combo ou marketplace; sem instalador/Android/Bluetooth; nenhuma ativação financeira. A homologação física de impressão será feita pelo proprietário. O uso de receitas/grupos é opcional e depende dos módulos/permissões existentes.

A primeira versão lista até 100 pizzas, 100 grupos/produtos de referência e 1.000 sabores por tenant; catálogos acima desses limites exigem evolução de busca/paginação. A certificação Auth/Storage publicados, os fluxos físicos da pizzaria e a revisão independente permanecem pendentes. Testes locais e fixtures sintéticas não substituem essas etapas.

## I. Promoção, compatibilidade e rollback

Ordem proposta, sujeita a gates independentes: revisão/CI → autorização de merge → backup lógico com restauração testada e pré-check Self-Hosted → autorização específica de migration → banco → API/leitores → frontends → homologação humana. A migration paralela de impressão deve ser integrada antes pela ordem cronológica, embora a independência seja testada localmente.

Não remover colunas/snapshots em rollback. Para interromper comercialização, pausar pizzas/unidades antes de retroceder os frontends; manter leitores que preservam a composição dos pedidos existentes. A descrição legível armazenada também protege leitores anteriores, mas não autoriza vender pizzas por payloads antigos. Uma migração corretiva exige revisão própria; não aplicar rollback destrutivo sobre pedidos reais.

Self-Hosted DEV e Cloud não foram modificados. Nenhum backup remoto novo, pré-check remoto de promoção, alteração de segredos, deploy oficial, merge ou operação financeira foi realizado nesta entrega. As flags remotas permanecem fora do escopo de alteração.

## J. Homologação e encerramento

### Correções da revisão independente (07/12/2026)

- **P1.1:** `pizza_save_definition` escrevia os dados básicos em `catalog_products` ao salvar rascunho. Agora o JSON de rascunho contém nome, descrição e categoria desde a criação; o editor lê esses dados, e somente a publicação promove metadados e configuração atomicamente. Imagens, cadastro de sabores e políticas por unidade mantêm sua semântica imediata. Snapshots de pedidos não são alterados.
- **P1.2:** overrides retirados permaneciam invisíveis no formulário. A publicação reconcilia todas as lojas na mesma transação: mantém pares válidos, remove referências retiradas, incrementa a revisão das configurações modificadas e registra antes/depois/loja em `catalog_pizza_audit`. Tamanhos ou sabores novos/reintroduzidos ficam pausados nas lojas existentes até revisão explícita. Preços antigos não reaparecem. A operação de pausa normaliza referências obsoletas com a revisão atual.
- **P1.3:** a serialização não detectava formulários antigos. `catalog_pizza_stores.revision` e `pizzaStoreSchema.expectedRevision` agora implementam CAS autoritativo, inclusive criação concorrente com revisão zero. Retry do mesmo estado retorna replay sem nova revisão/auditoria. Escrita divergente com revisão antiga retorna HTTP 409. O formulário permanece aberto e preservado; “Carregar configuração atual” atualiza os dados somente por ação explícita do operador.

As reproduções estão em `scripts/mvp17-2-review-pg-cases.cjs` e `scripts/mvp17-2-review-browser-cases.cjs`, integradas às suítes existentes. Incluem duas sessões/formulários reais, várias lojas, reinclusão, edição de carrinho, alteração de preço/disponibilidade e PDV com 3/4 + 1/4, quantidade, observações e complementos. Os resultados finais são registrados na evidência desta revisão e na PR.

**Resultados desta revisão:** instalação frozen, build completo, 647 testes offline, 158 verificações SQL por ordem de migrations paralelas, upgrade da baseline, regressões de catálogo/fase 3, auditoria sem novos achados, E2E completo e env-docs aprovados. [Registro executável](evidence/mvp17.2/review-validation.json); [preservação desta rodada](evidence/mvp17.2/review-print-preservation.json): 31 arquivos com hashes, HEADs e estados Git inalterados. [Conflito real e formulário preservado](evidence/mvp17.2/review-store-conflict.png). Os campos de descrição e observações receberam nomes acessíveis explícitos para manter identificação estável quando preenchidos. Nenhum timeout existente foi aumentado nem asserção removida.

Referências: migration, funções `pizza_reconcile_store_config` (linha 215), `pizza_save_definition` (227) e `pizza_set_store` (306); contrato `pizzaStoreSchema` em `packages/contracts/src/pizzas.ts:71`; conflito HTTP em `pizzas.service.ts:15`; editor em `apps/merchant-web/src/app/catalog/pizzas/page.tsx:14` e recuperação por ação explícita na linha 109.

O ambiente é exclusivamente DEV/homologação; dados comerciais são testes, e a conta real do proprietário e configurações relevantes foram preservadas. PROD terá banco independente inicialmente limpo. Esta correção não cria camadas de transição ou migração de dados DEV→PROD nem executa auditoria manual de infraestrutura ou homologação financeira fora do escopo.

Após os gates autorizados, o proprietário deve conferir: configuração de tamanhos/preços/grupos por loja; compra inteira e fracionada nos dois canais; pedidos mistos; atualização e indisponibilidade durante compra; exibição em gestor/KDS/histórico; recompra; baixa/reversão; impressão física 58/80 mm; temas e larguras de celular/tablet/desktop; preservação de rascunhos e isolamento ao trocar contexto.

O encerramento comercial depende dessas evidências e autorizações. Trello é complementar e deve manter o estado real, sem substituir a documentação ou registrar segredos.

## K. Integração e publicação efetivas — 07/12/2026

Implementado, revisado, integrado e publicado no DEV — aguardando homologação humana. PR #66 integrada em `1ed0e1396e35b705262ab7237a2b6e7a92a65b85`, árvore aprovada preservada. Migration de pizzas aplicada no Self-Hosted (58 versões), API e três frontends publicados no mesmo SHA. Os gates antes descritos como pendentes nas seções históricas I/J foram executados neste escopo autorizado. Impressão paralela não aplicada; nenhuma ativação financeira. [Relatório efetivo, CI, smokes, limitações e checklist humano](MVP17_2_PUBLICACAO_DEV.md).

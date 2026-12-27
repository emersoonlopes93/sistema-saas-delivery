# MVP-17.6 — Organização do cardápio

Candidato baseado na main 4a7176ba6902b72a560b95072b024a69ba295a04 (MVP-17.5 integrado). Sem mudança remota de banco, configuração ou deploy manual.

## Experiência

- Cardápio → Categorias: lista em ordem pública, edição, arraste pelo puxador no computador e no celular, botões de subir/descer e seleção múltipla.
- Cardápio → Organizar: categorias, produtos (tradicionais, pizzas e combos) e biblioteca de complementos; filtros, ações em lote e arquivo com restauração. Reordenar exige lista completa e sem filtro de busca, para evitar alterar itens invisíveis.
- Cardápio → Combos: acesso direto ao editor de combos existente, sem recriar os dados ou esconder o recurso por categoria. Atalhos no Gestor Android e após importação.
- A movimentação entre categorias é oferecida para produtos tradicionais e combos. Pizzas mantêm o editor especializado. Reordenação de grupos e opções da biblioteca não sobrescreve ajustes individuais de produtos.
- Arquivar categoria oculta seus itens sem arquivá-los em cascata; restaurar categoria mantém os estados existentes. Produtos restaurados ficam em rascunho/pausados conforme tipo, sem publicar automaticamente. As ações em lote têm resultado individual; falha parcial não é anunciada como sucesso total.
- A vitrine pública usa a posição compartilhada de produtos, pizzas e combos dentro da categoria, sem alterar a precificação e as regras de venda.

## Dados e segurança

Migration #90: 20261226120000_mvp17_6_catalog_organization.sql. Acrescenta RPCs de leitura, restauração e reordenação com isolamento por tenant, permissões restritas a service_role e validações de escopo. Reordenação usa a permutação completa com bloqueio e verificação da versão implícita da lista, rejeitando operação concorrente obsoleta. As operações normais de publicação, pausa e arquivamento reutilizam os serviços de catálogo. O controlador aplica guards e permissões específicas. Não altera históricos de pedidos e versões comerciais.

## Homologação

1. Criar três categorias e reordená-las no computador e no navegador do celular; verificar persistência após recarregar e no cardápio público.
2. Reordenar produtos tradicionais, pizza e combo na mesma categoria; verificar disposição real da vitrine.
3. Usar setas por teclado e testar largura de 320–390 px sem overflow horizontal.
4. Selecionar múltiplos itens, arquivar e restaurar; confirmar resultados individuais, ausência de publicação inesperada e preservação dos itens da categoria arquivada.
5. Mover produtos/combos entre categorias; validar restrições de pizzas e permissões de funcionário.
6. Abrir Combos diretamente e editar um combo existente; testar importação e atalhos pós-importação.
7. Validar biblioteca de complementos e preservação de regras individuais do MVP-17.4.
8. Testar alteração simultânea e troca de loja/tenant; nenhuma alteração cruzada.
9. Verificar operação no app Android físico após gerar APK, com suporte a toque e rolagem.
10. Validar checkout, cálculo, PDV e pedidos preexistentes.

## Gates

CI inclui testes offline, ensaio PostgreSQL descartável e Playwright desktop/mobile. A execução local deste candidato usa espelho textual verificado do GitHub; assets binários não espelhados são preservados na árvore original no commit remoto. Ensaio SQL e E2E dependem de Docker e Chromium disponíveis na CI. Não aplicar migration DEV/PROD, integrar a main ou promover frontends sem gates independentes e autorização. Backup lógico e restauração antes de aplicar a migration; pós-check de sincronização, ACL e RLS. Deploy coordenado de API, Gestor Web e Storefront; APK Android após homologação.

## Correção da CI — PR #124

No commit 362543501c6108f6245981ca903027665da987de, os builds Android do Gestor e Entregador passaram, assim como os testes offline da etapa build-and-test. O primeiro ensaio PostgreSQL falhou ao interpretar `position` como palavra-chave em `RETURNS TABLE` da migration #90. A correção delimita o identificador, mantendo a propriedade JSON `position`, e ajusta a fixture de nomes de categorias às constraints reais. O teste de organização também passa a exercitar listagem e ordenação de produtos, leitura de grupos e opções. Testes API direcionados 6/6, sintaxe JavaScript e verificação documental aprovados localmente; o ensaio PostgreSQL depende da CI (Docker indisponível neste executor). Sem aplicação remota.

## Segunda correção da CI — PR #124

No commit 7e1aaa0970bece92bfaf27122511f848799d5b24, os dois builds Android, a instalação de 90 migrations e o ensaio dedicado à organização foram aprovados na CI. A regressão subsequente ocorreu no E2E do Gestor Android conectado à API e PostgreSQL descartáveis: o seletor de edição ainda procurava o antigo cartão `.section-card`, substituído pela lista de organização. O teste agora verifica a resposta real de organização, escopo tenant/loja e permissão de edição, seleciona a linha pelo ID e preserva as verificações de alteração persistida, RBAC e isolamento. As fixtures de navegação e o teste conectado Web foram alinhados à nova interface (lista completa, busca e modal). Gestor Web e Android aguardam o carregamento dos dados de edição antes de oferecer os botões de categoria, evitando corrida entre a lista e a consulta de metadados. O teste conectado a banco remoto não foi executado; o novo E2E isolado depende da CI.

## Sincronização com a main — PR #124

O commit 8434fab83a895e3577e591cbf9db3026fcb3fd34 concluiu os três workflows com sucesso (CI completa #51910277435, Android Gestor #51910277403 e Android Entregador #51910277416), incluindo ensaio PostgreSQL #90 e E2E de ordenação/arquivamento. A main avançou para 3e441271e8292cf2a840bc23de64e5d73e13849d (edição assistida direta: importador de cardápio e complementos). A sincronização preserva as duas implementações; os atalhos de organização permanecem restritos a sessões normais de lojista, sem ampliar o gateway assistido. Testes explícitos rejeitam leitura, reordenação e ações em lote pelos gateways direto e consentido; 15/15 testes direcionados de API, inventário de rotas e catálogo aprovados. A nova árvore conjunta requer CI própria antes de integração. Sem aplicação remota da migration #90 ou deploy manual.


## Ajuste após homologação DEV — organização dentro de Produtos

O usuário homologou o ambiente DEV com migration #90 (90/90, conforme relatório de aplicação), mas a organização ficava em tela separada. Mantém-se o menu Categorias existente. Na tela Produtos do Gestor Web e no catálogo do aplicativo, o comando **Ordenar categorias** abre, sem navegação, a lista completa com arraste por mouse/toque e alternativa de setas. A ordem é persistida pelo RPC já existente e a lista normal é atualizada. O modo **Selecionar produtos** acrescenta caixas de seleção às linhas existentes, inclusive pizzas e combos, preservando os editores e filtros. Permite selecionar a página atual, itens individuais ou todos os itens elegíveis de uma categoria, inclusive de outras páginas e fora da busca (arquivados somente no filtro de arquivados ou seleção individual; o menu dedicado de Combos limita a seleção em categoria a combos). Ações de pausa, ativação/publicação, arquivo e restauração exibem o número exato de itens elegíveis, pedem confirmação e informam resultados individuais. Escopo tenant/loja e revisão esperada são preservados; listas parciais de mais de 1.000 itens não são tratadas como categoria inteira. O menu Categorias não muda. Sem migration adicional; a API e as funções de segurança existentes não foram alteradas.

Validação: builds do pacote UI, Gestor Web e Gestor Mobile locais. O E2E da PR #124 foi ampliado para verificar arraste no próprio menu Produtos, seleção individual e por página/categoria (incluindo item fora da página), ações em estados mistos, confirmação, atualização e layout responsivo. Executar na CI com Chromium; o executor local não dispõe do binário Chromium funcional. Revalidar CI e homologar antes do merge; nenhuma mudança em PROD.

## Ajuste responsivo de Produtos

Em telas estreitas, o Gestor Web prioriza Novo produto, Ordenar, Selecionar e Mais (sabores, importação e nova categoria), com busca e filtros recolhíveis, títulos de categoria completos e controles de toque de 44 px. O aplicativo compacta as ações e filtros, permite quebra do conteúdo dos cartões e mantém a seleção e ações em lote. Sem alterações na tela Categorias, nas permissões, na API ou no banco. Build UI e Gestor Mobile e 78 testes mobile aprovados localmente; E2E Web ampliado para 320 e 390 px e sujeito à CI com Chromium.

## Correção do erro de renderização em Produtos e Combos

Após o ajuste responsivo, a CI #51973956837 falhou no ensaio de navegação com `Slot failed to slot onto its children`, o mesmo problema reportado no Preview pelo usuário. O Button compartilhado com `asChild` encaminhava dois filhos (condicional do indicador de carregamento e Link) ao Slot. A falha foi reproduzida localmente com renderização React. O link desktop de importação passa a usar Link diretamente, com o mesmo estilo, sem alterar o componente compartilhado nem as permissões. O link mobile e as ações de organização permanecem intactos. Novo E2E verifica a abertura de Produtos e Combos, link de importação e ausência de exceções em 1280, 390 e 320 px. O navegador local está indisponível, portanto a execução E2E depende da CI. Sem alterações de API, banco ou PROD.

## Refinamento do cabeçalho mobile do Gestor Web

Seletores de contexto ficam ao lado da navegação, com respiro antes do status operacional, notificações, tema e conta. Em múltiplas empresas os dois seletores são empilhados apenas em telas estreitas, preservando as ações e os IDs de controle. Desktop mantém disposição original. O E2E das rotas Produtos e Combos verifica proximidade ao menu, distância do status e visibilidade da conta em 320/390 px. Sem alteração de API, banco ou permissões.

# MVP-17.1 — Homologação do catálogo e experiência comercial

## Estado e limites da entrega

Baseline confirmada: `origin/main@4a05e9850d644acdc7bd32f46810e8d36f64da5f`, PR #60 integrada. Conforme o registro de homologação fornecido pelo responsável, o MVP-17 está publicado integralmente no DEV, com 56/56 migrations e homologação humana parcial de **14/28**. Esse estado prevalece sobre os registros históricos anteriores que ainda descrevem 55/55 ou gates do MVP-17 pendentes.

O MVP-17.1 é uma entrega complementar local na worktree `C:\Projetos\Sistema-SaaS-MVP17D1`, branch `fix/mvp17d1-catalog-ux-and-regressions`. A migration **#57** é exclusivamente local. Publicação, aplicação remota e homologação humana final continuam pendentes. O checkout principal, a worktree do MVP-17, a PR #20 e as 56 migrations anteriores foram preservados.

Nenhum merge, migration remota, deploy manual, configuração Vercel, flag, segredo, dado real de homologação ou operação financeira é autorizado por esta entrega. Permanecem `APP_ENV=dev`, `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false` e `FINANCE_LEDGER_POSTING_ENABLED=false` nos ambientes remotos.

## Diagnóstico e soluções

| Frente | Diagnóstico | Implementação |
| --- | --- | --- |
| Listagem administrativa | A redefinição da RPC no MVP-17 retirou categoria, preços e disponibilidade | #57 restaura o enriquecimento da página com a semântica anterior, filtro de produtos simples, ordenação, isolamento e grants preservados |
| Preços inválidos | Campos ausentes chegavam à formatação monetária | A apresentação distingue ausência, valor inválido e zero; contratos incompletos mostram disponibilidade não informada |
| Combo | A criação manual do rascunho bloqueava as demais etapas | Modal com Informações, Itens do combo, Preço e Revisão e publicação; estado local até a prévia/persistência necessária |
| Itens do combo | Grupos fixos e escolhas eram apresentados em termos técnicos | Busca paginada por produto, foto da seleção, tamanho ou opção, quantidade e escolhas; itens fixos e grupos de escolha podem coexistir |
| Complementos | Inclusão integral podia ser confundida com a franquia gratuita | Regra normal preserva gratuidade e adicionais pagos; inclusão integral cobre todos os complementos permitidos, mantendo limites |
| Personalização | Componentes repetidos eram difíceis de distinguir em mobile | Cartões expansíveis por unidade com contador e indicação de escolhas obrigatórias pendentes no cabeçalho |
| Preço único | O lojista precisava cadastrar um nome de tamanho artificial | `sales_mode` explícito; preço único cria/mantém internamente uma opção sem exigir nome; opções existentes não são inferidas nem renomeadas |
| Duplicação | Produtos semelhantes exigiam repetir toda configuração | Ação na listagem abre a cópia diretamente no modal; transação e chave de tentativa durável; cópia sempre em rascunho |
| Unidade única | Disponibilidade inicial exigia configuração redundante | Trigger somente de INSERT conta todas as unidades ativas do tenant; novos produtos, variantes, combos e vitrines recebem a única unidade real |
| Vitrines | `object-fit: cover` cortava imagens | `contain` mantém a foto inteira na área consistente e responsiva do tema existente |
| Preço público | Etiqueta “a partir de” era aplicada de modo inconsistente | Resumo SQL em lote considera opções vendáveis, preço da loja e complementos obrigatórios; vitrines e categorias usam `priceFrom` consistente |

## Decisões técnicas

### RPC administrativa e preços públicos

`catalog_search_products` mantém sua assinatura e execução invoker com `search_path=''`. A consulta administrativa conserva a semântica original: preço de variantes ativas, mesmo quando uma delas está indisponível na loja; `available_in_store` informa disponibilidade configurada, sem prometer vendabilidade de categoria/status/agendamento. O cardápio público usa somente opções vendáveis e inclui o custo mínimo de complementos obrigatórios. Essa diferença é intencional.

O mínimo do combo continua sendo calculado por `combo_storefront_summary`, usando as publicações e o motor existente. A extensão de faixa máxima considera preços da unidade, capacidade de escolhas, limites por item, gratuidade das opções mais baratas e os quatro modos comerciais. Desconto de 100% sem complementos pagos não é tratado como preço variável. Adicionais puramente opcionais não aumentam o mínimo nem determinam a variabilidade anunciada. O máximo comercial usa somente a quantidade obrigatória de complementos, inclusive suas escolhas de valores diferentes. A quantidade comercial de componentes permitida continua sendo considerada.

A cotação mantém os totais e o hash imutável do motor existente. A resposta adiciona `commercialComparison`, derivada exclusivamente dos valores já calculados pelo motor: a referência avulsa inclui os mesmos adicionais pagos e os valores cobertos pelo combo. Por exemplo, R$ 40 em produtos + R$ 5 em premium avulso = R$ 45 de referência; o combo de R$ 30 + R$ 5 em premium custa R$ 35 e economiza R$ 10. Essa comparação não reimplementa a precificação nem altera os snapshots. A economia é vinculada à composição efetivamente avaliada; a revisão não anuncia economia para uma composição variável sem identificar uma referência válida. Uma oferta de variante diferente da opção de menor preço não é apresentada como desconto sobre o preço inicial da vitrine.

### Rascunho, publicação e prévia do combo

As primeiras etapas ficam em memória. A criação necessária à prévia utiliza `catalog_create_combo_once` e `requestId`, com lock transacional e unicidade por tenant. Cliques concorrentes são bloqueados também no modal. Revisão CAS permanece obrigatória em `save_combo_draft` e `publish_combo`.

`catalog_preview_combo` publica temporariamente dentro de uma subtransação, consulta o resumo autoritativo e força rollback interno de publicação, auditoria e alterações temporárias. Assim, a prévia usa as mesmas validações e os mesmos preços do motor de venda sem deixar uma publicação ativa. A suíte compara a linha da definição antes/depois e a quantidade de publicações persistidas.

Salvar a composição não substitui a publicação anterior. As alterações que já tinham efeito imediato — metadados, imagem, preço base, agendamento e disponibilidade — continuam com esse comportamento, explicado na revisão. Publicar cria a nova versão imutável. Alterações locais invalidam a prévia anterior, que pode ser atualizada explicitamente; os campos ficam bloqueados durante a gravação. Falhas preservam os dados preenchidos; troca de empresa/unidade invalida operações e requisições de escrita usam contexto explícito.

### Preço único e transições

Todos os produtos existentes recebem `sales_mode='options'`; nenhuma opção comercial existente é automaticamente escondida. O modo único é uma decisão explícita. A conversão exige confirmação e CAS do produto e da opção cujo preço será alterado; não altera o ID, nome, SKU, receita ou vínculos da opção existente. Mais de uma opção, incluindo inativas, impede a conversão para preço único. Nenhuma opção é excluída para forçar a conversão.

Ao voltar para opções, a estrutura atual permanece e pode ser editada. Um guard no banco impede adicionar outra opção a um produto ainda em modo único; o atalho correspondente fica oculto na listagem, exigindo transição explícita no editor. O estado de preço pendente é separado das alterações de nome/descrição: salvar o preço libera a publicação sem descartar outros campos não salvos. O storefront esconde o seletor e o nome da opção somente quando o modo persistido é explicitamente único. Checkout, PDV, estoque, fichas e integrações continuam recebendo os mesmos IDs de variantes.

### Duplicação e imagem

Requer criação, gerenciamento de complementos, gerenciamento comercial e escopo global do tenant. Associações de complementos são copiadas por referência, com ordenação; etiquetas são preservadas. Somente disponibilidade/override da unidade ativa autorizada é copiado. Não são copiados SKU, código interno, pedidos, auditoria original, estoque, receitas, marketplaces, atribuições, vitrines manuais ou recomendações específicas.

A imagem privada é baixada no backend e enviada a um novo caminho sob o novo produto pelo fluxo de staging existente. Download ou upload malsucedido não cria um produto parcial. A fila durável de limpeza cobre falha SQL, término do processo e corrida entre tentativas; a limpeza verifica referências antes de remover objetos. O caminho da imagem original nunca é reutilizado. O SQL final copia todos os dados comerciais e grava a auditoria em uma transação. Repetir `requestId` devolve a mesma cópia; usar a tentativa para outra origem gera conflito.

### Tenant com uma unidade

`creation-context` consulta todas as unidades ativas do tenant, e não a lista acessível ao funcionário. A configuração automática ocorre apenas na inserção; uma pausa existente nunca é reativada. Overrides continuam disponíveis por expansão progressiva. Multi-loja mantém configuração independente. A Central de Conversão mantém sua organização e aparência; seu fluxo existente já define a unidade ativa como disponibilidade inicial. Criar uma nova loja não publica o catálogo nela.

## Migration #57

- Arquivo: `supabase/migrations/20261204083356_mvp17d1_catalog_ux.sql`.
- Tamanho canônico LF: **29.372 bytes**.
- SHA-256: `c0a5bd0dbb486c79072f1c28fd89f77628545217df5849ca18f073938006291e`.
- Migration #56 conferida contra o blob de `origin/main`: conteúdo preservado, **147.574 bytes LF**, SHA-256 `741b644d9403ac8d8c8f71b439fef38c71cf5ba8667aa82b6877f50e447b540e`.
- Nenhuma das 56 migrations anteriores foi editada. A migration #57 **não foi aplicada remotamente**.

## Validações e evidências

Registro final da execução local em 04/12/2026:

- `pnpm.cmd install --frozen-lockfile`: aprovado.
- `pnpm.cmd -r run build`: aprovado após correção dos tipos dos componentes alterados.
- `pnpm.cmd test`: aprovado, exit 0; API **453/453**, contratos **103/103**, utils **8/8**, permissões **13/13**, print-agent **4/4** e scripts raiz **18/18**, com rede remota bloqueada na suíte offline.
- PostgreSQL 17.11 Docker: instalação limpa 0→57 e auditoria sem novos achados; upgrade 56→57 com pedidos legados, RPC, RLS/grants, preço único, duplicação e disponibilidade inicial aprovado.
- Suítes MVP-17 fase 3 e fase 4: aprovadas, incluindo estoque/reversão, cupons, fidelidade, replays, atribuição e métricas.
- Playwright: aprovado, exit 0; criação, edição CAS e publicação de preço único, unidade única real e multi-loja, duplicação, saída cancelada sem perda de dados, cliques repetidos sem duplicação, quatro etapas de combo, Combo Casal com escolhas independentes e premium separado, três copos, duas composições no carrinho, checkout e acompanhamento. **2 pedidos confirmados, 2 itens atribuídos**, paridade de preços para **5 itens** entre vitrines/categorias, **6 combinações de imagem** em **2 temas**, desktop e mobile.
- `node scripts/check-env-docs.cjs`: `ENV_DOCS_CHECK_PASS`; `git diff --check`: exit 0. Nenhuma variável ou dependência nova.

Evidências visuais sanitizadas com dados locais de teste: [produto desktop](evidence/mvp17d1/product-desktop.png), [produto mobile](evidence/mvp17d1/product-mobile.png), [Combo Casal](evidence/mvp17d1/combo-casal.png) e [componentes independentes](evidence/mvp17d1/combo-mobile.png).

Scripts principais: `scripts/mvp17-catalog-pg-test.cjs`, `scripts/mvp17d1-pg-cases.cjs`, `scripts/mvp17-e2e.cjs`, `scripts/db-security-audit.cjs` e testes `catalog-ux.test.ts`. Asserções operacionais anteriores foram mantidas; apenas as interações do editor foram adaptadas ao novo fluxo.

## Revisão corretiva da Draft PR #61

O artefato 15872146320 da CI 47391114315 foi baixado antes das alterações: fase setup, carga SQL da fixture. A reprodução local identificou catalog_store_variants_pkey: o INSERT das variantes passou a criar disponibilidade automaticamente e o INSERT posterior da fixture repetia as mesmas chaves. O seed agora faz upsert de disponibilidade nessas chaves, preservando a asserção de vendabilidade. O diagnóstico sanitizado registra nome de constraint e serviço/código de prontidão sem mensagens SQL ou credenciais.

A tentativa anterior de inicialização deixou apenas uma localização em waitReady, sem serviço ou porta no artefato; não é possível atribuí-la retrospectivamente a um serviço com segurança. Na execução atual após o build obrigatório, todos os serviços iniciaram e API/health e cardápio retornaram 200. Não havia containers residuais GoTrue; containers de outras tarefas foram preservados. Não houve aumento de timeout. A execução alcançou a anonimização e localizou ainda um refresh GET /api/consumer/portal/me retornando 404 após exclusão confirmada; apenas esse retorno esperado, nessa fase e após POST de exclusão bem-sucedido, é reconhecido pelo harness. Outras respostas/erros continuam diagnosticados e erros JavaScript/5xx continuam reprovando. As verificações de conta removida, identidade bloqueada, recuperação e histórico são mantidas.

Para sum_discount_fixed, catalog_fixed_discount_min usa programação dinâmica esparsa por contagem no grupo e subtotal elegível limitado ao desconto. Para o mesmo estado mantém a composição válida de menor custo; acima do desconto o custo futuro é linear. Preserva os totais originais da composição escolhida para referência e economia. O piso zero é aplicado uma vez ao subtotal do combo inteiro, antes dos complementos. O motor resolve_combo_sale e os snapshots persistidos não foram alterados.

O processamento tem orçamento explícito de 100.000 transições por resumo. Se esse orçamento for excedido, o resumo desse combo é omitido: nunca publica uma aproximação ou limite inferior inalcançável. Esse limite é um risco residual para configurações extremas, a homologar antes da promoção; não afeta a cotação autoritativa de uma composição enviada.

Regressões novas comparam o resumo com cotações reais das composições A (1000 + 500 obrigatório) e B (2000 + 0): descontos 500, 1000, 1500, 2000 e 2500; em 2000 o mínimo correto é zero pela composição B. Em 1500 ambas custam 500 e a etiqueta é fixa. Incluem dois grupos independentes e piso global, premium opcional, obrigatório com valores distintos, capacidade opcional além do mínimo, variantes iguais/diferentes e combo fixo com premium: resumo 3000 fixo, cotação com premium 4000.

A função compartilhada catalogPriceLabel diferencia true, false e null/undefined; informações ausentes usam “A partir de” sobre um mínimo válido. Preços ausentes/inválidos exibem indisponibilidade, nunca zero/NaN. Vitrines, produtos e combos usam essa mesma função. Oito testes de utils passaram; o E2E Storefront com fixture da API anterior, sem priceFrom, aprovou a etiqueta conservadora.

Validações corretivas já concluídas: instalação de dependências congelada, build completo, pnpm test (utils 8), upgrade 56→57 com novas regressões de preço, instalação limpa 0→57 e auditoria sem novos achados, ENV_DOCS_CHECK_PASS, Branding, Checkout Matrix e Storefront legado. GoTrue final (57 migrations, 2 pedidos preservados), MVP-17 (2 pedidos, 2 itens atribuídos, paridade 5 itens) e fases 3/4 também aprovados, todos com exit 0. Evidências visuais locais foram atualizadas e inspecionadas. A nova execução remota da CI será vinculada na mesma Draft PR #61 após o único push corretivo; o HEAD completo e a URL da execução são registrados no relatório de entrega da PR, evitando autorreferência do SHA no próprio commit.

Registro remoto da revisão: [Draft PR #61](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/61), com HEAD e link exato da nova CI na descrição; [execuções da branch](https://github.com/emersoonlopes93/sistema-saas-delivery/actions?query=branch%3Afix%2Fmvp17d1-catalog-ux-and-regressions). Nenhuma reexecução da CI anterior foi disparada. Artefatos temporários locais não integram o commit.

## Roteiro de homologação humana

1. Conferir produto disponível, indisponível, sem preço e gratuito: categoria e disponibilidade corretas; nunca NaN.
2. Criar produto com preço único apenas preenchendo o preço. Publicar e confirmar ausência de seletor desnecessário.
3. Criar tamanhos/opções 330 ml e 500 ml; conferir SKU, ativação e disponibilidade independente.
4. Abrir produto antigo com uma opção 330 ml: o nome deve continuar visível. Confirmar transição explícita e preservação de vínculos.
5. Duplicar produto com duas opções, imagem e complementos; editar a cópia e remover sua imagem sem afetar a origem. Conferir estado de rascunho.
6. Criar combo fixo no modal com quatro etapas e sem botão obrigatório “Criar rascunho”. Misturar itens fixos e escolhas.
7. Conferir os quatro modos de preço, desconto de 100%, descontos em reais e acréscimos. A prévia não deve publicar o combo.
8. Combo Casal: copo 1 com Banana, Granola e Leite em pó; copo 2 com Morango e Paçoca. Até quatro gratuitos por copo; premium pago em grupo próprio.
9. Repetir com três copos e tamanhos diferentes permitidos. Recolher/expandir cartões sem perder escolhas e conferir erros no cabeçalho.
10. Adicionar duas composições do mesmo combo: devem permanecer separadas em carrinho, checkout, pedido, acompanhamento, histórico e recompra.
11. Conferir gestor, KDS, impressão e estoque/reversão com snapshots de cada componente. Homologação física de impressão depende de equipamento/insumo.
12. Tenant realmente com uma unidade: disponibilidade inicial automática; pausar e reabrir sem reativação. Multi-loja: conferir seleção e overrides independentes.
13. Vitrines com foto vertical, horizontal, quadrada, combo e ausência de foto: conteúdo inteiro, sem distorção, nos dois temas e em mobile.
14. Conferir paridade de preço inicial entre categorias e vitrines, inclusive complementos obrigatórios pagos e opções com preços iguais.
15. Sair com alterações não salvas, clicar repetidamente em salvar/publicar, simular falha e trocar unidade A→B→A durante uma operação.

## Promoção e riscos residuais

A aplicação/API nova depende da migration #57. Promover de forma coordenada após revisão/CI verde e autorizações independentes de merge, banco e deploy. Antes da aplicação remota, fazer backup lógico, testar restauração e executar `scripts/migration-gate.cjs`. Não aplicar somente os frontends e esperar que a RPC antiga passe a entregar os novos campos.

Uma gravação do editor de combo envolve endpoints existentes distintos. Cada operação mantém suas garantias locais; uma falha intermediária deixa um rascunho recuperável e não publica composição incompleta. A criação do rascunho e a duplicação são idempotentes no banco; publicação mantém CAS.

## Evoluções futuras, fora desta implementação

**Produtos configuráveis e pizzas fracionadas:** sabores por tamanho, limites de frações, política de preço pelo sabor mais caro/mais barato/proporcional/fixo, bordas, massas e adicionais; integração futura com combos, fichas técnicas, estoque, KDS e impressão.

**IA para conversão comercial:** sugestões de upsell/cross-sell, análise de conversões e oportunidades, vitrines e campanhas; aprovação do lojista antes de qualquer ação automatizada. Numeração e escopo serão planejados separadamente.

---

## MVP-17.1.1 — Refinamento profissional de UX do catálogo (`fix/mvp17d1.1-catalog-ux-polish`)

Após a publicação do MVP-17.1 (`main@77515bfd1114cd09e713eb3298ea3be757d3f991`, Migration `#57` `57/57` no DEV, Dokploy `AKT_26v0LdQfGV6voYosW`), a homologação humana aprovou **34/34** verificações funcionais (Produtos e categorias `9/9`, Editor de combos `8/8`, Vitrines e cardápio `7/7`, Central de Conversão `4/4`, Fluxo operacional `6/6`) e apontou três problemas pontuais de UX corrigidos nesta entrega sem necessidade de alterações de backend ou nova migration:

1. **Cadastro de produto sem obrigatoriedade de salvar rascunho prévio (`product-editor.tsx`, `product-editor-modal.tsx`, `section-basics.tsx`, `sales-mode-fields.tsx`, `section-variants.tsx`, `section-review.tsx`, `catalog-view.tsx`):**
   - **Causa concreta:** `handleGoToStep` exigia `ensureProductPersisted()` ao sair de Básicos; `SalesModeFields` desabilitava `Salvar preço` sem `productId`; `SectionBasics` descartava o `File` de imagem antes da persistência; o fluxo principal separava `Salvar rascunho` e `Publicar` com bloqueio por `isDirty`.
   - **Solução:** estado local consistente durante toda a criação (`pendingImageFile`, `localSalesMode`, `localSinglePrice`, variantes, complementos e disponibilidade), navegação livre entre as 5 etapas e fluxo principal `Cancelar` / `Salvar produto` (com escolha explícita entre `Publicar no cardápio (Ativo)` e `Manter como rascunho`, além da opção secundária `Salvar como rascunho`). Persistência idempotente via `clientDraftIdRef` (sem duplicação em retry), preservando dados em caso de falha e fechando o modal com aviso de sucesso e preservação de busca/filtros ao concluir.
2. **Redesign da etapa Itens do combo + Combobox pesquisável (`product-combobox.tsx`, `combo-editor-modal.tsx`):**
   - **Causa concreta:** `RemoteSelector` em coluna estreita `sm:col-span-3` exibia input de busca separado do `<select>`, paginação sempre visível, checkbox comprimido em `sm:col-span-2` e opção artificial `Padrão` para produtos de preço único.
   - **Solução:** novo componente `ProductCombobox` com busca server-side com debounce (`200ms`), paginação interna (`limit=20`), miniatura de imagem, informações comerciais, preservação da seleção fora da página atual, navegação por teclado (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`) e portal dentro de `[role="dialog"]` sem clipping nem bloqueio de eventos pelo Radix Dialog. Cada item é exibido em card compacto (cabeçalho + remover, linha 1 `ProductCombobox`, linha 2 tamanho/opção ocultando `Padrão` quando preço único + qtd/limite + acréscimo, linha 3 checkbox de complementos em largura total).
3. **Fechamento automático do modal após publicar combo (`combo-editor-modal.tsx`, `combos/page.tsx`):**
   - **Causa concreta:** `saveWizard(true)` mantinha `setTab('publish')` e nunca invocava `onOpenChange(false)`.
   - **Solução:** após confirmação efetiva de `/catalog/combos/:id/publish`, limpa o estado interno, atualiza a listagem exibindo feedback de sucesso e fecha o modal; falhas e conflitos de revisão mantêm o modal aberto com os dados preservados.

### Evidências visuais e testes (MVP-17.1.1)

- Capturas em desktop (`1440×900`) e mobile (`390×844` / `360×800`), temas claro e escuro:
  - [product-create-desktop-light.png](evidence/mvp17d1_1/product-create-desktop-light.png)
  - [product-create-mobile-390-dark.png](evidence/mvp17d1_1/product-create-mobile-390-dark.png)
  - [combo-items-desktop-light.png](evidence/mvp17d1_1/combo-items-desktop-light.png)
  - [combo-items-desktop-dark.png](evidence/mvp17d1_1/combo-items-desktop-dark.png)
  - [combo-items-mobile-390-light.png](evidence/mvp17d1_1/combo-items-mobile-390-light.png)
  - [combo-items-mobile-360-dark.png](evidence/mvp17d1_1/combo-items-mobile-360-dark.png)
- Alterações restritas ao frontend (`apps/merchant-web`); **nenhuma alteração de backend nem migration necessária** (DEV permanece sincronizado em `57/57`).

### Correções da revisão independente da PR #62 (P1.1, P1.2, P1.3 e P2)

- **P1.1 — Recuperação segura de persistência parcial (`product-persistence.ts`, `product-editor.tsx`):** orquestrador dedicado (`persistProduct` / `PersistProgress`) registra progresso confirmado por etapa (`productId`, `basicsFingerprint`, `variantIdMap`, `variantFingerprints`, `groupsAssociated`, `availabilityApplied`, `imageBlob`), reconcilia respostas perdidas após persistência via leituras autoritativas (produto por ID estável, `inFlightVariant` por diferença antes/depois de IDs sem heurística insegura por nome, falha fechada em estado ambíguo bloqueando novas gravações até recarga), impede publicação incompleta antes de todas as dependências e bloqueia salvamentos concorrentes.
- **P1.2 — Separação da hidratação inicial (`product-editor.tsx`):** `loadInitialData` passa a depender exclusivamente de `initialProductId` com guarda de cancelamento e época (`hydrationEpochRef` + `userEditedRef`), impedindo que a transição de `currentProductId` após o primeiro `POST` dispare re-hidratação ou que respostas atrasadas sobrescrevam variantes, imagem, complementos ou disponibilidade locais.
- **P1.3 — Status comercial e revisões separadas por entidade (`product-persistence.ts`, `product-editor.tsx`, `section-review.tsx`):** `productRevision` (`catalog_products.updated_at`) é mantida estritamente separada de `variantRevisions` (`catalog_variants.updated_at`), rejeições definitivas (`4xx`/`409` CAS) não são mascaradas como resposta perdida, produtos `active` podem voltar explicitamente a `draft`, e produtos `inactive` ou em edição assistida preservam seu status sem alteração implícita.
- **P2 — Retry e guarda de teclado no `ProductCombobox` (`product-combobox.tsx`):** botão *Tentar novamente* aciona `retryTick` para refazer a busca com o mesmo `search` e `offset` preservados, e seleção via `Enter` é bloqueada enquanto `loading` ou `error` estiverem ativos.
- **Regressões adicionadas e executadas:** `14/14` casos em `product-persistence.test.ts` (falha na 2ª variante + retry com ID promovido sem duplicar, resposta perdida, estado ambíguo fechado, falha após criação, preço único, status `active`/`draft`/`inactive`, CAS separado por entidade, concorrência, upload de imagem) e suíte E2E `node scripts/mvp17-e2e.cjs` em PostgreSQL 17.11 descartável + Playwright (falha 500 + resposta perdida 502 na 2ª variante com exatas 2 linhas em `catalog_variants`, hidratação atrasada, transição `active -> draft`, preservação de `inactive`, `ProductCombobox` após HTTP 500 e publicação de combo).

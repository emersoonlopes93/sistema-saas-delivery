# MVP-21B — Mobile First: Redesign, Catálogo Completo, Pedidos Multicanal e Configurações

> **16/12/2026 — MVP-21B.1 (Encerramento definitivo):** Homologação humana confirmada pelo proprietário em **80/80** itens aprovados (**C09** e **C10** aprovados) e **3/3** correções de UX aprovadas, com zero falhas ou pendências funcionais. Refinamento consolidado na branch `fix/mvp21b1-mobile-ux-polish` sobre `main@e31e6fcda21ccd32ae1095e9cc1c9aca93d5d613` (DEV `70/70`, MVP-18E preservado incluindo `f905b62dcb7cca63750fd1c01dab524d96ace7a4`).
> - **Commit do código/APK homologado:** `0787a6304783d602991ce50701a77f49e403f632`
> - **APK DEV homologado:** `C:\Projetos\Sistema-SaaS-MVP21B1\apps\merchant-mobile\android\app\build\outputs\apk\dev\debug\app-dev-debug.apk` (`6.541.889` bytes, SHA-256 `406B47056A0C96831F32518C9DBF0CF0112AD4D16D6D7847A626C1F71BC39367`)
> - **Correções UX aprovadas (3/3):** (A) navegação inferior simétrica em 5 colunas com safe areas Android e tela **Mais** agrupada sem duplicação do Cardápio; (B) abertura direta de produto (`/catalog/products/:id`), combo (`/catalog/combos/:id`) e pizza (`/catalog/pizzas/:id`) com retorno à lista unificada preservando busca, filtros e rolagem; (C) Gestor de Pedidos em 4 abas (`Novos`, `Em andamento` mantendo `Pronto` de retirada, `Em entrega` restrita a `dispatched`, `Histórico` paginado) com cards compactos, ação contextual e paginação por cursor preservada (>30 ativos).
> - **Próximo incremento:** `MVP-14B — Impressão Bluetooth ESC/POS`.

> **14/12/2026 — fechamento residual:** branch sincronizada com `main@f4ee2f93644e7f638e9be2e607247dfae4dc6386`. Self-Hosted DEV permanece em `67/67`; as duas migrations MVP-21B são as únicas pendentes. Em PostgreSQL 17.11, a regressão constrói baseline explícita de 67 migrations (exclui exatamente as duas 21B), aplica cada uma uma vez e comprova upgrade `67→69` contra instalação limpa cronológica 69/69. O comparador cobre funções, triggers, constraints, índices, policies, ACLs, ownership e estrutura; pedido mínimo e RPC atômica também são exercitados após o upgrade. PR #75 permanece Draft; sem merge, migration remota, deploy ou ativação financeira.

> [!IMPORTANT]
> **Implementado na Draft PR #75, branch `feat/mvp21b-mobile-first-catalog-and-store-management`.**
> A [Draft PR #75](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/75) contém a implementação e as correções residuais agrupadas nesta revisão. Não houve merge, migration remota, deploy ou ativação financeira. Homologação física contra a API compatível permanece pendente.

- **Baseline atual:** `main` `f4ee2f93644e7f638e9be2e607247dfae4dc6386` (MVP-18D; CI pós-merge `49238342341`), PRs #71–#74 integradas; Self-Hosted DEV em 67/67.
- **Worktree:** `C:\Projetos\Sistema-SaaS-MVP21B` (árvore principal preservada intacta).

---

## 1. Bloco A — Inventário de Paridade
- Documento permanente criado e atualizado: [MATRIZ_PARIDADE_WEB_MOBILE.md](MATRIZ_PARIDADE_WEB_MOBILE.md).
- Cobre `apps/merchant-web`, `apps/merchant-mobile`, `apps/api`, `packages/contracts`, `packages/permissions`, `packages/ui`, Storage e recursos nativos, além da jornada completa do novo Owner e planejamento para o MVP-21C.

## 2. Bloco B — Redesign Profissional
- **Navegação principal:** barra inferior fixa (`Início | Pedidos | Cardápio | Vendas | Mais`) em celular/tablet retrato e rail lateral adaptativo em telas largas (`>= 1024px`).
- **Cabeçalho:** marca PedeHub, seletor rápido de unidade (`UnitSwitcher` em bottom sheet) e sino da Central de Alertas (`AlertBell`) com contador de não lidos.
- **Telas e design system (`src/ui/kit.tsx`, `src/ui/kit.css`, `src/shell-screens.tsx`, `src/style.css`):**
  - Login com alternância de visibilidade de senha, safe areas e suporte a teclado virtual.
  - Skeletons na carga inicial, barra discreta durante revalidação silenciosa (`DataState`), preservação de dados válidos em erros transitórios no mesmo contexto e limpeza imediata ao trocar empresa/unidade/identidade (`ContextEpoch`).
  - Temas claro, escuro e automático; alvos de toque `>= 44px`; zero overflow horizontal validado em `390x844`, `768x1024` e `844x390`.
  - Aba **Vendas** consumindo apenas dados reais autorizados de `GET /orders/dashboard` (sem PDV/caixa/relatórios fictícios e sem expor financeiro a papéis sem permissão).
  - Compatibilidade preservada com rotas antigas (`/orders/:id`, `/alerts`, `/account`, `/printing`) e deep-links de notificações nativas.

## 3. Bloco C — Catálogo Completo e Imagens
- **Catálogo base (`src/catalog/`):**
  - Visão unificada (`GET /catalog/unified`) com busca, filtros, paginação, ordenação e contadores por status.
  - Categorias (`GET /catalog/categories/overview`, `POST/PUT /catalog/categories`).
  - Produtos simples (`creation-context`, `POST/PUT /catalog/products`, `sales-mode`, `duplicate`, `readiness`, `publish`, pausa/reativação/arquivamento).
  - Variações e preços (`variants`, `POST /catalog/products/:id/price`), disponibilidade e preço por unidade (`CATALOG_STORE_COMMERCIAL_MANAGE` vs `CATALOG_COMMERCIAL_MANAGE`).
  - Grupos de complementos (`modifier-groups/overview`, opções, limites min/max/grátis, vínculo/desvínculo com aviso explícito de impacto quando compartilhado).
  - Etiquetas (`/catalog/labels`), Vitrines (`/catalog/showcases`) e Conversão (`/conversion`).
  - Compartilhamento de link público do cardápio via `/stores`.
- **Combos e Pizzas (`src/catalog-advanced/`):**
  - Combos (`GET/POST/PUT /catalog/combos`, `base-price`, `definition`, `schedule`, `store`, `preview`, `publish`, `status`, `duplicate`, imagem, tratamento de HTTP 409).
  - Pizzas e Biblioteca de Sabores (`/catalog/pizzas`, `/catalog/pizzas/flavors`, frações, regras de precificação, receita vinculada).
  - Matriz tamanho × sabor adaptativa: por tamanho ou por sabor em celular (`< 768px`), grade completa em tablet (`>= 768px`).
  - Preservação de estado de formulários durante revalidações silenciosas (`initializedForId` / `hydratedKeyRef`).
- **Infraestrutura HTTP & Imagens (`src/client.ts`, `src/request-headers.ts`, `src/ui/image-upload.tsx`):**
  - Suporte a `FormData` sem fixar `Content-Type: application/json`, permitindo `Idempotency-Key`, `X-Idempotency-Key` e `If-Match` sem sobrescrever `Authorization`, `x-tenant-id`, `x-store-id` ou `x-pedehub-client`.
  - Galeria e câmera com pré-visualização, otimização client-side (`fitWithin` até 1600px), validação prévia (PNG/JPEG/WebP até 5 MB) e envio multipart (`image`) mantendo validação autoritativa no servidor e sem permissões Android extras.

## 4. Bloco D — Gestor Unificado de Pedidos
- **Causa identificada no código:** o Mobile consultava `GET /orders?active=true&limit=30` (`created_at desc`) e agrupava por status no cliente; acima de 30 ativos, pedidos mais antigos (especialmente marketplaces aguardando aceite/preparo) saíam da janela da lista principal, embora abrissem pelo detalhe (`GET /orders/:id`). O banco restringe `operational_status` a 7 estados conhecidos.
- **Limitação:** o ambiente local não reproduziu a ocorrência real de produção/DEV; a janela de 30 é uma hipótese fundamentada no código, não causa real comprovada. Confirmar na homologação física.
- **Correção aplicada:**
  - API: parâmetro opcional retrocompatível `source` em `GET /orders` (`storefront|pos|ifood|99food|marketplace`), filtrado no servidor antes da paginação via `order-source-filter.ts`.
  - A revisão reproduziu uma omissão por deslocamento durante remoções concorrentes. A visão Ativos passou a usar cursor composto por `created_at` e `id`, com ordenação determinística e deduplicação. O endpoint anterior com `offset` continua compatível com o Merchant Web. O cursor evita que a remoção de itens anteriores desloque a próxima página; pedidos novos são incluídos na próxima atualização, pois a leitura entre chamadas não é snapshot transacional. Há limite de segurança de 10.000 itens com aviso. Testes cobrem remoção concorrente, timestamps iguais e mais de 500 ativos; o filtro combinado por origem e contexto foi validado em PostgreSQL 17.11 e PostgREST 14.18 descartáveis (`node scripts/mvp21b-orders-postgrest-test.cjs`). Homologação física permanece pendente.

## 5. Bloco E — Configurações Essenciais da Loja
- **Módulos em `src/settings/`:** empresa, unidades, horários, entrega, pagamentos manuais, identidade visual, link, QR Code e áreas. O QR usa `@saas/utils`; áreas mantêm SVG, `expectedVersion` e idempotência.
- **Pedido mínimo e preparo:** implementação local no contrato, API, Web, Mobile e checkout, com migration transacional local. Validações integradas e publicação coordenada permanecem pendentes.

## 6. Migrations e Dependências
- **Migrations locais:** pedido mínimo `20261211090100_mvp21b_storefront_minimum_order.sql` e RPC atômica de vínculos `20261211090200_mvp21b_atomic_conversion_rule_stores.sql`, ambas posteriores à MVP-18A na instalação limpa. O histórico remoto atual tem 67/67 (MVP-18A a 18D); o gate confirmou essas duas versões como as únicas pendentes e nenhuma versão não rastreada. Os ensaios PostgreSQL exercitaram a aplicação tanto antes quanto depois da MVP-18D. A promoção continua sujeita ao gate/autorização próprios.
- **RPC atomica revisada:** `set_conversion_rule_store_applicability` usa o mesmo lock pessimista da regra, valida tenant/unidade e mantém a alteração individual em uma única transação. O teste PostgreSQL 17.11 cobriu substituição global concorrente com alteração individual, edição concorrente da regra, arquivamento concorrente, rollback, cross-tenant e arrays inválidos. ACL sistêmica confirmou ausência de execução por `PUBLIC`, `anon` e `authenticated`.
- SHA-256 canônico LF do blob Git final da migration `20261211090100_mvp21b_storefront_minimum_order.sql`: `fbb818273b73c84b0784b576f1e0fad709a82d36c1e4eade056d895a9f8009ba` (1510 bytes).
- SHA-256 canônico LF do blob Git final da migration `20261211090200_mvp21b_atomic_conversion_rule_stores.sql`: `bfefa35602ebf09f0f7df25f5a59097f5dba8cb60bba1bb1df2a74c3ff6aac4f` (3471 bytes). A cópia local Windows está em CRLF: SHA-256 `a5633914bf018ff62f9ff40c4bf18da3e444fccaa2aa70fed547ddef02061e10` (3593 bytes); o hash canônico é o do blob Git LF.
- **Dependências adicionadas:** `@saas/utils` para QR Code; `jsqr` e `pngjs` para validação da imagem.
- As migrations foram validadas em instalação limpa cronológica 69/69 e no upgrade explícito 67→69, em PostgreSQL 17.11 descartável. O teste pós-upgrade exercita pedido mínimo e conversão atômica. A aplicação remota continua sujeita aos gates independentes.
- Em geometrias com anéis internos ou múltiplos polígonos, a edição administrativa preserva integralmente a forma; a edição geométrica fica indisponível no Mobile. Sem coordenadas da unidade na API, a criação exige confirmação explícita da localização.
- A chave de criação de área é conservada quando a mesma intenção é repetida. O ensaio HTTP/PostGIS isolado cobriu repetição concorrente, mudança de payload, conflito de versão, contexto e round-trip geométrico.
- **Atualização da regressão geográfica:** a falha antiga de login foi reproduzida e corrigida ao impedir reload automático do service worker em `/login`. A jornada local com Auth, guards, NestJS e PostGIS passou em dois cenários; geocodificação externa foi substituída por resposta sintética vazia e hosts externos permaneceram bloqueados.
- O QR renderizado no navegador foi decodificado e comparado à URL da unidade sintética. O ensaio Mobile com API/PostgreSQL locais verificou categoria, variante, disponibilidade, grupo de complementos e configurações de loja com reflexo na configuração do checkout.
- O sino de alertas usa `GET /notifications`, rota existente protegida por `ORDERS_VIEW`; a consulta anterior a `/notifications/operational-feed` resultava em HTTP 404.
- No ensaio descartável, o Mobile publicou produto, criou, editou e republicou combo e pizza, editou geometrias complexas e enviou e removeu imagem de produto e logo pela API e Storage sintético. As imagens foram decodificadas no navegador sob a CSP efetiva, com URL da origem DEV interceptada para armazenamento exclusivamente local; isso não substitui a verificação no aparelho e Storage DEV reais.
- Limites da evidência: a suíte integrada cobre famílias representativas e casos negativos de RBAC/entitlements, mas não substitui homologação física nem comprova o reflexo de cada mutação em todas as versões do Merchant Web e Storefront. A renderização de imagens foi verificada com Storage sintético sob CSP restritiva, não em dispositivo contra o Storage DEV.
- O ensaio geográfico em navegador passou em duas jornadas com Auth, guards e PostGIS locais, incluindo conflito e troca durante gravação. A causa do antigo bloqueio no login era a recarga automática na troca de controller do service worker; `/login` foi protegido. O geocodificador retorna resultado sintético vazio, sem acesso externo; a fixture geográfica não implementa os controladores de notificações, horário e dashboard, cujos `404` são explicitamente registrados e limitados no teste.
- Uma execução anterior identificou conflito de revisão no combo e hidratação de rascunho vazio na pizza após publicar. A atualização do cache e a hidratação foram corrigidas; a jornada imediata de edição e republicação passou no ensaio integrado posterior.
- A `main` atual (`f4ee2f9`) foi incorporada localmente por merge convencional; PR #75 continua Draft, aguardando revisão da combinação atual. Nenhuma migration ou publicação remota foi executada nesta revisão.
- A seleção administrativa de múltiplas unidades em regras de conversão foi adiada no Mobile. Os endpoints global e individual usam RPCs PostgreSQL transacionais com lock pessimista da regra, validação de unidade e rollback completo em falha; o controle individual da unidade permanece disponível no Mobile.
- O teste Mobile/API usa origens HTTPS sintéticas reservadas, CSP restritiva adaptada somente na fixture e bloqueio explícito de service workers. O harness aborta hosts oficiais e verifica ausência de acesso a API/Supabase reais.
- O benchmark de navegação foi movido antes do teste geográfico, porque este último usa `next dev` e substitui o build de produção. Evidências de desempenho e screenshots do MVP-17 agora são gravadas em diretórios temporários/artefatos, não em documentação histórica.
- No ensaio posterior ao merge local, o fluxo HTTP/RPC real de pedido respeitou o mínimo com triggers ativos: cupom comercial reduziu a base, cashback e pontos não a reduziram, e a taxa de entrega não foi usada para atingir o mínimo. Duas requisições simultâneas com a mesma chave produziram um único pedido; o RPC POS e inserções sintéticas `ifood`/`99food` não receberam o mínimo de cardápio. Essas inserções não equivalem a um teste de transporte de marketplace.
- A API real rejeitou campos extras, tenant/unidade inválidos, edição por atendente e acesso desse atendente a outra unidade, mantendo sua leitura na unidade atribuída. Assinatura sintética suspensa foi impedida de acessar catálogo. Outros caminhos e configurações de entitlement ainda exigem cobertura específica.

## 7. APK Android DEV

> **APK DEV atualizado após congelamento do HEAD residual:** artefato local recompilado com Firebase DEV. Ainda não publicado nem homologado fisicamente contra a API desta versão.
- **Caminho:** `apps/merchant-mobile/android/app/build/outputs/apk/dev/debug/app-dev-debug.apk`
- **Tamanho:** `7.262.160` bytes
- **SHA-256:** `D99A446762E0834C5884F31832ED34641737368D561522EBC23E28C7F16BFE65`
- **Package / Flavor:** `com.pedehub.gestor.dev` (`versionCode: 1`, `versionName: "0.1.0-dev"`)
- **Build & Lint:** `gradlew.bat assembleDevDebug lintDevDebug` — `BUILD SUCCESSFUL`, `0 errors`, 16 avisos Android preexistentes.
- **Assinatura:** debug keystore padrão Android DEV (não comercial).
- **Firebase:** configuração DEV homologada copiada da worktree MVP-21A, ignorada no Git; projeto `pedehub` e package DEV encontrados nos recursos do APK. A assinatura corresponde ao certificado debug anterior. Este APK ainda requer homologação física após publicação da API correspondente.
- **Revisão do pacote:** configuração pública DEV presente; certificado SHA-256 `d2a8729c9c55b7c004f3912e2b3230b1744d3deb33a9cd48022b27e4ecc6fd8f` igual ao anterior. Os recursos Firebase gerados apontam para o projeto `pedehub`. Inspeção automatizada dos assets não encontrou padrões de chaves privadas ou `service_role`; não prova ausência de todos os segredos possíveis. Instalação sobre o APK anterior ainda não foi exercitada nesta rodada.
- **Permissões no Manifesto:** `INTERNET`, `POST_NOTIFICATIONS`, `VIBRATE` (nenhuma permissão invasiva adicionada).

## 8. Resultados dos Testes
- Testes unitários e regressões offline do monorepo: aprovados por `pnpm test` após a integração local da main; total detalhado nos logs da execução/CI vinculados à PR.
- `apps/api` regressão `mvp21b-orders-source-filter.test.ts`: **5/5** passando.
- Upgrade PostgreSQL 17.11 explícito **67→69** (`mvp18d-purchases-alerts-pg-test.cjs`): instalação limpa e upgrade convergiram em funções, triggers, constraints, índices, policies, ACLs, ownership e estrutura (**89 verificações**). `mvp21b-minimum-order-pg-test.cjs` aprovou pedido mínimo e RPC atômica após essa transição.
- Auditoria das regressões anteriores: `mvp18b-recipes-pg-test.cjs` passou com os arquivos canônicos em ambas as ordens; `mvp18c-compat-pg-test.cjs` e `mvp18c-production-pg-test.cjs` passaram sem reaplicar fixtures 21B.
- E2E Playwright (`apps/merchant-mobile/e2e/mobile-e2e.mjs`): **8 jornadas/viewports** (`390x844`, `768x1024`, `844x390`, temas claro/escuro) passando com zero overflow horizontal (`E2E_EXIT=0`).
- Bateria obrigatória do monorepo (`pnpm.cmd install --frozen-lockfile`, `pnpm.cmd -r run build`, `pnpm.cmd test`, `node scripts/check-env-docs.cjs`, `git diff --check`): executada após sincronizar a main e novamente para este fechamento; passou. Testes PostgreSQL 17.11 de pedido mínimo/atomicidade e compatibilidade também passaram.

## 9. Checklist Único de Homologação Física (APK DEV)
- [ ] **Pré-requisitos:** revisão e integração autorizadas; publicar primeiro a API da mesma versão e validar saúde/compatibilidade do Merchant Web; depois instalar este APK por atualização, preservando dados e pareamento. Não iniciar homologação física contra API antiga.
- [ ] **Pré-integração:** revisar o cursor validado em PostgREST descartável, o limite de segurança e as limitações de leitura entre chamadas.
- [ ] **Pedidos multicanal:** com >30 pedidos ativos no DEV, confirmar todos no Kanban e validar filtro por Origem (iFood / 99Food / Cardápio digital / PDV). Notificação continua abrindo `/orders/:id`.
- [ ] **Navegação e temas:** validar barra inferior (`Início | Pedidos | Cardápio | Vendas | Mais`), seletor de unidade no topo, botão voltar Android, teclado virtual e temas claro/escuro em retrato e paisagem.
- [ ] **Catálogo e imagens:** criar/editar categoria e produto simples, vincular grupo de complementos compartilhado, enviar foto pela câmera e galeria (<= 5 MB), publicar e pausar/reativar na unidade.
- [ ] **Combos e pizzas:** editar combo, editar pizza e alternar disponibilidade/preço na matriz tamanho × sabor.
- [ ] **Configurações da loja:** alterar horário de funcionamento (incluindo overnight), testar abertura/fechamento manual, editar zona nominal/pagamento, testar QR Code e compartilhamento do cardápio, e editar polígono/raio de área de entrega em modo `SHADOW` (sem ativar `GEOGRAPHIC`).
- [ ] **Foundation smoke:** login PKCE, troca rápida de unidade (A→B→A) sem vazamento de dados, offline bloqueando mutações.
- [ ] **Jornada Owner pré-piloto:** conta nova autorizada, empresa/unidade, horários, entrega/retirada, pagamentos manuais, catálogo, publicação e pedido de teste, sem membresias artificiais ou dados de clientes reais.

## 10. Resumo para Trello (não sincronizado)
MVP-21B permanece na Draft PR #75, sem merge ou publicação funcional. A main oficial é `f4ee2f93644e7f638e9be2e607247dfae4dc6386`; Self-Hosted DEV está em 67/67, com somente as duas migrations MVP-21B pendentes. Os ensaios isolados comprovam upgrade 67→69 e convergência estrutural com a instalação limpa. O APK DEV requer publicação coordenada da API compatível e homologação física consolidada antes de qualquer conclusão externa.

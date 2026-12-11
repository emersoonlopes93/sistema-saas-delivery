# MVP-21B — Mobile First: Redesign, Catálogo Completo, Pedidos Multicanal e Configurações

> [!IMPORTANT]
> **Implementado localmente na branch `feat/mvp21b-mobile-first-catalog-and-store-management`.**
> A [Draft PR #75](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/75) foi publicada; a revisão independente solicitou correções em andamento. Não houve merge, migration remota, deploy ou ativação financeira. Homologação física permanece pendente.

- **Baseline confirmada:** `main` `e504e6b006bf7ea44df8122ad09623cf8701654a` (árvore `2f1997e3572aca58a122db7a6f89594ccd644e65`), CI pós-merge `48477660127`, PRs #71–#74, 63/63 migrations no DEV.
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
- **Migration local #64:** `20261211043700_mvp21b_storefront_minimum_order.sql`; não aplicada remotamente.
- **Dependências adicionadas:** `@saas/utils` para QR Code; `jsqr` e `pngjs` para validação da imagem.
- A migration foi aplicada em instalação limpa e upgrade 63→64 no PostgreSQL 17.11 descartável. O teste isolado cobre cupom, cashback, zero e canal PDV; aplicação remota requer gate independente.
- Em geometrias com anéis internos ou múltiplos polígonos, a edição administrativa preserva integralmente a forma; a edição geométrica fica indisponível no Mobile. Sem coordenadas da unidade na API, a criação exige confirmação explícita da localização.
- A chave de criação de área é conservada quando a mesma intenção é repetida. O ensaio HTTP/PostGIS isolado cobriu repetição concorrente, mudança de payload, conflito de versão, contexto e round-trip geométrico.
- A regressão antiga do editor geográfico Web com login local não concluiu: os dois cenários permaneceram na tela de login. O conjunto HTTP/PostGIS passou separadamente; a falha do navegador não deve ser registrada como aprovação da jornada Web.
- O QR renderizado no navegador foi decodificado e comparado à URL da unidade sintética. O ensaio Mobile com API/PostgreSQL locais verificou categoria, variante, disponibilidade, grupo de complementos e configurações de loja com reflexo na configuração do checkout.
- O sino de alertas usa `GET /notifications`, rota existente protegida por `ORDERS_VIEW`; a consulta anterior a `/notifications/operational-feed` resultava em HTTP 404.
- No ensaio descartável, o Mobile publicou produto, criou, editou e republicou combo e pizza, editou geometrias complexas e enviou e removeu imagem de produto e logo pela API e Storage sintético. A política de conteúdo agora permite prévias locais `blob:` e imagens do Supabase DEV. A exibição da URL local do Storage sintético foi bloqueada pela CSP; isso não comprova a renderização da imagem remota no dispositivo.
- Limites da evidência: a suíte integrada ainda não cobre todas as famílias de mutação, seleção de unidades da conversão, RBAC/entitlements em todos os novos caminhos ou reflexo de cada alteração no Merchant Web e Storefront. A tentativa browser do ensaio geográfico não concluiu login; o ensaio HTTP geográfico passou. Esses itens requerem validação adicional antes de considerar a revisão plenamente encerrada.
- Uma execução anterior identificou conflito de revisão no combo e hidratação de rascunho vazio na pizza após publicar. A atualização do cache e a hidratação foram corrigidas; a jornada imediata de edição e republicação passou no ensaio integrado posterior.
- Durante a correção, a `main` remota avançou de `e504e6b006bf7ea44df8122ad09623cf8701654a` para `85aae5246978f1ba04cbabf4271ad79caf763ec9` pela PR #76 (PWA white-label). A branch preserva sua base anterior; a combinação com a nova main exige conferência da CI e revisão conjunta antes de integrar.

## 7. APK Android DEV

> **Candidato local da revisão:** APK recompilado com Firebase DEV. Ainda não publicado nem homologado fisicamente.
- **Caminho:** `apps/merchant-mobile/android/app/build/outputs/apk/dev/debug/app-dev-debug.apk`
- **Tamanho:** `7.262.160` bytes
- **SHA-256:** `36DC71C56C82FFF814C55C3799AF8246F59487F1F5189CF12C2FD89442F4DB67`
- **Package / Flavor:** `com.pedehub.gestor.dev` (`versionCode: 1`, `versionName: "0.1.0-dev"`)
- **Build & Lint:** `gradlew.bat assembleDevDebug lintDevDebug` — `BUILD SUCCESSFUL`, `0 errors`.
- **Assinatura:** debug keystore padrão Android DEV (não comercial).
- **Firebase:** configuração DEV homologada copiada da worktree MVP-21A, ignorada no Git; projeto `pedehub` e package DEV encontrados nos recursos do APK. A assinatura corresponde ao certificado debug anterior. Este APK ainda requer homologação física após publicação da API correspondente.
- **Revisão do pacote:** configuração pública DEV presente; certificado SHA-256 `d2a8729c9c55b7c004f3912e2b3230b1744d3deb33a9cd48022b27e4ecc6fd8f` igual ao anterior. Os recursos Firebase gerados apontam para o projeto `pedehub`. Inspeção automatizada dos assets não encontrou padrões de chaves privadas ou `service_role`; não prova ausência de todos os segredos possíveis. Instalação sobre o APK anterior ainda não foi exercitada nesta rodada.
- **Permissões no Manifesto:** `INTERNET`, `POST_NOTIFICATIONS`, `VIBRATE` (nenhuma permissão invasiva adicionada).

## 8. Resultados dos Testes
- `apps/merchant-mobile` unitários: **62/62** passando na bateria `pnpm test`.
- `apps/api` regressão `mvp21b-orders-source-filter.test.ts`: **5/5** passando.
- E2E Playwright (`apps/merchant-mobile/e2e/mobile-e2e.mjs`): **8 jornadas/viewports** (`390x844`, `768x1024`, `844x390`, temas claro/escuro) passando com zero overflow horizontal (`E2E_EXIT=0`).
- Bateria geral do monorepo (`pnpm install --frozen-lockfile`, `pnpm -r run build`, `pnpm test`, `node scripts/check-env-docs.cjs`, `git diff --check`): executada após a última edição (ver seção final).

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
MVP-21B está na Draft PR #75, com correções da revisão em andamento. A migration local #64 e o código de mínimo/preparo precisam de validação integrada completa e promoção autorizada; o novo APK local ainda não foi homologado fisicamente.

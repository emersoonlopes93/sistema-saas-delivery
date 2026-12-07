# STATUS DO PROJETO — Plataforma SaaS de Gestão para Delivery

> **07/12/2026 — MVP-17.3, Catálogo Unificado, UX de Pizzarias e Correções de Homologação (Draft PR para revisão · `59` local · `58/58` DEV preservado):** implementada na branch `feat/mvp17.3-unified-catalog-pizza-ux` (baseada em `main@1ed0e139`) a consolidação do catálogo administrativo em `/catalog/products` (sidebar/chips de categorias com `default_product_kind`, agrupamento expansível, complementos inline sob demanda com aviso de compartilhamento global e editor próprio por tipo), novo editor administrativo de pizzas em 4 abas + Matriz Tamanho × Sabor + Biblioteca de Sabores segura (sem toggle acidental ao clicar no nome), separação configuração vs. disponibilidade na `pizza_validate_definition` (permitindo editar/salvar/publicar com sabores ou grupos pausados), desambiguação de grupos `"Complementos"` duplicados, mensagens de erro acionáveis e novo configurador visual de pizzas (`@saas/ui` para Storefront e PDV, sem `<select>` para tamanho/divisão/sabores, com preview SVG, busca para dezenas de sabores e suporte white-label/dark). Migration `#59` (`20261207064000_mvp17_3_unified_catalog_pizza_ux.sql`, 40.629 bytes LF, SHA-256 `160cddabef6d7e9585c82b4e0f7bde656c77cebca4415a549fa233ae22670ffd`) validada apenas em PostgreSQL 17.11 descartável (incluindo ambas as ordens paralelas com o Print Agent, `213/213` checks com regressão de >100 pizzas e auditoria de `combo_storefront_summary` sem `LIMIT`). **Sem merge na `main`, sem migration remota no Self-Hosted DEV (`58/58`), sem deploy oficial e sem ativação financeira.** Ver [MVP17_3_CATALOGO_UNIFICADO_UX_PIZZARIAS.md](docs/MVP17_3_CATALOGO_UNIFICADO_UX_PIZZARIAS.md).

> **07/12/2026 — MVP-17.2, revisão da PR #66:** corrigidos isolamento entre rascunho/publicação, reconciliação de configurações das lojas e CAS comercial por unidade. Build, 647 testes offline, 158 verificações SQL por ordem de migrations e E2E completo aprovados; CI do HEAD entregue vinculada na PR; sem merge ou alteração remota sensível. [Diagnóstico e evidências](docs/MVP17_2_PIZZAS_FRACIONADAS.md).

> **06/12/2026 — MVP-17.2, pizzas fracionadas, entrega isolada para revisão:** domínio próprio, editor, preços RN-020, storefront/checkout, PDV, snapshots operacionais, estoque proporcional e integração comercial implementados na branch `feat/mvp17.2-fractional-pizzas`, sobre `main@6c0bb58` (PR #65). Build e suíte offline de 647 testes aprovados; regressões PostgreSQL 17.11 (98 verificações em cada ordem das migrations paralelas) e E2E completo aprovados, com evidências e resultados finais no [relatório](docs/MVP17_2_PIZZAS_FRACIONADAS.md). MVP-17.1.2 encerrado conforme registro do proprietário. Trabalho paralelo do Print Agent preservado. Migration de pizzas somente local; sem merge, migration remota, deploy, configuração remota ou ativação financeira. Este estado substitui “MVP-17.2 não iniciado” nos registros históricos abaixo. Self-Hosted é o DEV oficial; Cloud permanece para recuperação.

> **06/12/2026 — MVP-17.1.2: performance aprovada pelo proprietário; hotfix final em validação de publicação.** Corrigidos remount de formulários da mesma identidade e falso 404 de Empresa (PGRST201). Build, testes locais e navegador aprovados; CI, merge e publicação na PR. Sem migrations, alterações de infraestrutura/ambiente ou ativação financeira. Encerramento após smoke publicado; MVP-17.2 não iniciado; sem MVP-17.1.3. [Evidências](docs/MVP17D1_2_HOTFIX_HOMOLOGACAO.md). Atualiza a pendência histórica abaixo.

> **06/12/2026 — MVP-17.1.2 publicado e homologado tecnicamente no DEV:** PR #64 squash integrada em `d2e0471245ce3da419c9faa142dd01c661252a64`, árvore equivalente ao HEAD aprovado `484051a` e [CI pós-merge 47674304444](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47674304444) aprovada. API e três frontends publicados no mesmo commit; todas as variáveis preservadas. Coleta real publicada, 36 revisitas por versão: p50 1.244→34 ms, p95 3.250→55 ms, 389→17 requisições. Login/logout/refresh, catálogo/combos, pedidos/PDV/KDS, MFA, trocas tenant/loja e atualização após edição aprovados. Dashboard inicial ainda em 1.825 ms (meta 1.500 ms não atingida); revalidação com TTL expirado apresentou conteúdo em 403 ms e concluiu refetch em 703 ms. Sem novas otimizações/migrations/flags financeiras. Self-Hosted oficial DEV; Cloud preservado para recuperação. **Aguardar homologação humana da navegação; MVP-17.2 não iniciado.** [Relatório consolidado e limites](docs/MVP17D1_2_PUBLICACAO_HOMOLOGACAO.md). Este estado substitui as pendências históricas de merge/publicação da #64 abaixo.


> **06/12/2026 — INFRA-DEV-01 concluída e Self-Hosted oficial DEV:** PR #63 squash integrada em `56eb61d`, árvore equivalente ao HEAD aprovado e CI pós-merge [47669103241](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47669103241) aprovada. API e três frontends publicados nesse commit; nova sessão/refresh/logout, MFA, catálogo/imagens/cardápio, pedidos/PDV/KDS/admin aprovados. 984 pedidos preservados; backup R2 verificado e monitor saudável. Cloud preservado para recuperação, sem uso operacional pelos serviços oficiais. Runtime production/dev, pins/guard estritos, Pix sandbox e checkout/workers desligados. Sem ativar manutenção/inbox/fence. Main incorporada à mesma Draft PR #64; performance ainda não integrada nem publicada, CI do resultado vinculada à PR para revisão. [Relatório efetivo](docs/INFRA_DEV_01_FECHAMENTO_DEV.md). Este estado substitui as pendências históricas de publicação/fence/integração da #63 abaixo.


> PR #64: CI 47586149378 aprovou 16/16 E2E de conciliação e 2/2 de 99Food. Corrigida a ordem da nova suite `next dev`, que substituía o build antes do PWA; 99Food passa ao fim da CI. Reexecução completa vinculada na PR. INFRA-DEV-01 permanece independente.

> **05/12/2026 — Correção da CI do MVP-17.1.2, mesma Draft PR #64:** confirmada incompatibilidade dos mocks de conciliação/99Food com `/api/assistance/session` (200 `{}` em vez de 204). Fixtures corrigidas, assertions/timeouts preservados, regressão 99Food adicionada à CI e tratamento de 401/403 separado entre revogação de contexto e negativa específica. Novas provas de permissões, assistência entre abas e respostas antigas; resultados finais/CI vinculados à entrega e ao [relatório](docs/MVP17D1_2_PERFORMANCE.md). PR #63 permanece independente e deve ser integrada primeiro pelo proprietário; incorporar sua main e repetir CI somente depois. Sem migration, merge, deploy ou alteração remota de ambiente.

> **05/12/2026 — MVP-17.1.2 implementado e validado localmente:** branch `feat/mvp17.1.2-performance` sobre `main@198391f`; contexto compartilhado, TanStack Query em memória e isolado, catálogo/dashboard, polling operacional preservado, prefetch por intenção e Server-Timing. Build, 463 testes API, 12 testes novos de sessão/cache e E2E PostgreSQL 17.11 aprovados. Ensaio sintético de produção: revisita p50 63–66 ms e p95 81–83 ms; produtos frio 126→42 chamadas. Sem migration, merge, deploy, alteração remota de variáveis ou cutover. Evidências e limitações em [MVP17D1_2_PERFORMANCE.md](docs/MVP17D1_2_PERFORMANCE.md). Draft PR/CI vinculadas na entrega; validação definitiva Self-Hosted após INFRA-DEV-01/PR #63 e autorização de publicação. MVP-17.2 não iniciado.

> **06/12/2026 — decisão vigente: finalização simplificada DEV.** O proprietário dispensou fence absoluto, intervenção administrativa Cloud e ativação obrigatória de manutenção/inbox neste DEV. API oficial e Storefront usam Self-Hosted; Merchant/Admin publicados ainda usam Auth Cloud. Consolidação autorizada concluída: 984 pedidos no destino, mantendo os 974 anteriores e importando 10 da origem com vínculos; seis números internos importados ajustados, sem sobrescrita. Novo checkpoint cifrado verificado no R2. Financeiro sandbox/checkout e workers desligados. Revisão/integração #63, publicação coordenada e CI da #64 sobre a main resultante continuam etapas distintas. [Estado efetivo, evidências e plano](docs/INFRA_DEV_01_FECHAMENTO_DEV.md). **Esta decisão substitui os NO-GO/requisitos de janela estrita e declarações de ausência de escritas nos registros históricos abaixo; os controles continuam disponíveis para uso futuro e desligados por padrão.**


> **06/12/2026 — INFRA-DEV-01, implementação dos controles finais:** manutenção central, receiver durável cifrado independente dos bancos, assinatura/replay com relógio de captura autenticado, restrição de sockets persistida no entrypoint e fence SQL preparado/testado em PG 17.11. API real isolada: saúde/leitura autenticada 200; escrita/OAuth/webhook direto 503; manutenção desligada restaura os guards normais. Sem ativação remota destas proteções ou merge. Proprietário publicou antecipadamente a API no Self-Hosted e confirmou ausência de uso/escritas de negócio. NO-GO da janela depende de controle assistido dos escritores gerenciados/Storage no Cloud; role disponível tem limitação comprovada. [Controles e procedimento](docs/INFRA_DEV_01_MANUTENCAO.md).

> **06/12/2026 — INFRA-DEV-01, trabalho local em andamento:** proteção HTTP central de manutenção implementada com validação pré-bootstrap e 463 testes API aprovados. Ainda sem captura durável, isolamento de rede ou barreira Cloud concluídos; NO-GO para janela. Sem publicação dessa alteração. [Estado detalhado](docs/INFRA_DEV_01_ISOLAMENTO_EM_ANDAMENTO.md).

> **06/12/2026 — INFRA-DEV-01:** correção em revisão na PR #63 identifica a API do backup pelo Application ID Dokploy e serviço Swarm exato, rejeitando rollout e ambiguidades. Backup externo executado e verificado com preview coexistente. API isolada iniciou com Pix sandbox/checkout desativado e health 200; ausência integral de saídas financeiras ainda exige validação antes do cutover. Cloud continua oficial. [Evidências](docs/INFRA_DEV_01_SELF_HOSTED.md).

> **05/12/2026 — INFRA-DEV-01, pré-requisitos concluídos (sem cutover):** ensaio preservado (318 usuários, 968 pedidos, 57 migrations, 80 objetos), main `198391f` integrada com segurança na branch de infraestrutura. SMTP/PKCE/login/refresh/logout e convite validados, com recebimento dos e-mails confirmado pelo proprietário. Backup diário existente ampliado para R2 recorrente, retenção, integridade, alertas e recuperação de ambos os bancos/configurações/keyring/Storage. API e três frontends homologados localmente contra Self-Hosted, incluindo MFA e MVP-17.1.1; desempenho/CPU/RAM registrados. Build e testes aprovados (460 API). **Cloud permanece oficial; autorização específica de cutover, integração e deploy continuam pendentes.** Sem migrations Cloud, flags operacionais ou aplicações em uso alteradas. [Relatório e evidências](docs/INFRA_DEV_01_SELF_HOSTED.md), [recuperação/cutover](docs/INFRA_DEV_01_RECOVERY.md).

> **05/12/2026 — Adendo de idempotência final das variantes (Draft PR #62):** o POST de criação passou a aceitar UUID estável opcional, reutilizando `catalog_variants.id` e retornando replay somente para o mesmo tenant, produto e conteúdo; reutilização conflitante retorna 409, e clientes antigos sem UUID continuam compatíveis. Instalação frozen, build do monorepo, testes gerais, `check-env-docs` e integração PostgreSQL 17.11 descartável aprovados. **Nenhuma migration**, alteração remota, merge ou deploy; revisão independente pendente.

> **05/12/2026 — MVP-17.1 publicado em DEV (`main@77515bfd`, `57/57` DEV) + Hotfix MVP-17.1.1 (`fix/mvp17d1.1-catalog-ux-polish`):** PR #61 integrada na `main@77515bfd1114cd09e713eb3298ea3be757d3f991`, Migration `#57` aplicada no DEV (`57/57`), frontends Vercel e Dokploy API (`AKT_26v0LdQfGV6voYosW`) publicados; homologação humana aprovou **34/34** verificações funcionais e solicitou 3 refinamentos pontuais de UX no `merchant-web` (cadastro de produto sem rascunho obrigatório, `ProductCombobox` pesquisável + cards compactos em Itens do combo, e fechamento automático do modal após publicação do combo), implementados e validados localmente na branch `fix/mvp17d1.1-catalog-ux-polish` **sem alterações de backend nem migration**, incluindo os ajustes P1.1/P1.2/P1.3 e P2 da revisão independente da PR #62 (persistência recuperável sem duplicação, hidratação isolada do `persistedId`, preservação de status/revisões separadas por entidade e retry real no `ProductCombobox`), aguardando revisão final, merge e deploy. Ver [MVP17D1_HOMOLOGACAO_CATALOGO_UX.md](docs/MVP17D1_HOMOLOGACAO_CATALOGO_UX.md).

> **Revisão corretiva PR #61 (04/12/2026):** migration #57 revisada para variabilidade comercial sem opcionais e mínimo válido com desconto fixo; compatibilidade defensiva de preços e fixture GoTrue corrigidas. SQL 0→57/56→57, build e testes locais aprovados. GoTrue, Branding, Checkout Matrix, Storefront legado e MVP-17 E2E aprovados; correção consolidada na mesma Draft PR #61, CI remota a conferir na PR. Banco remoto permanece 56/56. Ver relatório MVP17D1_HOMOLOGACAO_CATALOGO_UX.md.

> **04/12/2026 — MVP-17.1, correções de homologação:** baseline confirmada em `main@4a05e985` (PR #60). Conforme homologação informada pelo responsável, o **MVP-17 está publicado integralmente no DEV (56/56)**, com homologação humana parcial **14/28**. O **MVP-17.1 está implementado localmente**, com migration **#57 ainda não aplicada remotamente**; push/Draft PR e homologação final são registrados em [MVP17D1_HOMOLOGACAO_CATALOGO_UX.md](docs/MVP17D1_HOMOLOGACAO_CATALOGO_UX.md). Inclui contrato enriquecido da listagem, editor de combos em quatro etapas, componentes independentes, preço único explícito, duplicação segura, disponibilidade inicial para tenant com uma unidade e vitrines sem cortes/preços coerentes. Este registro prevalece sobre os estados históricos anteriores. Merge, banco remoto, deploy e ativação continuam gates independentes.


> **PR #60 — diagnóstico de CI:** a execução `47253586265` superou o timeout original e falhou na asserção final por 404 sem URL; causa não identificada. O E2E GoTrue registra respostas e falhas de rede com rotas sanitizadas e fase funcional e, em falha, gera diagnóstico e screenshot mascarada para publicação na CI. A captura de falha e a espera de hidratação foram validadas localmente; E2E GoTrue passou com 56 migrations. A nova CI permanece pendente.

> **CI PR #60:** o E2E MVP-16D aguardava `networkidle` enquanto o POST de telemetria permanecia pendente no navegador após resposta 201; o roteiro passa a aguardar o documento e os elementos e interações do cardápio. GoTrue, Branding, Checkout Matrix e MVP-17 E2E passaram localmente; CI da revisão atual pendente.

> **MVP-17, correção residual local:** atribuição exige linha persistida e aceite único validado, sem fallback por produto; telemetria aguarda envios em voo por até 1,5 s. Migration #56: 147.574 bytes LF, SHA-256 `741b644d9403ac8d8c8f71b439fef38c71cf5ba8667aa82b6877f50e447b540e`; PG 17.11 descartável (fase 4), E2E ampliado, build e testes offline aprovados. A API nova requer deploy coordenado com #56; DEV permanece no baseline documentado 55/55. Gates remotos permanecem independentes.

> **03/12/2026 — MVP-17 (Catálogo e Conversão Avançada) Implementado e Validado Localmente na Branch (`feat/mvp17-catalog-conversion` · `56` local · `55/55` DEV preservado):**
> - **Estado real da entrega (apenas branch local / sem push até revisão ou PR, sem alteração remota):** implementado integralmente na branch `feat/mvp17-catalog-conversion` (baseada em `main@31ef2a642a538f57a9c034f995158a01a7b4faf6`, árvore `2039fd4c58d7bc339c7c80fe5ab2e0cd746ce735`; último SHA funcional homologado `ba3365fd21db732be45208edfbebdf51e3e6a749`). **Supabase Cloud DEV (`zuysaglsyixtxszmrlex`) permanece intacto em `55/55`**, aplicações publicadas seguem em `ba3365fd`, flags sensíveis seguem desligadas (`APP_ENV=dev`, `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`) e nenhuma variável nova de ambiente foi introduzida (`ENV_DOCS_CHECK_PASS`).
> - **Migration local `#56`:** `supabase/migrations/20261203120000_mvp17_catalog_combos_showcases.sql` (**147.574 bytes LF**, `2.922` quebras LF, `0` CRLF, SHA-256 `741b644d9403ac8d8c8f71b439fef38c71cf5ba8667aa82b6877f50e447b540e`, **não aplicada** no DEV), aditiva e compatível entre versões (`product_kind` / `item_kind` com default `'simple'`), com **13 novas tabelas** protegidas por RLS + `REVOKE ALL` de `PUBLIC`/`anon`/`authenticated`, `resolve_combo_sale` autoritativa, locks determinísticos com serialização contra inserções/exclusões fantasma (`mvp17_lock_product_relation`, `mvp17_lock_modifier_group_relation`), guards entre versões (`catalog_products_combo_guard`, `order_items_combo_guard`, `integration_mappings_combo_guard`), expansão de estoque para `composition_snapshot->'components'` sem dupla baixa no produto pai e atribuição única por `(tenant_id, order_item_id)` com retenção de 365 dias.
> - **Escopo ponta a ponta entregue:** combos flexíveis (4 modalidades de preço, `modifiers_included`, picks repetidos independentes, CAS de publicação, agendamento no fuso da unidade), vitrines comerciais manuais e automáticas (`best_sellers` com evidência mínima, `new_arrivals`, `combos`, `offers`, `featured`, `recommended`, `custom`), etiquetas comerciais, recomendações de upsell/cross-sell determinísticas e por co-compra real (`>= 2` pedidos válidos), incentivos factuais de carrinho, telemetria pseudônima (sessão 30m, atribuição *last-touch* 24h sem PII), métricas P1 #5 em `conversion_store_overview` (desconto proporcional sem dupla subtração de cashback, estorno parcial e janelas fechadas), modais em todo o catálogo no `merchant-web` (`/catalog/products` com preservação de filtros/rotas legadas, `/catalog/combos`, `/catalog/showcases`, `/marketing/conversion`, Pedidos/KDS), configurador nativo e recomendações com consentimento explícito no `storefront`, rastreio público e recompra com revalidação ao vivo no portal do consumidor, e bloqueio explícito de combos no PDV (`PosService`) e mapeamento marketplace.
> - **Evidências locais (após hardening pré-PR):** `pnpm.cmd -r run build` (`13/13` pacotes/apps incluindo `merchant-web` 66/66, `storefront` 5/5, `platform-admin` 16/16), `pnpm.cmd test` (`@saas/utils`, `@saas/contracts`, `@saas/permissions`, `apps/print-agent`, `apps/api` `445/445`, scripts raiz `7/7` + `3/3` + `8/8`), `conversion-telemetry.test.ts` (`2/2`), `node scripts/check-env-docs.cjs` (`ENV_DOCS_CHECK_PASS`), `db-security-audit.cjs` em PostgreSQL 17.11 descartável (`0 → 56`, `DB_SECURITY_AUDIT_PASS PostgreSQL 17.11, 56 migrations`, `newFindings: []`), `mvp17-catalog-pg-test.cjs` (`PASSED`), `mvp17-phase3-pg-test.cjs` (`PASSED`), `mvp17-phase4-pg-test.cjs` (`PASSED`), regressões `mvp16d1-branding-cas-pg-test.cjs` (`migrations=55`) + `mvp16d-db-test.cjs` (`PASS`) e E2E Playwright `node scripts/mvp17-e2e.cjs` (`MVP17_PLAYWRIGHT_E2E_PASS orders=2 attributed_items=2`, integrado ao `ci.yml`). Hardening pré-PR inclui negociação de capacidade `capabilities.conversion`, substituição real `handleAcceptReplace`, eventos/atribuição estritos (`acceptedItems` + `recommendation_config_start`), rotas dedicadas `/catalog/combos/:id/image`, `BrandingContextGuard` (`A -> B -> A`) em todos os modais e `IntersectionObserver` em recomendações. Os 4 gates do `AGENTS.md` (`1. Merge`, `2. Migration #56 remota`, `3. Deploy`, `4. Ativação comercial/homologação`) seguem independentes e pendentes de autorização explícita. Ver [MVP17_CATALOGO_CONVERSAO_AVANCADA.md](docs/MVP17_CATALOGO_CONVERSAO_AVANCADA.md).
>
> **03/12/2026 — MVP-16D.1 Integrado, Publicado e Homologado (`main@ba3365fd` · `55/55` DEV):**
> - **Estado oficial publicado:** PR #58 integrada na `main@ba3365fd21db732be45208edfbebdf51e3e6a749` (Squash and Merge do HEAD `6735b75e2029d288f6f3cd7c04fddf89c3d8da04`, árvore Git `6d2d704ba1a1cb95204d1890c8be46d8cb0ae8f9`; CI PR `46937920610` SUCCESS e CI `main` `47018038414` SUCCESS), Migration `#55` (`20261202140000_mvp16d1_branding_asset_cas.sql`, **7.966 bytes LF**, SHA-256 `ec9714bb590af5f2fe9dc213f27a4fcf19c3b2989991d978ee4b475cd832a044`) aplicada e auditada no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, `55/55`, backup `MVP16D1-55-20261202-223410`), e deployments oficiais concluídos em `ba3365fd`: Dokploy API `zxLxMY-t9SeH-gOS1rxc4` (`DONE`), Merchant Web `dpl_FXYxVnhb9x2Du9NLBLDUJqd1NYAW` (`https://pedehub.vercel.app`), Storefront `dpl_GgdpCWENx9yJj22i7qZMi1HwcQT3` (`https://cardapio-pedehub.vercel.app`) e Platform Admin `dpl_HeJhZs85wZNpJXpuYzG6FZZ1YYnm` (`https://pedehub-admin.vercel.app`). Flags sensíveis seguem desligadas (`APP_ENV=dev`, `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`), sem ativação comercial.
> - **Homologação humana (03/12/2026, executada pelo responsável humano — distinta dos testes automatizados e da auditoria independente):** `47` aprovados, `0` reprovados, `0` pendentes — Saúde e acesso (`6/6`, incluindo `health`, `live` e `ready`), Checkout e troco (`10/10`), Catálogo e imagens (`5/5`), Identidade visual e white-label (`10/10`), Portal do consumidor (`9/9`) e Experiência mobile e PWA (`7/7`). A homologação funcional concluída não autoriza o gate de ativação comercial/financeira (os 4 gates do `AGENTS.md` permanecem independentes: `1. Merge`, `2. Migration remota`, `3. Deploy`, `4. Ativação comercial/financeira`). Baseline de contagens de 02/12/2026 (`tenants: 322`, `stores: 572`, `orders: 936`, `consumer_accounts: 0`, `store_branding: 1`) registrado como **baseline histórico pré-homologação**. Ver [MVP16D1_RELATORIO_FINAL.md](docs/MVP16D1_RELATORIO_FINAL.md).
> - **Decisões de transição & próximo passo:** Portal do consumidor mantido em e-mail/senha; OTP, cadastro progressivo pós-1º pedido, vinculação assistida de pedidos, `Evolution Go` (padrão pretendido) e `Meta WhatsApp Cloud API` (opcional contratada pelo lojista) em arquitetura intercambiável por tenant ficam adiados para o **MVP-24 (WhatsApp)**. Self-hosted runner mantido como atividade independente. Próximo MVP: **MVP-17 — Catálogo e Conversão Avançada** (ainda não iniciado).
> - **Resumo técnico entregue no MVP-16D.1:**
>   - **CORS em upload de produtos:** `x-expected-updated-at` adicionado à allowlist explícita de `apps/api/src/core/cors-options.ts` para `POST /api/catalog/products/:id/image`, preservando CAS/RBAC e allowlist estrita.
>   - **Upload e simplificação da identidade visual (`image-upload.validator.ts`, `branding.service.ts`, `settings/branding`):** mensagens de erro específicas por slot, preview local imediato, redimensionamento/compressão client-side com confirmação preservando transparência PNG/WebP e proporção, configuração principal simplificada (`Logotipo principal` + `Capa opcional`) com `Personalização avançada` recolhida por padrão (`app_icon` e `share_image` opcionais), e regeneração automática das 4 variantes PNG PWA a partir do logotipo principal ao remover `app_icon`.
>   - **Pré-visualização responsiva e QR Code (`settings/branding`, `packages/utils/src/qrcode.ts`):** moldura mobile realista sem sobreposição `-mt-7` nem corte de nome, layout desktop coerente, preservação de rascunho em upload/remoção de assets, guarda contra troca de loja em requisições assíncronas, QR Code quadrado responsivo com `margin: 4` e legenda/botões separados.
>   - **AudioContext (`order-alerts.ts`):** eliminação do aviso `The AudioContext was not allowed to start` evitando instanciação fora de gesto do usuário, preservando alertas sonoros após interação.
>   - **Adendo P0 Checkout + Hardening PR #58 (`checkout-panel.tsx`, `parseBrlReaisToCents`, `orders.controller.ts`, `orders.service.ts`, `consumer-portal.controller.ts`, `branding.service.ts`, `BrandingContextGuard`, Migration local `#55`):** campo de troco exclusivamente em reais pt-BR (`"50"` -> `5000`, `"50,00"`/`"50.00"` -> `5000`, `"1.000,00"` -> `100000`, vazio/`0`/`0,00` -> sem troco; nota: `Number("50.00")` resulta em `50`, enquanto `Number("50,00")` resulta em `NaN`) com aritmética inteira `BigInt`, exibição de `Troco calculado`, remoção de `deliveryZoneId` vazio, preservação de carrinho/formulário/idempotência em falhas e `formatCheckoutZodError` + `getRequestContext()` + logs sem PII (`error.message` bruto do PostgreSQL omitido). Como os logs/respostas HTTP originais do incidente em `cardapio-pedehub.vercel.app` não estavam disponíveis nesta sessão, foram corrigidas causas prováveis documentadas, ficando a confirmação final dependente da homologação publicada. Adicionalmente: **Migration local #55** (`supabase/migrations/20261202140000_mvp16d1_branding_asset_cas.sql`, **7.966 bytes LF**, SHA-256 `ec9714bb590af5f2fe9dc213f27a4fcf19c3b2989991d978ee4b475cd832a044`, **não aplicada** no DEV `54/54`) adiciona `set_store_branding_asset_cas` com CAS atômico (`expected_updated_at`, `expected_logo_path`, `expected_app_icon_path`) dentro do mesmo `pg_advisory_xact_lock` + `FOR UPDATE` preservando `set_store_branding_asset_atomic` (7 args) para compatibilidade zero-downtime com `main@f6ddb6f`; guarda `epoch+opId` (`BrandingContextGuard`) para troca `A -> B -> A`; comparação da matriz de módulos SVG/PNG de QR Code (leitura por câmera permanece na homologação manual); e inclusão de `mvp16d1-branding-cas-pg-test.cjs`, `mvp16d1-branding-editor-e2e.cjs` e `mvp16d1-checkout-matrix-e2e.cjs` na CI (`.github/workflows/ci.yml`).
>
> **01/12/2026 — MVP-16D (Storefront Profissional, White-label e Portal do Cliente + Hardening 1ª/2ª/3ª Revisões PR #57) Validado na Branch (`54` local · `53/53` DEV preservado):**
> - **Branch / Draft PR:** `feat/mvp16d-storefront-white-label-customer-portal` / [PR #57](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/57) em **Draft** (baseada na `main@ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd`, sem push ou merge na `main`).
> - **Migration #54 local endurecida:** `supabase/migrations/20261201120000_mvp16d_whitelabel_and_consumer_portal.sql` (**142.372 bytes LF**, SHA-256 `a3ac2a424eed0012f4dc594a665deac0c10fed7d775db22091cea467652e50b6`) validada em **PostgreSQL 17.11 descartável** (upgrade `#53 -> #54`, compatibilidade com API anterior `ea43b7f`, instalação limpa `54/54` e concorrência/resiliência P0/P1 via `mvp16d-db-test.cjs` + `db-security-audit.cjs`); **não aplicada** no Supabase Cloud DEV (`zuysaglsyixtxszmrlex` permanece em `53/53`).
> - **Endurecimento P0.1–P0.6, P1 & Pontos Residuais/Fencing concluído após três revisões independentes da PR #57:**
>   - **P0.1 Separação de identidades e ciclo de vida durável (`identity_classifications` & `consumer_signup_intents`):** `is_operational_user_eligible(uuid)` + `public.identity_classifications` em SQL e guards/services bloqueiam `consumer_accounts` (inclusive `pending_deletion`/`deleted`, mesmo se `deleteUser` no GoTrue falhar temporariamente) e `platform_users` em rotas operacionais, `complete_onboarding` e `accept_team_invitation` sob advisory locks, sem depender de `raw_user_meta_data`; removida integralmente a exclusão destrutiva em `register` (`safeCompensatingDeleteNewUser`), exigindo registro durável prévio em `public.consumer_signup_intents` (com `privacy_accepted_at` explícito) para `recover_consumer_from_signup_intent` recuperar cadastro parcial na confirmação/login — rejeitando `403` (`no_signup_intent`) para usuários Auth arbitrários sem intenção comprovada; `is_consumer_session_active(uuid, uuid)` exige `session_id` válido, sessão ativa, refresh token não revogado e ausência de revogação em `consumer_revoked_sessions`.
>   - **P0.2 Idempotência retrocompatível e vinculada ao consumidor:** `OrdersService.createPublicOrder` preserva `fingerprint(input)` para visitantes (compatível bit a bit com `main@ea43b7f`) e inclui `{ authMode: 'consumer', consumerAccountId, input }` para consumidores autenticados; `find_public_order_replay` responde replays autorizados antes das validações mutáveis (preço, disponibilidade, cupom, cobertura) e sob concorrência no `catch`, bloqueando `consumer_account_id`/payload divergente (`idempotency_key_reused`) e preservando integralmente as checagens para novos pedidos.
>   - **P0.3 Sessão segura BFF multi-instância, fencing e recuperação fail-closed:** zero tokens/PII em `localStorage`; sessão same-origin em cookies `HttpOnly` (`pedehub_consumer_at`, `pedehub_consumer_rt`, `pedehub_consumer_cid`, `pedehub_consumer_jar`) + CSRF double-submit + `Origin`/`Referer`; tabela `consumer_bff_jars` (`bump_consumer_jar_fence` / `verify_consumer_jar_fence`) vincula obrigatoriamente `jarId`, `generation`, `active_consumer_id` e `active_session_id` em toda emissão autenticada (`register` auto-confirm, `login`, `confirm`, `refresh`) e exige `pedehub_consumer_jar` válido antes de leituras/mutações privadas (`503` se `bumpJarFence` falhar; `409` sem `Set-Cookie` em `stale_generation`; `401` + limpeza em ausência de `jar`, `consumer_mismatch`, `session_mismatch` ou `jar_logged_out`), somada a `AbortController` + `sessionEpoch` + `BroadcastChannel`; coordenação distribuída de `refresh` em PostgreSQL com `generation` + `lease_until` + limpeza limitada (máx. 20 linhas), rejeitando `updated !== true`, proprietário antigo, lease expirado (`ambiguous` sem retry cego de RT), timeout GoTrue (`5000ms`) e revogação concorrente na fronteira final de `complete_consumer_refresh_slot`; `verifyCallback` rejeita OTP genérico mesmo com `recovery_sent_at` e `type=recovery` do cliente (exigindo `amr` `recovery` ou `verifyOtp({ token_hash, type: 'recovery' })`); `prepare_consumer_password_change` consome a autorização de recuperação em uso único e estabelece revogação global durável **antes** de `updateUserById` (fail-closed mesmo em falha parcial no GoTrue).
>   - **P0.4–P0.6 Cupons, cashback/fidelidade FIFO, claim explícito, pós-venda & LGPD:** validação completa de cupom e saldos FIFO sob locks coordenados (`cb_wallet:`/`pts_wallet:` + `NOT LIKE 'rev_%'`); `claim_guest_order_atomic` exige `email_verified`, telefone coincidente e é apresentado na UI como *"Vincular pedido por token e telefone"* com aviso explícito de que não realiza verificação de telefone por OTP (eventual verificação OTP mantida como decisão futura de roadmap); FKs `ON DELETE RESTRICT` + `deactivate_or_delete_consumer_account` + `confirm_consumer_auth_deleted` / `retryPendingConsumerAuthDeletion`.
>   - **P1 Branding, storage, PWA, limpeza e CI:** `store_branding` via re-codificação `sharp` (sem SVG/SSRF/redirecionamentos), 4 variantes PNG PWA pré-geradas (`192`, `512`, `maskable` safe zone, `180`), CAS atômico em `update_store_branding_atomic` / `set_store_branding_asset_atomic` (`array_remove` contra `NULL` SQL), `claim_store_branding_cleanup_batch` (`FOR UPDATE SKIP LOCKED`) com worker agendado e suítes DB/E2E integradas em `.github/workflows/ci.yml`.
> - **Gates independentes pendentes:** (1) revisão e aprovação da PR #57 com CI verde para merge na `main`; (2) backup lógico novo testado por restauração + `scripts/migration-gate.cjs` + autorização explícita para Migration `#54` no DEV (`zuysaglsyixtxszmrlex`); (3) deploy coordenado seguindo runbook (Migration #54 -> API Dokploy + `STOREFRONT_URL` + Redirect Allowlist GoTrue -> frontends Vercel); (4) homologação externa/dispositivo (WhatsApp OG em HTTPS real, iOS/Android PWA e fluxos autenticados), mantendo `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false` e `APP_ENV=dev`. Ver [MVP16D_STOREFRONT_WHITELABEL_PORTAL.md](docs/MVP16D_STOREFRONT_WHITELABEL_PORTAL.md).
>
> **01/12/2026 — MVP-16B (PWA Progressiva e Web Push) Publicação Passiva Encerrada (`53/53` DEV · Flags Desligadas):**
> - **PR #56** (`fix/mvp16b-web-push-activation-hardening`) integrada na `main@ea43b7faa0282c4a99bb774a8ba78dd33b2bd6cd` (CI pós-merge `46712040900` SUCCESS); **PR #55** (`b5bf5c38`) e **MVP-16A** (`a2cf99b1`, PR #54, com riscos residuais `maplibre-gl`/`zod` e gates comerciais) permanecem preservados.
> - **Migrations #52 e #53 (`53/53` no DEV `zuysaglsyixtxszmrlex`):** Migration **#53** (`20261201000000_mvp16b_web_push_session_and_recovery.sql`, SHA-256 `33bba2db695dd106664325329ace08c74b6103812850ae08f289389956fc9d37`) aplicada via Supabase CLI após backup `MVP16B-53-20261201-060848` e restauração isolada; tabelas Web Push vazias (`0` linhas), RLS ativo, `anon`/`authenticated` sem acesso direto, pedidos `#94`/`#171`, Release Report `69420430` e jobs financeiros preservados.
> - **Publicação Passiva e Smoke Pós-Deploy (`ea43b7fa`):** API Dokploy (`sugRJaesiUWPbgDu9ikKJ` em `https://api2.kigula.dpdns.org`), Merchant Web (`https://pedehub.vercel.app`), Storefront (`https://cardapio-pedehub.vercel.app`) e Platform Admin (`https://pedehub-admin.vercel.app`) no SHA oficial; `/api/health`, `/api/health/live` e `/api/health/ready` (`HTTP 200`), `/api/notifications/push/config` sem token (`HTTP 401`), manifests, `sw.js` e `/offline.html` (`HTTP 200`). Flags confirmadas pelo responsável no Dokploy (`APP_ENV=dev`, `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`; `/api/health/diagnostics` não consultado localmente por ausência de `OBSERVABILITY_TOKEN`).
> - **Ressalvas e Gates Independentes de Ativação Web Push:** permanecem pendentes antes de habilitar `WEB_PUSH_ENABLED=true` / `WEB_PUSH_WORKER_ENABLED=true`: (1) conferência temporal adicional da margem de lease após a última leitura assíncrona; (2) monitoramento de retries sob saturação contínua de notificações novas e falhas prolongadas de persistência; (3) validação das políticas reais de sessão/inatividade/timebox/*single-session* do GoTrue no ambiente; (4) geração de chaves VAPID dedicadas por ambiente; (5) homologação autenticada (`/dashboard`, `/orders`, `/pos`, `/cash`, `NotificationCenter`, `WebPushPanel`) e homologação física em Android Chrome / iOS Safari (`standalone`). Fallback do manifest da Kigula (`"Cardápio Digital — PedeHub"`) registrado como pendência white-label do **MVP-16D**.
> - **MVP-14 (Impressão Térmica)** mantido temporariamente pausado até reposição de bobina de papel térmico.
> - **Decisão de Roadmap (01/12/2026):** próximo MVP aprovado como **MVP-16D — Storefront Profissional, White-label e Portal do Cliente** (redesign responsivo, editor de identidade visual por loja, ícones PWA personalizados por loja, manifest dinâmico, Open Graph/SEO/WhatsApp, QR Code do cardápio, autenticação do consumidor separada da operacional, compra como visitante preservada, perfil/endereços/favoritos/histórico/pedir novamente com revalidação, cupons/cashback/fidelidade/recompensas, acompanhamento/cancelamento/estorno/pós-venda, preferências/privacidade/avaliação/suporte, reutilizando clientes e marketing existentes, com isolamento entre tenants e política explícita para filiais). **MVP-17/23** (conversão avançada, CRM, automações) e **MVP-24** (WhatsApp/IA) permanecem separados. Ver [MVP16B_PWA_WEB_PUSH.md](docs/MVP16B_PWA_WEB_PUSH.md) e [MVP16B_HOMOLOGACAO.md](docs/MVP16B_HOMOLOGACAO.md).
>
> **30/11/2026 — Decisão de Roadmap e MVP-16A (Infraestrutura, Segurança, Confiabilidade e Preparação Comercial):**
> - **MVP-13B/C** encerrado tecnicamente, integrado na `main` (`f87ef194`, PR #53) e publicado; gates financeiros e comerciais seguem pendentes sem bloquear novos desenvolvimentos.
> - **MVP-14 (Impressão Térmica)** temporariamente pausado por falta de bobina de papel térmico para homologação física; será retomado quando houver equipamento e insumos disponíveis.
> - **MVP-16A** executado como prioridade atual na branch `feat/mvp16a-infrastructure-security-reliability` (hardening HTTP/CORS/rate limit/trusted proxy, cabeçalhos e CSP Report-Only nos 3 frontends, observabilidade JSON com redação de PII e métricas `/api/metrics`, readiness `/api/health/ready`, auditoria SQL/RLS e regressão de autorização em 345 rotas, batching de URLs assinadas no cardápio público, manifesto/retenção de backup e drill de restauração isolado em PG 17.11, testes de carga locais e runbooks). Nenhuma migration nova, alteração remota ou ativação comercial executada. Relatório completo em [MVP16A_RELATORIO_FINAL.md](docs/MVP16A_RELATORIO_FINAL.md).
>
> **30/11/2026 — H6 Final (Encerramento Técnico do MVP-13B/C, PR #53):** corrigida a contabilização agregada dos demonstrativos (paginação completa independente do limite de 200 linhas, distinção entre contagens comprovadas e diferença histórica não classificada `unclassified_rows`, `lineKey` canônica preservada, remoção de escrita pós-finalização sem fencing e sanitização sem `raw_line` integral), finalizada a UI comercial de **Demonstrativos importados**, preservada a quarentena do modelo `reserve` (Pedido `#94`), preservado `settled_platform_commission_cents = NULL` sem evidência independente da conta PedeHub, e concluída auditoria read-only do ledger MVP-10.6 (`FINANCE_LEDGER_POSTING_ENABLED=false`). Relatório completo em [MVP13BC_ENCERRAMENTO_TECNICO.md](docs/MVP13BC_ENCERRAMENTO_TECNICO.md).
>
> **30/11/2026 — Release Report real:** tarefa e arquivo correlacionados; CSV de reserva contém a cobrança #94, com MP_FEE_AMOUNT 24 centavos versus tarifa 4 comprovada pela Payments API. Correção encaminha reserva à quarentena; conciliação automática e semântica financeira ainda dependem de homologação. [Diagnóstico](docs/H6_RELEASE_REPORT_RESERVA_REAL_20261130.md).

> **Migration #51 aplicada no DEV em 29/11/2026:** backup novo restaurado e testado; aplicação exclusiva e gate final 51/51 aprovados. Pedidos #94 e #171 e ambos os jobs preservados. [Relatório operacional](docs/H6_MIGRATION51_DEV_20261129.md). Deploy não realizado; este registro prevalece sobre estados anteriores.

> **H6 invalid_begin_date:** correção de datas e recuperação de rejeição implementadas e validadas localmente; migration #51 somente local, DEV permanece com 50 migrations. Aceitação real e deploy pendentes. [Detalhes](docs/H6_INVALID_BEGIN_DATE_20261129.md).

> **Migration #50 aplicada no DEV em 29/11/2026:** backup novo restaurado em PostgreSQL 17.11, testes locais aprovados, aplicação exclusiva com exit 0 e gate final 50/50. Pedidos #94/#171 e job unknown preservados. [Relatório operacional](docs/H6_MIGRATION50_DEV_20261129.md). Deploy não realizado. Esta atualização prevalece sobre os estados históricos abaixo.

> **H6 — integração real, 29/11/2026:** OAuth confirmou conta production e GET config/search/list HTTP 200; nenhuma tarefa ou relatório encontrado. Contrato corrigido: IDs separados, configuração assistida, technical_en/header_language, CSV com split e fuso da loja, preservando SWR. Migration #50 preparada e validada apenas em PostgreSQL 17.11 descartável; DEV segue com 49 migrations. Geração real, aplicação #50, deploy e homologação externa dependem de gates específicos. [Diagnóstico e procedimento](docs/H6_RELEASE_REPORT_INTEGRACAO_REAL.md).

## Atualização vigente — 28/11/2026: H5 funcional homologado

O responsável confirmou pagamento real com split e homologou H5. Evidência no Supabase Cloud DEV: pedido #94, Xeque Mate, cobrança b26eb577-6de3-4a07-881d-bcb3160dd617, pagamento Mercado Pago 192108323474, confirmado às 06:19:13 BRT; status confirmed/approved, pedido paid, split_strategy=native_split, gross_cents=399, commission_cents=20, merchant_net_cents=379 (previsto antes da tarifa), snapshot pix_default_fixed v1, dois eventos com assinatura verificada e processamento concluído. Captura do calendário Mercado Pago da conta principal enviada pelo responsável indica R$ 0,20 a receber, liberação programada sábado 12, entre 06h e 07h; não equivale a saldo liberado. CI 46128735395 SUCCESS, implementação 7a2c285. Modo DEV simplificado MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED=true foi exercitado (provider_request.splitHomologation=true); não constitui ativação comercial.

H5 encerrado como gate funcional por decisão explícita. Permanecem para H6/revisão financeira: gateway_fee_cents, settled_merchant_net_cents, settled_platform_commission_cents e settled_at nulos; reconciliation_status=pending_settlement e financial_sync_status=pending. Nenhuma operação de estorno nessa cobrança; reversão proporcional parcial/total de split ainda não comprovada. Não presumir elegibilidade universal, KYC formal ou modalidade do banco pagador. Não promover capability global/contas automaticamente; registrar evidência específica e planejar ativação definitiva antes do lançamento, com flag de homologação desligada. H6 é o próximo gate (conciliação, liquidação, Release Report, ledger, reversões); pendências H4 anteriores (#171 e proteção RPC legada) permanecem rastreadas. PR #53 continua rascunho; sem merge, migration, alteração de flags ou deploy nesta atualização documental. Trello H5: https://trello.com/c/6A8FuUJ4.

Os relatos abaixo são históricos e, em caso de conflito, esta atualização prevalece.


**Decisão do responsável — 28/11/2026: H4 homologado; H5 em andamento.** O responsável autorizou o encerramento do gate H4 funcional e a transição para H5. A evidência auditada confirma estorno total #178; não se presume estorno parcial comprovado, mantendo-o como teste complementar. Reconciliação #171, proteção da RPC legada e verificação final de CI permanecem pendências técnicas, não impedindo a preparação H5. Auditoria H5 somente leitura: conta produção Kigula authorized, live=true, provider_enabled/tenant_enabled/pix_enabled=true, split_enabled=false, require_native_split=false, allow_ledger_receivable=false, marketplace_contract_enabled=false, nativeSplit=unknown; sandbox não autorizado. O adaptador envia application_fee apenas para split nativo verificado e comissão positiva. O contrato bloqueia split sem capacidade comprovada ou aprovação comercial explícita de recebível. Próximo passo: confirmar Marketplace/KYC 6 e elegibilidade específica Pix com provedor; preparar teste controlado sem modificar flags até autorização específica. Referências oficiais: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites e https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace. Trello H5 em andamento: https://trello.com/c/6A8FuUJ4. Sem alteração financeira, migration, merge ou deploy nesta atualização.


**Consolidação em 28/11/2026 (estado vigente; relatos anteriores preservados como histórico).** H1 OAuth de produção validado. H2: pedido #171, Pix real R$ 5,00, ID 190787099919, aprovado após troca da conta recebedora; crédito, storefront e gestor confirmados pelo responsável. H3: dois webhooks assinados e processados (pending→approved) às 06:25:28 e 06:26:07 de 27/11 (BRT); recuperação do QR e replay externo ainda requerem evidência específica se não cobertos pelos testes. H4: estorno total real do pedido #178, ID 190993449987, R$ 3,00, 28/11 às 04:21 BRT; cobrança e pedido refunded, 1 operação confirmada, recibo de 300 centavos, testes aprovados segundo responsável. H4 parcial ainda pendente; #171 mantém divergência de estorno manual (sem recibo externo); proteção adicional da RPC legada e verificação da CI pendentes. Sincronização financeira #178 pending; H6 não homologado. PR #53 permanece em rascunho, correção de roteamento no commit d78fc19d.

**H5 — preparação técnica, não ativação.** Manter Payments API + OAuth vendedor e split desligado até comprovação. Verificar aplicação Marketplace, KYC 6, elegibilidade específica do Pix com application_fee e comprador de instituição externa (documentação exemplifica cartão e contém ressalva sobre saldo MP); confirmar junto ao provedor. Revisar flags, permissões, snapshot versionado, centavos, idempotência, testes mock/sandbox; R$ 0,20 fixos apenas regra de teste existente, não autorização comercial. Concluir pendências H4 antes de teste real com split. Piloto controlado somente mediante autorização específica: verificar bruto, tarifa efetiva, comissão creditada ao PedeHub, líquido vendedor e estornos proporcionais, evidência autoritativa por conta. Manter nativeSplit=unknown enquanto não comprovado; sem fallback ledger_receivable sem aprovação comercial explícita; ledger definitivo e H6 seguem separados. Referências: https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace e https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites

**Backlog de UX (não implementado nesta fase).** Central de Pagamentos: unificar estorno total/parcial com Conciliação; origem, bruto, já devolvido, saldo restante, motivo, valor validado, confirmação e histórico/estado do provedor. Gestor de pedidos: modal de cancelamento com motivo estruturado, seleção de item/variação/complemento indisponível e opção explícita de desativação temporária somente na unidade, com reativação e auditoria. Opções de estorno total automático, parcial ou pendente para tratamento posterior; preservar pedido remanescente quando apenas parte for cancelada; cancelamento integral com devolução parcial requer justificativa e política aplicável. Não estornar pagamento não recebido; tratar cobrança pendente. RBAC, isolamento, idempotência, recuperação, estoque/fidelidade e comunicação ao cliente, estados operacional/financeiro separados, sem falso sucesso nem fallback manual para gateway; respeitar iFood/99Food. Cartões: https://trello.com/c/ZiMbskFB e https://trello.com/c/cQ16XN8M. H5: https://trello.com/c/6A8FuUJ4.


## ESTADO ATUAL VERIFICADO — 26/11/2026

**GitHub e Branches:** `main@ff5ceba231f287d93ff0b4e368f89156cf105eda` (PRs #50, #51 e #52 integradas; CI `45871390370` SUCCESS; MVP-10.6 e Mercado Pago publicados passivamente no Dokploy e Vercel). A preparação H2–H6 está no [PR #53](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/53), em rascunho.

**MVP-15B.3 (Edição assistida com consentimento do lojista) — Publicado e Homologado em Ambiente Real HTTPS (Piloto Restrito):**
- Código integrado na `main` (PR #46), migrations `#41` (`CEB9B35513D9FCBA9D62656D65F4DB06CDA68BF4DEFE42F6F1AF9DC9C6F3D34D`) e `#42` (`3DF5BE84940D1C2D88CA4C4665152604F36A34702541326710980003A9FB2884`) aplicadas no Supabase Cloud DEV `zuysaglsyixtxszmrlex`.
- **Homologação funcional em HTTPS confirmada pelo proprietário do projeto no tenant piloto `82880433-f54c-4133-b089-cd356d275088` (Xeque Mate).** Esta aprovação funcional valida o funcionamento real no piloto e **não** equivale à liberação comercial geral irrestrita para todos os tenants (mantida controlada por flags e escopo explícito).

**Banco Cloud DEV (`zuysaglsyixtxszmrlex`):** `ACTIVE_HEALTHY`, **48/48 migrations sincronizadas** (Migration **#47 `20261126120000_mvp13bc_mercadopago_integration.sql`** integrada pela PR #51 e Migration **#48 `20261126180000_mvp13b_mercadopago_oauth_attempts.sql`**, SHA-256 `63A4D7569A0839EB159D99A1EB5FA770E81837FCFD0DF925F6FCAEF060F55780`, aplicada após backup `Sistema-SaaS-PRO-20261126-1436` restaurado sem divergências). O responsável ativou o Pix online para homologação na Kigula. Ledger definitivo (`FINANCE_LEDGER_POSTING_ENABLED=false`), split e workers financeiros permanecem desativados.

**MVP-10.5 — Financial API v3 da 99Food (Sincronização Manual Homologada na Kigula, Auto-Sync Desligado):**
- **Sincronização financeira manual homologada na Kigula Delivery (`0fb3ab67-2203-46b8-96d6-4b066506bfcc`):** repasse confirmado preservado em `184388` centavos; sincronização automática e workers permanecem desligados (`false`).

**MVP-13B/C — Mercado Pago, Pix, Split e Conciliação (`main@ff5ceba2`, Migration #48 no DEV, H1 homologado e H2–H6 em preparação):**
- PR #52 integrada (`main@ff5ceba2`, CI `45871390370` verde) e **H1 OAuth real de produção homologado na Kigula Delivery** (`auth_status=authorized`, `verified_live_mode=true`, token criptografado presente, `state`/PKCE limpos; `sandbox` sem homologação externa).
- **Preparação H2–H6 (PR #53).** Com a chave geral da API ligada e o ambiente do Mercado Pago definido, cada loja de homologação conecta sua conta e ativa ou pausa o Pix no próprio painel. Pedidos de marketplace seguem a cobrança do canal de origem. Cobranças existentes continuam consultáveis durante a pausa. H2–H6 aguardam evidência externa e `nativeSplit` segue `unknown`.
- **Checkout Pix H2.** No teste da Kigula no DEV, a criação da cobrança do pedido #154 falhou sem retornar ID do Mercado Pago ou QR Code. O checkout usava e-mail fictício e enviava a expiração no limite mínimo do provedor. A revisão do PR #53 passa a enviar o e-mail informado no cardápio, reservar margem na validade e indicar o resultado da geração do Pix após a confirmação do pedido.
- **Auditoria da recusa H2 (27/11/2026).** A cobrança de R$ 5,00 do pedido #157 da Kigula tem `rejected_high_risk` confirmado pelo Mercado Pago. O Cloud DEV registra `split_strategy=none`, `commission_cents=0`, OAuth de produção verificado e pedido com pagamento pendente. A revisão publicada do PR #53 removeu o QR e preservou o código do provedor. A revisão de auditoria acrescenta os itens reais do pedido à solicitação Pix e explica a recusa de risco no painel. O produto documentado para o fluxo é Checkout Transparente via Payments API. H2 aguarda uma transferência aprovada.

- **Device ID e nova auditoria H2 (27/11/2026).** A API DEV publicou `9c2793c` e o webhook da Kigula passou a validar assinaturas e processar os eventos. Os pedidos #161 e #162 receberam `rejected_high_risk` mesmo com os itens do pedido. A revisão seguinte do PR #53 coleta o Device ID no checkout e envia `X-meli-session-id` com o valor persistido na primeira tentativa. Aprovação Pix externa segue pendente.

- **Regressão Device ID no pedido #163 (27/11/2026).** A validação de `a797b81` impediu a criação da cobrança e deixou zero tentativas gravadas. O hotfix trata o identificador como um valor opaco seguro para cabeçalho HTTP. Valores utilizáveis são preservados. Ausência, valores temporários do SDK e dados inutilizáveis permitem continuar a geração do Pix. Testes cobrem as rotas pública e autenticada, identificadores longos, pontuação e proteção contra injeção de cabeçalhos. Homologação financeira externa continua pendente.

- **Auditoria da branch de comparação e do webhook (27/11/2026).** A API foi apontada pelo responsável para `test/mercadopago-qr-36a2499`. O pedido #166 guardou QR e status local `pending` apesar do retorno `rejected` e da consulta assinada registrar recusa. A simulação `order.processed`/`point` de `teste-123` foi autenticada e posta em quarentena como recurso desconhecido. A revisão seguinte do PR #53 identifica explicitamente notificações fora do tópico Payments como ignoradas, com assinatura obrigatória. H2 segue pendente de aprovação externa.

**MVP-10.6 — Central Financeira, Contas e Rentabilidade Multicanal (Publicado em Modo Sombra na `main@55895d86` — Hardening #46 na `fix/mvp10-6-shadow-rollout-hardening`):**
- **Publicação Passiva Homologada:** interface, healthcheck (`{"status":"ok"}`), `45/45` migrations e modo sombra (`FINANCE_LEDGER_POSTING_ENABLED=false`, `NINE9FOOD_FINANCIAL_*=false`) confirmados no Cloud DEV (`0` transações no ledger, `0` eventos na outbox, `0` políticas habilitadas, `0` execuções de backfill).
- **Auditoria Read-Only Kigula Delivery (`0fb3ab67-2203-46b8-96d6-4b066506bfcc`):** `145` pedidos (`127` pagos não cancelados), `145` projeções (`cmv_state=unavailable`), `82` lançamentos 99Food (16/11–22/11) com `meal_original_amount_cents = 335303` (R$ 3.353,03) e líquido `184388` (R$ 1.843,88) + `1` repasse confirmado em `184388`; detectado `gmv_cents = 0` na API 99Food (corrigido com fallback `NULLIF(gmv_cents, 0)` na Migration #46 e `order-projection-and-profitability.service.ts`), `3` contas cadastradas como `marketplace_receivable` e `0` regras de roteamento (bloqueando ativação do ledger até correção cadastral e data de corte).
- **Hardening `previewBackfill` (Migration #46 + `FinanceLedgerService`):** substituição das leituras não paginadas/fail-open por RPC SQL `preview_finance_backfill` agregando todo o conjunto elegível sobre `order_financial_projections`, com breakdown por conta e tipo de movimentação e tratamento fail-closed de erros. Detalhes e plano de abertura em [docs/MVP10_6_CENTRAL_FINANCEIRA.md](docs/MVP10_6_CENTRAL_FINANCEIRA.md).
- **Contrato verificado contra referência legada (`Gestor-Delivery-SaaS-PRO@952d52e3`):** corrigida a escala monetária de `parseFood99FinancialCents` para **centavos inteiros assinados** (rejeitando decimais/floats e overflow), mantidos IDs 64-bit lossless, `signIn` isolado (`{ retailer, secret }`), janelas de 31 dias / backfill 3 meses, `acceptor_code`, tipos `1,2,3,4,5,8,9`, tratamento estrito de página vazia vs. inválida, suporte a `Retry-After` em `429` e sanitização recursiva de PII/segredos em `raw_payload_sanitized`. **Homologação externa real contra a 99Food segue pendente (Gate G0–G6)** e flags permanecem `false`.
- **Concorrência, ordenação global de locks e não-bloqueio de pedidos (`#43`):** todas as RPCs da `#38` e `#43` passaram a adquirir locks na ordem global única `integration_connections` → `marketplace_financial_sync_runs` → filhas, com revalidação pós-lock via `clock_timestamp()` (relógio, lease, fencing, autorização, preferência, identidade da conexão, `tenants`/`stores` ativos e entitlements `finance`+`integrations`). Adicionada verificação pré-HTTP `assert_99food_financial_run_active` antes de cada requisição ao provedor, trigger `link_99food_bill_entry_on_order()` com `FOR UPDATE SKIP LOCKED` para nunca bloquear/causar deadlock em `public.orders` e disparo automático `auto_invalidated_identity_change` ao alterar `environment`/`external_store_id`/`client_id`/`enabled`/`status`.
- **Governança de URLs/SSRF, modo síncrono controlado e Control Plane AAL2:** separação estrita `NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL` vs. `NINE9FOOD_FINANCIAL_API_BASE_URL` com allowlist de hosts confiáveis (`NINE9FOOD_FINANCIAL_ALLOWED_HOSTS`, `redirect: 'error'`, HTTPS obrigatório fora loopback de teste em sandbox), exclusão de `financialContractVersion` da preferência do lojista, vínculo explícito com `authorizedAppId`/`authorizedEnvironment`/`authorizedExternalStoreId` no Control Plane, execução inline na sync manual quando `workerEnabled=false` e correções reais de runtime detectadas em E2E (`PlatformFood99FinancialService.listConnections` sem embed `tenants!inner` e `getStoreTimezone` via `stores.settings`).
- **Integridade de persistência, comparativo API × XLSX e semântica bancária (`#43`):** correção da `upsert_99food_financial_bill_entry` para atualizar todos os 22 campos em revisões (`IS DISTINCT FROM`); checkpoints idempotentes via `persisted_page_keys` e contadores derivados das revisões; comparativo **API × XLSX (`get_99food_api_vs_xlsx_comparison`)** filtrável por `p_connection_id` separando vendas/taxas/reembolsos/ajustes, comparando taxas com sinal normalizado (`abs`), distinguindo componente ausente (`NULL`) de zero explícito, restringindo fontes elegíveis e sinalizando `ambiguous_correlation` / `overlappingXlsxStatements`; e confirmação manual declarada (`finance_bank_accounts` + `marketplace_financial_settlement_confirmations`) sem efeito automático em Caixa/DRE/Ledger.
- **Homologação local E2E real e responsiva:** aprovados `node scripts/mvp10-5-financial-audit.cjs` (`MVP10_5_FINANCIAL_AUDIT_PASS`, incluindo concorrência real multi-conexão) e `node scripts/mvp10-5-real-api-e2e.cjs` (`MVP10_5_REAL_API_E2E_PASS` com PostgreSQL 17.11 Docker, GoTrue AAL2, PostgREST, API NestJS real, servidor 99Food simulado em loopback e Playwright nos dois apps em `1280/768/390px`).
- Documentação técnica e runbook consolidados em [docs/MVP10_5_99FOOD_FINANCIAL_API.md](docs/MVP10_5_99FOOD_FINANCIAL_API.md).

### Registro das seções históricas abaixo

As seções seguintes foram escritas durante PRs anteriores, em seus respectivos dias; afirmações como “PR #33 ainda não mergeada”, “migration #38 pendente” ou “36/36 migrations” retratam **aquele momento**, não o estado verificado em 24/11. A referência atual é esta seção e `docs/ROADMAP.md`. Preservamos os relatórios passados para rastreabilidade, sem reescrever evidências históricas.

---


## MVP-15 — Super Admin SaaS, Planos Híbridos, Billing, RBAC e Suporte (Implementado localmente em `feat/mvp15-saas-control-plane` — 22/11/2026)

Implementado na branch `feat/mvp15-saas-control-plane` (PR #33, base sincronizada com `main@7c8e734`, ainda sem merge na `main` e **sem promoção para o Supabase DEV**). Em convivência com o **MVP-10.5 (`20261122120000_mvp10_5_99food_financial_api.sql`, PR #32)**, não há colisão de timestamps: `20261122180000_mvp15_saas_control_plane.sql` corresponde à **migration #39** na ordem cronológica combinada (totalizando 39 migrations após integração de ambos os PRs), preservando o nome de arquivo já publicado. Todas as flags de cobrança externa automática e split Pix permanecem desativadas por padrão (`false`).

- **Contratos & Motor Comercial (`@saas/contracts`):**
  - Expansão retrocompatível de `monetization.ts`, `entitlements.ts` e `saas-admin.ts`: modelos `free`, `fixed`, `revenue_tier_hybrid` e `hybrid_composed` (mensalidade base + faixas + excedentes por uso + add-ons), motor detalhado de faturamento elegível com deduplicação por `orderId`, escolha explícita de evento de competência (`competenceEvent`: `'order_created'` ou `'payment_confirmed'`, com política versionada `unconfirmedPaymentTimestampPolicy` excluindo legados sem timestamp autoritativo para reconciliação por padrão), componentes configuráveis (frete, descontos, taxas, reembolsos, fuso comercial), limites quantitativos, exigência de `manualEvidenceRef` em baixa manual (`mark_paid`) e política de MFA (`aal2`) obrigatória em operações privilegiadas independentemente de ambiente ou flags locais.
- **Migration #39 combinada (`supabase/migrations/20261122180000_mvp15_saas_control_plane.sql`, #38 isolada nesta branch antes da integração com o MVP-10.5):**
  - 14 tabelas com RLS estrita e `REVOKE ALL FROM PUBLIC, anon, authenticated`: `platform_users`, `platform_user_invitations`, `platform_settings`, `plan_versions` (com backfill v1 dos planos existentes), `subscription_addons`, `subscription_events`, `saas_revenue_statements`, `saas_invoices`, `saas_invoice_lines`, `support_tickets`, `support_ticket_messages`, `support_ticket_attachments` (+ bucket privado `support-attachments`), `support_access_grants` (segregação `CHECK` contra autoaprovação) e `platform_audit_logs`.
  - Evolução aditiva de `subscriptions` (ciclo `trialing`, `active`, `grace`, `past_due`, `suspended`, `canceled` + trigger preservando `complete_onboarding`) e RPCs atômicas `SECURITY DEFINER` (`generate_saas_invoice_atomic` com advisory lock e revisões imutáveis, `approve_support_access_grant_atomic`).
- **Backend (`PlatformAdminModule`, `SupportModule`, `EntitlementsModule`):**
  - `PlatformAuthGuard` e `PlatformPermissionsGuard` com isolamento estrito do Control Plane (rejeita `super_admin` de tenant, revoga sessões por `session_revoked_after`, exige `aal2` em ações privilegiadas e oculta dados financeiros do papel `support`).
  - Endpoints `/api/platform/*`, `/api/support/*` (acessível mesmo com assinatura restrita/inadimplente, com validação de anexos por magic bytes) e `/api/billing/subscription-overview`.
- **Aplicação Super Admin (`apps/platform-admin`) e Painel (`apps/merchant-web`):**
  - Nova app Next.js `apps/platform-admin` (Dashboard, Tenants e Lojas, Planos e Versões, Billing e Memória de Cálculo, Financeiro SaaS + Regras Pix, Central de Suporte + Grants Temporários, Equipe Interna, Auditoria, Configurações e MFA TOTP).
  - Novas áreas no `apps/merchant-web`: **Ajuda e Suporte** (`/support`, `/support/[ticketId]`) e **Plano e Assinatura** (`/settings/billing`).
- **Documentação:** `docs/MVP15_SAAS_CONTROL_PLANE.md`.

## MVP-10.5 — Financial API Automática da 99Food (Integrado na `main@7c8e734` — 22/11/2026)

Integrado na `main@7c8e734e065414b36f1a7e13b0d6a254fb2d2ca3` pela PR #32 (**sem promoção das migrations #37/#38 para o Supabase DEV** e com flags `NINE9FOOD_FINANCIAL_API_ENABLED=false` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false` por padrão).

- **Migration #38 (`supabase/migrations/20261122120000_mvp10_5_99food_financial_api.sql`):**
  - Colunas aditivas de autorização financeira isolada em `integration_connections` (sem misturar com o token OAuth operacional da loja).
  - Tabelas `marketplace_financial_bill_entries` (IDs lossless + centavos `bigint` assinados), `marketplace_financial_bill_revisions` (histórico imutável), `marketplace_financial_settlements` (`bank_confirmed boolean NOT NULL DEFAULT false CHECK (bank_confirmed = false)`), `marketplace_financial_settlement_day_payments` e fila durável `marketplace_financial_sync_runs` (coalescing, single-active-processing, lease, fencing, checkpoints por janela/página e `dead_letter`).
  - RLS estrita + privilégios revogados para `PUBLIC`/`anon`/`authenticated` + 9 RPCs `SECURITY DEFINER` restritas a `service_role` + trigger de associação tardia de pedidos por `(tenant_id, store_id, external_provider='99food', external_order_id)`.
- **Backend (`apps/api/src/modules/integrations/`):** `Food99FinancialTokenService` (single-flight `/v3/auth/authtoken/signIn`), `Food99FinancialClientService` (parser JSON lossless, janelas de 31 dias / limite 3 meses, paginação 200, retry 401, proteção HTML/XML e páginas vazias), `Food99FinancialReconciliationService`, `Food99FinancialController` (`/api/finance/marketplaces/99food/*`) e hooks no `IntegrationsService` (`runBackgroundTick` + `order_activity` não-bloqueante).
- **Frontend (`apps/merchant-web`):** painel `Food99FinancialPanel` montado em `/finance/reconciliation`, destacando explicitamente `Processado ≠ Confirmado em Banco` (`bankConfirmed: false` / `R$ 0,00` sem evidência bancária), composição do repasse por `dayPaymentIds`, filtros e RBAC (`FINANCE_VIEW` / `FINANCE_MANAGE`).
- **Documentação:** `docs/MVP10_5_99FOOD_FINANCIAL_API.md`.

## MVP-14 — Impressão Térmica ESC/POS e Agente Local Windows (Integrado na `main@00d57bb` — 22/11/2026)

PR **#31** integrado na `main@00d57bb494943fe0b07b5934b0b221891677d063`; **migration #37 ainda pendente de promoção no Supabase Cloud DEV** (`zuysaglsyixtxszmrlex` permanece em 36/36). Homologado localmente com PostgreSQL 17.11 descartável, socket TCP loopback ESC/POS, simulador local e E2E Playwright; **homologação com impressora térmica física (Elgin/Bematech/Epson USB/LAN) pendente em campo**.

- **Contratos, Permissões e Motor ESC/POS (`@saas/contracts`, `@saas/permissions`):**
  - Permissões `printing:view`, `printing:print`, `printing:manage` isolando cozinha/caixa/atendimento (podem visualizar/imprimir/reimprimir), gestão (`owner`/`admin`/`manager`/`super_admin`) e bloqueio total para `driver`.
  - Motor ESC/POS (`packages/contracts/src/escpos.ts`) gerando comandos binários (`ESC @`, alinhamento, negrito, tamanho duplo, beep `ESC B`, corte parcial `GS V 66 0`) e templates 58mm (32 colunas) e 80mm (48 colunas) para `kitchen_ticket`, `order_summary`, `counter_receipt` e `cash_closure` — todos **estritamente não fiscais** (`DOCUMENTO NAO FISCAL - SEM VALOR FISCAL`) e com marca d'água explícita `*** REIMPRESSAO / 2a VIA (#N) ***` nas reimpressões.
- **Migration #37 (`supabase/migrations/20261122000000_mvp14_thermal_printing.sql`):**
  - Tabelas `store_printers`, `print_agents`, `print_jobs`, `print_job_events` com chaves compostas multi-loja `(tenant_id, store_id)`, RLS habilitada, acesso direto `anon`/`authenticated` revogado, `ON DELETE RESTRICT` para impressoras com trabalhos e `ON DELETE SET NULL (printer_id)` / `(agent_id)` preservando eventos de auditoria.
  - RPCs `SECURITY DEFINER` com `enqueue_print_job` (idempotência por `(tenant_id, store_id, idempotency_key)`), `claim_print_jobs` (`FOR UPDATE OF pj SKIP LOCKED`, `limit=1` padrão, recuperação automática de leases expirados após reinício/queda), `renew_print_job_lease`, `complete_print_job` (fencing token obrigatório e separação entre `device_handoff` e `hardware_confirmed` — onde `hardware_confirmed` indica status online ESC/POS via `DLE EOT 1`, sem comprovação mecânica de papel), `fail_print_job` (backoff exponencial controlado) e `cancel_print_job`.
- **Backend (`PrintingModule`, `PrintAgentGuard`) & Integrações:**
  - Endpoints administrativos `/api/printing/*` e endpoints dedicados ao agente `/api/print-agent/*` autenticados por token `phpa_...` armazenado somente como hash SHA-256 no banco (escopo resolvido exclusivamente pelo banco, imune a headers falsificados).
  - Hooks automáticos idempotentes e não-bloqueantes em Pedidos (criação, aceito, pronto), PDV (`auto_pos_order`), 99Food e Fechamento de Caixa (`auto_cash_close`).
- **Agente Local (`apps/print-agent`) e Painel (`apps/merchant-web`):**
  - Agente Node.js/Windows suportando `tcp_raw` (com sondagem opcional `DLE EOT 1` para `hardware_confirmed`), `windows_spooler` (Win32 `winspool.Drv` RAW sem interpolação de shell) e `simulator`, validando integridade SHA-256 do payload antes de imprimir.
  - Tela `/settings/printing` para cadastro 58mm/80mm, fila & diagnóstico com diferenciação clara de entrega ao dispositivo vs confirmação física, auditoria de reimpressões e pareamento/revogação de agentes; ações manuais de impressão integradas em Pedidos, KDS, PDV e Caixa.
- **Documentação:** `docs/MVP14_THERMAL_PRINTING.md`.

## MVP-13C — Conciliação Financeira Pix (interface tecnicamente homologada — 22/11/2026)

PR **#27** integrado na `main@f4076a58db12439979ead04c6eec56ab27b01333`; PR **#29** (sincronização documental anterior) integrado em `main@785ac3a549c1f435a105e27c75d34d4564413138`. **Migration #36 (`20261120220000_mvp13c_pix_financial_reconciliation.sql`, SHA-256 `10427A3FF58FD750CDD42E74C108C7C45C91036ABD70310FB2473A4A3FE9F749`) aplicada exclusivamente no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, 36/36)** após backup lógico recuperável testado em PostgreSQL 17.11. **API publicada manualmente no Dokploy** (`api2.kigula.dpdns.org`, deployment `sS_5kLoAvKC0RbMMzaFPg`, status `done`, commit `785ac3a5`, `autoDeploy=false`). **Painel administrativo publicado na Vercel** (`pedehub.vercel.app`, deployment `dpl_2RwptF3GZTZZBq1Ue7rDw2dhJdVc`, status `READY`, commit `785ac3a5`) com `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=true` **somente em Production**; storefront inalterado. **Homologação técnica da interface confirmada pelo usuário**, mas **homologação real do Mercado Pago, Pix online, split, 99Food e workers permanecem pendentes/desativados**.

- **Reconciliação idempotente sobre o ledger existente (`payment_charges` + `platform_commission_entries` + `payment_settlement_reconciliations`):** ingestão autoritativa de evidências financeiras do provedor separando estritamente valor bruto (`gross_cents`), comissão contratual (`commission_cents`), tarifa efetiva do gateway (`gateway_fee_cents`, `NULL` quando desconhecida), líquido estimado (`merchant_net_cents`), líquido efetivamente liquidado (`settled_merchant_net_cents`, exige `money_release_status='released'` + `money_release_date` válido, `NULL` caso contrário) e estornos parciais/totais (`refunded_cents`).
- **Ingestão de relatórios, deduplicação econômica e hardening de procedência:**
  - `reconcile_online_pix_settlement`: deduplicação econômica entre referências distintas, separação estrita entre reversões de estorno (`refund_online_pix_charge`) e ajustes de liquidação (`reconcile:<charge_id>:settled:%` / `:settled_adj:%`), preservação de estado liquidado contra evidência posterior incompleta (`NULL`), e `get_store_pix_reconciliation_summary` para agregação completa sem limitação a 200 registros.
  - Endpoints HTTP nunca aceitam prova financeira declarada pelo cliente (`POST /pix/charges/:chargeId/reconcile` bloqueado com `403`; `POST /pix/reconciliation/reports/ingest` força `sourceOrigin='manual_upload_fixture'` e bloqueia `provider_api_async_task`/`sandbox_synthetic_fixture` via HTTP).
  - RPCs `begin_pix_settlement_report_ingestion`, `ingest_pix_settlement_report_line` e `finalize_pix_settlement_report` exigem `payment_provider_accounts` autorizada para `provider_api_async_task`, validam correspondência estrita de `provider_code`, colocam `manual_upload_fixture` exclusivamente em quarentena (`unverified_manual_import`) sem alterar liquidações definitivas/ledger, e colocam em quarentena `unsupported_record_type` e `missing_gross_amount`.
  - Parser `parseMercadoPagoReleaseReportCsv` suporta RFC-4180 e rejeita layout de Dinheiro em Conta, moeda != `BRL`, datas inválidas, crédito/débito simultâneos e aritmética conflitante.
  - Painel **Conciliação Pix Online** em `apps/merchant-web/src/app/finance/reconciliation/pix-reconciliation-panel.tsx` protegido por `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=false` (padrão) e `FINANCE_MANAGE` para importação manual em quarentena.
- **Migration #36 (`supabase/migrations/20261120220000_mvp13c_pix_financial_reconciliation.sql`):** aplicada exclusivamente no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, **36/36**); self-hosted não migrado neste escopo. API Dokploy e painel Vercel atualizados; homologação externa do Mercado Pago ainda pendente.

### Evidências de homologação técnica da interface (21–22/11/2026)

- **API em execução:** `GET /api/health` retornou `200 {"status":"ok"}` no teste externo; endpoints Pix sem sessão retornaram `401`, não `404`. O histórico do Dokploy confirma a build do commit `785ac3a5`. O healthcheck não expõe SHA.
- **Testes isolados:** API MVP-13C `6/6`; Playwright com painel habilitado `2/2` e com flag desabilitada `1/1`; build do painel `47/47` páginas. Verificação de troca de loja e visibilidade por permissões no E2E isolado.
- **Banco DEV somente leitura:** 36/36 migrations; 3 tabelas da #36 com RLS ativo; 5 RPCs presentes, nenhuma executável diretamente por `anon` ou `authenticated`; zero cobranças Pix, contas de provedor, relatórios e conciliações na homologação.
- **Validação visual autenticada:** captura enviada pelo usuário mostra a seção **Conciliação Pix Online**, filtros, métricas zeradas, importação CSV em quarentena e estados vazios, sem erro visual. **O HTTP 200 da chamada autenticada `/api/payments/online/pix/reconciliation/overview` não foi registrado independentemente**; não declarar homologação ponta a ponta com provedor.
- **Ativação estritamente visual/administrativa:** flag `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED=true` na Vercel Production, com novo build. A importação manual CSV (`FINANCE_MANAGE`) persiste apenas evidência em quarentena, sem liquidação definitiva. Pix online, split, polling/recovery workers, 99Food e integrações financeiras continuam desligados. Nenhuma migration self-hosted, merge/deploy adicional ou alteração no PR #20 Draft.
- **Próximo gate:** homologação controlada do Mercado Pago com credenciais de teste, evidências reais de OAuth, Pix, webhook, reembolso, `application_fee`/split e Release Report antes de ativação operacional. Plano em `docs/MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md`.

## MVP-13B — Fundação Transacional Pix e Integração Mercado Pago (integrado na `main@71c31d5` — 20/11/2026)

PR **#26** integrado na `main@71c31d584c7c2e9d38c3cda93111eb0a0fbeb88d` e migration **#35** (`20261119120000_mvp13b_pix_payments_and_mercadopago_foundation.sql`, SHA-256 `EC4232D0FBEC6004A84F7536250B136A5B85C4B78FAA3E081223D9EB81B2A35A`) aplicada exclusivamente no **Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, 35/35)** após backup lógico validado por restauração. Todas as flags operacionais (`provider_enabled`, `tenant_enabled`, `pix_enabled`, `split_enabled`, `allow_ledger_receivable`) permanecem `false` (fail-closed) e `MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit` permanece `'unknown'` até homologação real com credenciais de teste.

- **Adapter e Registro Multi-Gateway (`apps/api/src/modules/payments/`):** `MercadoPagoPixProvider` implementando `PixPaymentProvider` (`POST /v1/payments` Pix com `X-Idempotency-Key`, `GET /v1/payments/{id}`, `POST /v1/payments/{id}/refunds` com `X-Render-In-Process-Refunds`, OAuth 2.0 + PKCE + `state`, validação HMAC-SHA256 `x-signature` + `x-request-id` + `data.id`), `PaymentProviderRegistry`, `payment-secrets.crypto.ts` (AES-256-GCM + AAD + rotação de chaves) e `PixPaymentsService` + `PixPaymentsController` + `PaymentWebhooksController`.
- **Migration #35 (`supabase/migrations/20261119120000_mvp13b_pix_payments_and_mercadopago_foundation.sql`):** `payment_provider_accounts`, `payment_charges`, `payment_provider_events`, `payment_provider_event_conflicts`, `payment_refund_operations`, `platform_commission_rules`, `platform_commission_rule_versions` (seed `pix_default_fixed` v1 = 20 centavos `BRL`), `platform_commission_entries`, RLS estrita e RPCs `SECURITY DEFINER` (`confirm_online_pix_charge`, `refund_online_pix_charge`, `claim_online_pix_event_recovery`, `apply_online_pix_event`, `complete_online_pix_refund`).
- **Documentação:** `docs/MVP13B_PIX_MERCADOPAGO_FOUNDATION.md`.

## MVP-13A — Fundação financeira, Split Pix e preparação do SaaS Admin (integrado na `main@3862d39` — 19/11/2026)

PR #25 integrado na `main@3862d392f8b5f05d15f75517796b2d68bdeca153` com CI aprovada. Escopo restrito a arquitetura, contratos puros e testes; **nenhuma capacidade foi ativada** (gateway, Pix online, split, cartão online, cobrança e assinaturas permanecem desligados por padrão; SaaS Admin completo permanece no **MVP-15**).

- **Estado consolidado da plataforma em 19/11/2026:** PRs **#19 (MVP-10 a 10.4)**, **#23 (MVP-12)** e **#24 (MVP-12.1)** integrados na `main` (`0b94be2c2f8b4e4ff7efaae0d6ec29a0a24a7e30`), Supabase DEV (`zuysaglsyixtxszmrlex`) sincronizado em **34/34 migrations** (iFood #34 permanece fora em PR #20 Draft), e deployments/aliases Vercel (`pedehub.vercel.app`, `cardapio-pedehub.vercel.app`) + API Dokploy (`api2.kigula.dpdns.org`) verificados para `0b94be2`.
- **Provedor prioritário (`payment-provider.ts`):** `mercado_pago` definido como `PREFERRED_PAYMENT_PROVIDER_CODE` em catálogo desacoplado (`adapterEnabled: false`), com suporte arquitetural a múltiplos provedores, `nativeSplit: 'unknown'` até testes específicos de Pix + `application_fee` e vínculo imutável da cobrança ao `providerCode` original mesmo após troca do provedor preferencial/tenant. Estratégia Mercado Pago (OAuth vendedor, credenciais em backend/cofre, `application_fee` 1:1, `X-Idempotency-Key`, webhooks autenticados e renovação de tokens) documentada com referências oficiais.
- **Comissão configurável (`pix-split.ts`):** regra versionável global e por tenant (`CommissionRuleVersion`: `feeType = 'fixed'`, `feeCents = 20` como valor inicial explícito sem fallback implícito em `computePixSplit`, validação contra versões conflitantes, vigência `effectiveFrom`, snapshot congelado com `effectiveFrom <= capturedAt` e validação de `tenantId`), bloqueio fail-closed de `ledger_receivable` sem aprovação comercial explícita (`allowLedgerReceivable`), isolamento estrito de eventos por `chargeId`/`providerCode`/`tenantId`, quarentena comutativa de webhooks duplicados conflitantes e permissão `platform:commissions:manage`. Cobrança automática do recebível sem split nativo permanece não implementada por depender de decisão comercial.
- **Auditoria & Monorepo:** inventário de `payment_records`, `payment_events`, `plans.price`, `subscriptions`, `EntitlementsService` (somente `status = 'active'`) e `super_admin` (papel legado de tenant); contratos `monetization.ts` e `saas-admin.ts` (RBAC `platform:*`, suporte seguro, tickets) sem preços ou limites reais definidos.
- **Documentação:** ADRs 13A-001 a 13A-007, diagramas, proposta de evolução de banco (sem migration), questões abertas e plano incremental em `docs/MVP13A_ARQUITETURA_PAGAMENTOS_E_MONETIZACAO.md`.

## MVP-12 / 12.1 — estabilização comercial e visibilidade operacional (integrado na `main@0b94be2` — 18–19/11/2026)

PRs #23 (MVP-12) e #24 (MVP-12.1) **integrados na `main` (`0b94be2c2f8b4e4ff7efaae0d6ec29a0a24a7e30`)** com migration `20261117213853` aplicada no DEV (**34/34**) e deployments Vercel/Dokploy verificados em 19/11/2026:

- **Precedência comercial (`enforce_storefront_operating_state`):** `manual_closed`, `manual_pause`, `exception_closed` e `scheduled_break` bloqueiam novos pedidos storefront mesmo quando `deliveryOutsideHoursPolicy` ou `pickupOutsideHoursPolicy` for `accept` (e `manual_closed`/`manual_pause` bloqueiam mesmo com `schedule_enforced=false`).
- **Pausas overnight (`validate_store_operating_break` e `operatingShiftSchema`):** validação em minutos absolutos relativos ao turno rejeita intervalos invertidos (`00:30–00:15` com `spansNextDay=true`), pausas fora dos limites do turno e sobreposições após a meia-noite, mantendo `23:30–00:15` (`spansNextDay=true`) e `00:30–01:00` (`spansNextDay=false`).
- **Isolamento visual multi-loja (`/settings/hours/page.tsx`):** invalidação imediata ao trocar tenant/loja, `AbortController` + guarda de sequência, bloqueio de salvamento durante carregamento e headers explícitos `tenantId`/`storeId`.
- **Gate fail-closed de isolamento e concorrência (`enforce_storefront_operating_state`):** transações com nível de isolamento diferente de `read committed` (como `REPEATABLE READ`) são rejeitadas fail-closed com `operating_state_requires_read_committed` (`ERRCODE = 'P0001'`) antes do lock/persistência, revertendo integralmente efeitos anteriores (`PERSISTED_AFTER_ROLLBACK=0`). Validado em PostgreSQL 17.11 descartável na base reconciliada `MAIN_33` (33 migrations da `main` + MVP-12, sem iFood #34), com `create_public_order` sob `READ COMMITTED` observando fechamento concorrente após o lock (`store_not_accepting_orders:manual_closed`) e teste `scheduled_break` incondicional (24h).
- **Validação reexecutada:** build monorepo (`exit 0`), `utils` 5/5, `contracts` 41/41, `permissions` 11/11, `api` 204/204, `run-operating-hours-isolated.cjs` (`MAIN_33`, `exit 0`), Playwright `E2E_MVP12_HOURS=1` 2/2 (`exit 0`), Playwright `E2E_MVP10_INTEGRATIONS=1` 4/4 (`exit 0`), `git diff --check` (`exit 0`). SHA-256 atualizado da migration: `673DD995290BD70A7C0E41620475F08FE08FA27E5710161D9105FE3A187CDCC9`.

- **99Food & iFood:** PR #19 (MVP-10 a 10.4) já integrado na `main`; polling e Financial API permanecem desativados por padrão. O PR #20 (iFood, migration #34) permanece Draft e não foi alterado.
- **Mapa:** a variável aprovada apontava para um endpoint de geocodificação, não para um Style JSON MapLibre; a resposta não possui `layers`. O editor agora valida `version`, `sources` e `layers`, informa a configuração inválida e usa somente um estilo local neutro para manter desenho/edição disponíveis, sem enviar localização a tiles públicos e sem habilitar `GEOGRAPHIC`.
- **Horários e Visibilidade Operacional (MVP-12 + 12.1):** migration `20261117213853_store_operating_hours_and_status.sql` aplicada no DEV (`34/34`), endpoint somente-leitura `/api/operating-hours/status` (`Permissions.STORE_VIEW`), indicador de disponibilidade no storefront, bloqueio explicado/tratamento de `409` no checkout e indicador permanente no painel/dashboard. Deployments e aliases Vercel (`pedehub.vercel.app`, `cardapio-pedehub.vercel.app`) + API Dokploy (`0b94be2`) verificados em smoke test público pós-publicação (19/11/2026).

Detalhes, lacunas, responsáveis e critérios de retomada: `docs/MVP12_COMMERCIAL_READINESS.md`.

## MVP-10.4 / Fase 2C.4 — 17/11/2026

Implementação local de leitura canônica dos demonstrativos, prevenção da segunda representação contábil, recuperação durável de pedidos posteriores e detalhe financeiro paginado. O trabalho anterior foi preservado. **DEV continua com 32 migrations aplicadas; a nova #33 (`20261117055214_mvp10_4_canonical_statement_financials.sql`) não foi aplicada remotamente.** Gate atual esperado: 33 locais/32 aplicadas, uma pendente, zero não rastreadas.

- Lista exibe conciliados/pendentes, contadores reais e status comercial; detalhe separa componentes efetivos, histórico, revisões, precedência e recebimentos, sem hashes/payloads/tokens.
- Fila transacional por tenant/loja/provider/ID oficial, acionada na importação e retomada pelo worker, sem novo upload; projeção soma eventos efetivos e preserva A → B → A, fontes superiores e ausência de liquidação por XLSX.
- API financeira oficial: apenas arquitetura e planejador puro local desativado por padrão. Sem client financeiro real, timers, jobs financeiros ou chamadas 99Food; ativação depende de contrato e autorizações próprios comprovados.
- Evidências e limites: [relatório da Fase 2C.4](docs/MVP10_4_2C4_REPORT.md) e [impacto/rollback da #33](docs/MVP10_4_2C4_MIGRATION33.md). Publicação, migration remota, recuperação histórica e push permanecem sujeitos a autorização separada. PR #19 mantido Draft, sem deploy ou merge nesta etapa.

## MVP-10.4 (Conciliação Financeira Oficial 99Food, Parser XLSX e Sessões Distribuídas) — 16/11/2026

Incremento implementado e validado localmente na branch `feat/mvp10-99food-selfservice-ux` (PR #19 contra `main`; **32 migrations aplicadas no Supabase Cloud DEV `zuysaglsyixtxszmrlex`**, incluindo a **#32, confirmada pelo migration gate somente-leitura em 17/11/2026**):

- **Fases 2A/2B (Migration #31 aplicada no DEV — `20261116030040_mvp10_4_official_financial_reconciliation.sql`):**
  - Extração tipada de componentes financeiros oficiais na API de pedidos da 99Food, persistência auditável multi-tenant (`marketplace_settlement_statements`, `marketplace_payout_batches`, `marketplace_settlement_entries`, `marketplace_financial_reconciliation_audits`), RPC `reconcile_external_order_financials` com precedência de fonte e separação estrita entre venda comercial, ganho demonstrado (`demonstrated_payout_cents`) e liquidação bancária confirmada (`confirmed_payout_cents`).
- **Fases 2C / 2C.1 / 2C.2 (Segurança de Upload, Parser XLSX Real 99Food e UI em 3 Blocos):**
  - Validação de upload (`statement-file-validator.ts`) contra ZIP bombs, macros, `xl/activeX/`, `xl/embeddings/`, `xl/externalLinks/`, assinaturas `MZ`/`ELF`, UTF-16 e CSV formula injection; bloqueio de JSON financeiro arbitrário enviado diretamente pelo navegador; parser OpenXML (`99food-xlsx-parser.ts`) homologado localmente para as 3 abas e 45 colunas oficiais (`A..AS`) preservando identificadores de 19 dígitos como texto, aritmética inteira em centavos e validação matemática por linha. Parser `99food_csv` mantido bloqueado com `422 OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED`.
  - Detalhe do pedido (`order-modals.tsx`) estruturado em 3 blocos financeiros (**Resumo do pedido**, **Demonstrativo do marketplace**, **Recebimento**) com badges de proveniência e sem mascarar `null` como `R$ 0,00`.
- **Fases 2C.3 / 2C.3.1 / 2C.3.2 / 2C.3.3 (Migration #32 + Integração do Runtime Distribuído — aplicada no DEV):**
  - Migration #32 (`20261116075914_mvp10_4_distributed_statement_sessions_and_incremental_dedup.sql`, SHA-256 `0B98CCF560FC583540BE39082917488A5A546ECE038882B1718C53E7B5D11BFA`) criando `marketplace_statement_import_sessions` com RLS, token de fencing por tentativa (`active_attempt_token`), lease de processamento para recuperação após queda, expiração persistida sem rollback, supersessão contábil `A -> B -> A` (`upsert_marketplace_settlement_entry_revision`) com granularidade por componente e precedência por `trust_level` em `reconcile_external_order_financials`.
  - `MarketplaceStatementsService`, `FinanceController` (`POST /finance/marketplace-statements/99food-xlsx/preview`, `POST /finance/marketplace-statements/confirm`, `GET /finance/marketplace-statements/sessions/:id`) e `/finance/reconciliation` integrados ponta a ponta ao fluxo distribuído sem expor tokens/hashes internos ao cliente e mantendo `confirmed_payout_cents = null` / `settled_at = null` para planilhas sem comprovante bancário.

## MVP-10.3 (Motor de Alertas Operacionais e Notificações Multi-Marketplace) — 15/11/2026

Incremento implementado e validado localmente na branch `feat/mvp10-99food-selfservice-ux` (PR #19 contra `main`; 30ª migration validada no Docker local e **ainda NÃO aplicada** no Supabase Cloud DEV):

- **Contratos e Banco Multi-tenant (`packages/contracts/src/notifications.ts`, `supabase/migrations/20261116000000_mvp10_3_operational_notifications_engine.sql` — 30ª migration local):**
  - Catálogo compartilhado de eventos operacionais (`order.created`, `order.ready`, `order.canceled`, `courier.arrived_at_store`, `integration.degraded`, `integration.recovered`), prioridades, origens agnósticas de provedor (`storefront`, `pos`, `99food`, `ifood`, `system`), 4 perfis sonoros (`classic_chime`, `bell_double`, `urgent_pulse`, `soft_marimba`) e helpers sem PII (`getOperationalVoiceAnnouncement`).
  - Migration #30 criando feed persistido de notificações operacionais, estado de leitura/ciência por alerta e preferências por `(user_id, tenant_id, store_id)`, com RLS, FKs compostas multi-loja `(tenant_id, store_id, order_id)` em `operational_notifications` e `(tenant_id, store_id, notification_id)` em `operational_notification_reads` (impedindo vínculo cruzado entre lojas do mesmo tenant), trigger transacional `AFTER INSERT OR UPDATE ON public.orders` com atomicidade estrita (qualquer falha na persistência de `operational_notifications` reverte a transação do pedido, evitando divergência silenciosa) e verificação dedicada via `scripts/postgis/verify-mvp10-3-notifications-migration.cjs`. **Estado no Supabase DEV (`zuysaglsyixtxszmrlex`):** permanece em **29 migrations aplicadas**; esta 30ª migration não foi promovida remotamente.
- **Backend (`NotificationsController`, `NotificationsService`, `OrdersService`, `IntegrationsService`):**
  - Endpoints `/api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/:id/acknowledge`, `POST /api/notifications/read-all` e `PUT /api/notifications/preferences` protegidos por escopo multi-loja/tenant e permissões RBAC (`@RequireModule('catalog')` e `ORDERS_VIEW`), com reconciliação ao ler notificações/preferências.
  - Entrega confiável do alerta de chegada (`courier.arrived_at_store`): `handleMarketplaceCourierArrivalSafe` diferencia rejeição determinística de falha recuperável de persistência; eventos `integration_events` (`failed`/`received`) aceitam retentativa idempotente na reentrega do webhook e em `reprocessEvent` sem duplicar pedidos ou lançamentos financeiros; `reconcilePendingMarketplaceCourierArrivalsSafe` recupera chegadas pendentes após restart no carregamento do feed; homologação restrita a evento assinado/verificado e pedidos com `delivery_ownership === 'marketplace'` (nunca generalizado para `merchant` ou `unknown`).
- **Motor Frontend de Alertas e Central no Cabeçalho (`order-alerts.ts`, `notification-center.tsx`, `merchant-admin-shell.tsx`, `orders/page.tsx`):**
  - `OrderAlertController` preserva integralmente o contrato `OrderCenterPreferences` de 6 chaves e adiciona 4 assinaturas sonoras Web Audio por evento, janela de *snooze* (`15 min` / `1 h`), detecção por watermark sem explosão sonora na carga inicial, deduplicação in-tab e entre abas (`BroadcastChannel` + `localStorage`), fila sequencial de voz em `pt-BR` sem PII com fallback sonoro e repetição limitada para pedidos `pending`.
  - Componente `NotificationCenter` montado no cabeçalho do `MerchantAdminShell` (popover no desktop e bottom-sheet responsivo no mobile, sem contêiner `backdrop-blur` prendendo posicionamento `fixed`), com badge de não lidas, filtros (`Todas`, `Não lidas`, `Críticas`), ações de leitura/ciência, deep-link seguro para `/orders?orderId=` sem reabertura após `Escape`/fechamento, estratégia controlada para aba oculta (polling 8s visível, polling reduzido a 30s em `document.hidden` apenas com alerta em background apto, *catch-up* imediato no `visibilitychange` e deduplicação entre abas de `Notification` nativa; UI honesta deixando explícito que requer aba aberta e não funciona com o navegador fechado sem Web Push) e modal `<ModalForm>` de preferências sincronizado bidirecionalmente com a Central de Pedidos.
- **Pendência de Homologação Mantida (Inalterada):**
  - A comparação financeira real de pedidos da 99Food (`merchant_funded_discount_cents` e `expected_payout_cents` contra extrato oficial) segue registrada como pendência de homologação em campo; nenhuma fórmula ou dado financeiro foi alterado no MVP-10.3.

## MVP-10.2B (Polimento Operacional, UX Profissional, Temas e Responsividade) — 15/11/2026

Incremento implementado na branch `feat/mvp10-99food-selfservice-ux` (PR #19 contra `main`; sem novas migrations SQL):

- **Redesign do Detalhe do Pedido + Proteção RBAC Dual (`OrdersController`, `OrdersService`, `order-modals.tsx`, `order-kanban.ts`):**
  - `OrderDetailModal` estruturado em blocos operacionais simples para atendente: **Cabeçalho operacional** (badge de status/plataforma, identificador curto, data/hora resumida, cliente e observações), **Itens do pedido**, **Entrega / Retirada**, **Pagamento operacional** (canal, status e ação clara na entrega/retirada via `formatOperationalPaymentPresentation`) e **Ações operacionais**.
  - Seção gerencial **"Detalhes financeiros e repasse"** inicia **colapsada por padrão** e é exibida **exclusivamente** para usuários com permissão `Permissions.FINANCE_VIEW` (`owner`, `admin`, `manager`). No backend (`GET /api/orders` e `GET /api/orders/:id`), `OrdersController`/`OrdersService` adotam defaults de menor privilégio (`canViewFinance = false`, `canViewAudit = false`), omitem campos gerenciais (`expected_payout_cents`, `confirmed_payout_cents`, `platform_commission_cents`, `platform_fee_cents`, `platform_net_cents`, `service_fee_cents`, `merchant_funded_discount_cents`, `platform_funded_discount_cents`, `financial_reconciliation_status`, `external_financial_snapshot`) e restringem `payment_records` à projeção operacional de cobrança (`id`, `method`, `status`, `amount_cents`) para papéis sem `FINANCE_VIEW`, e omitem `reason`, `changed_by_user_id`, `previous_driver_id`, `metadata` e `source` de `order_status_history` e `order_driver_assignments` para papéis sem `AUDIT_VIEW`.
  - **"Histórico do pedido"** inicia **colapsado por padrão** utilizando `formatSimpleOrderTimeline`, exibindo apenas etapas operacionais legíveis (`Pedido recebido`, `Pedido confirmado`, `Em preparo`, etc.) com data/hora amigável, sem expor motivos técnicos (`ORDER_CONFIRMED`, `"Hub de Integrações"`, códigos internos ou IDs de operador).
- **Auditoria Financeira 99Food Documentada e Pendência de Homologação (Sem Alteração de Dados ou Fórmulas):**
  - Confirmado em `Nine9FoodAdapter.normalize99FoodOrderPayload` que `subtotal_cents` espelha `price.order_price` (bruto de catálogo), `total_cents`/`customer_paid_cents` espelham `price.real_pay_price` (valor pago pelo cliente após cupons/subsídios da plataforma) e `expected_payout_cents` espelha `price.real_price` (repasse líquido estimado pela 99Food à loja após descontos da loja, taxas retidas e frete parceiro). O modal gerencial apresenta legenda explicativa honesta quando o pedido é de marketplace.
  - **Pendência de homologação:** validar com pedidos reais da 99Food em homologação/produção a comparação financeira contra o extrato oficial do parceiro — em especial a composição de desconto custeado pela loja (`merchant_funded_discount_cents`) e do repasse estimado (`expected_payout_cents`). Fórmulas e dados persistidos não foram alterados por ausência de evidência adicional.
- **Sinalização Calma de Catálogo Pendente:**
  - Substituídos avisos alarmantes (`"Produto não encontrado no cardápio"` / `"Resolver produto"` / `"Item s/ vínculo"`) por linguagem neutra e não bloqueante (`"1 item precisa ser associado"`, `"Vinculação de catálogo pendente"`, botão `"Associar produto"` e `"Item sem associação"` no KDS), deixando explícito que preparo e entrega seguem liberados.
- **Temas Claro/Escuro e Responsividade (`@saas/ui`, `merchant-web`):**
  - Páginas `/marketing/loyalty`, `/marketing/segments` e `/marketing/coupons` migradas integralmente para tokens semânticos de tema (`bg-card`, `bg-muted`, `border-border`, `text-foreground`, `text-muted-foreground`, `text-destructive`, `border-input`) e para o componente compartilhado `<ModalForm>`, além de cartões responsivos (`md:hidden`) para listagem de clientes no mobile.
  - `<ModalForm>`, `merchant-admin-shell.tsx`, `page-header.tsx`, `orders/page.tsx` e modais das telas `/cash`, `/payments`, `/finance/*`, `/customers`, `/inventory` e `/pos` ajustados para padrão bottom-sheet no mobile (`items-end sm:items-center`, `max-h-[92dvh] overflow-y-auto`, controles de som responsivos e zero overflow horizontal de `360px` a `1440px`).
- **Estado do Banco Supabase DEV (`zuysaglsyixtxszmrlex`):**
  - Migration `20261115180000_mvp10_2_external_order_reconciliation.sql` **aplicada e validada** no Supabase DEV (**29/29 migrations sincronizadas**).

## MVP-10.2 (Estabilização da Central de Pedidos, Reconciliação de Status 99Food e UX Operacional) — 14/11/2026

Incremento implementado localmente na branch `feat/mvp10-99food-selfservice-ux` (PR #19 contra `main`):

- **Reconciliação Externa Estritamente Transacional (`supabase/migrations/20261115180000_mvp10_2_external_order_reconciliation.sql`, `apps/api/src/modules/integrations/`):**
  - Migration aditiva local consolidada definindo `public.reconcile_external_marketplace_order_status` (`SECURITY DEFINER`, execução restrita a `service_role`, bloqueio `FOR UPDATE`, avanço monotônico por hierarquia de estágios para suportar saltos legítimos como `pending/accepted/preparing/ready -> delivered` ou `-> canceled`, proteção de estados terminais, baixa/estorno atômico e idempotente de estoque, cancelamento seguro de `payment_records` sem gerar estorno sintético em `payment_events` para pagamentos online de marketplace e registro único em `order_status_history` com `source = 'system'` sem loop de saída). Migration **já promovida** para o Supabase Cloud DEV (`29/29` migrations).
  - Fallback não-transacional via `service_role` removido de `IntegrationsService`: em ausência de RPC (`PGRST202`/`42883`) ou erro técnico de banco/estoque, o processamento falha de forma controlada (`ServiceUnavailableException`), preserva integridade do pedido/estoque/pagamento, mantém o evento recuperável (`failed`) e nunca envia `acknowledgment` prematuro no polling.
- **Logística Flex por Pedido e Bloqueio Seguro (`@saas/contracts`, `DeliveriesModule`, `OrdersModule`, Central de Pedidos):**
  - Responsabilidade logística por pedido persistida em `orders.delivery_ownership` (`'marketplace' | 'merchant' | 'unknown'`) com rastreabilidade (`delivery_ownership_source`, `delivery_ownership_evidence`). Removidas inferências globais por loja/origem ou fallback nominal `'Entrega 99Food'`.
  - `DeliveriesService` mantém somente pedidos `delivery_ownership === 'merchant'` em `awaitingAssignment`, isola pedidos `'unknown'` em `unknownOwnershipDeliveries` e bloqueia `assignDriver` para `'marketplace'` e `'unknown'`. Novo endpoint `PATCH /orders/:id/delivery-ownership` (`ORDERS_MANAGE`) permite classificação manual auditada na Central de Pedidos e em `/deliveries`.
  - `Nine9FoodAdapter`: mapeamento de `delivery_type` por pedido (`1` -> `'marketplace'`, `2` -> `'merchant'`, ausente/desconhecido -> `'unknown'`), preservação de `deliveryStatus === '130'` sem promover `'unknown'` para `'marketplace'` e extração estruturada de endereço com respeito a `privacy_protection`.
- **Separação Financeira, Pagamentos e Subsídios (`import_external_marketplace_order`, `confirm_order_payment`, `PaymentsService`, `FinanceService`, UI):**
  - Remoção da estimativa artificial de taxa de `12%` e da gravação de `others_fees.service_price` em `platform_fee_cents`. Separação estruturada de `service_fee_cents`, `platform_commission_cents`, `expected_payout_cents`, `confirmed_payout_cents`, `customer_paid_cents`, `amount_to_collect_cents` (incluindo `shop_paid_money` para COD com `delivery_type = 1`), `merchant_funded_discount_cents`, `platform_funded_discount_cents`, `collection_responsibility` e `external_payment_status`.
  - Precedência de `pay_channel` sobre `pay_type` e preservação honesta como `'unknown'` quando não reconhecido; `confirm_order_payment` bloqueia confirmação manual no caixa para `platform_online`, `collection_responsibility = 'marketplace'` ou `external_payment_status = 'unknown'`; `OrdersService.dashboardMetrics`, `PaymentsService` e `FinanceService` isolam pagamentos desconhecidos, recebíveis de repasse e subsídios de cupom da plataforma.
- **Central de Pedidos (`apps/merchant-web/src/app/orders/`):**
  - Preferências operacionais (`viewMode`, `showClosed`, `autoRefresh`, `soundEnabled`, `soundVolume`) persistidas em `localStorage` com chave isolada por `(userId, tenantId, storeId)`, sem erros de hidratação SSR.
  - Alerta sonoro comercial Web Audio com melodia de 6 notas, controle de volume, botões `"Testar som"` e `"Liberar áudio"`, desbloqueio automático no primeiro gesto do usuário quando bloqueado pelo navegador e deduplicação entre abas (`localStorage` + `BroadcastChannel`).
  - Kanban com largura confortável de colunas e rolagem horizontal (`md:overflow-x-auto`), cards clicáveis em toda a área com suporte a teclado (`Enter`/`Space`), isolamento de drag/seleção/botões, botão `"Despachar 99Food"` / `"Despachar iFood"` / `"Despachar entrega"`, selo `"Logística 99Food"` vs `"Logística não identificada"` e modal de detalhes com seções **Entrega**, **Pagamento** e **Financeiro** sem valores inventados (`"Não informado pela plataforma"`).
- **Gate Final Pré-Migration MVP-10.2 (Constraints + Cancelamento/Reembolso + Visibilidade de Pendências):**
  - Constraints em `public.orders` e `public.integration_external_orders` passam a ser removidas explicitamente pelo nome (sem `DROP` genérico por `LIKE`), preservando integralmente regras de retirada (`storefront`/`pos`), entrega direta por zona (`delivery_zone_id` + `delivery_zone_name`) ou área geográfica (`delivery_area_id`, aceitando `delivery_zone_name` nulo gerado pela `create_public_order`, com `delivery_address` e `delivery_fee_cents >= 0`) e particularidades legítimas de `99food` e `ifood`.
  - Cancelamento externo sem evidência oficial não gera mais estorno financeiro fictício: pedidos `platform_online` pagos e cancelados sem confirmação oficial ficam com `payment_status = 'canceled'`, `external_payment_status = 'refund_pending'` e `financial_reconciliation_status = 'refund_pending'` (evoluindo para `'refunded'` apenas mediante confirmação oficial); pedidos pagos na loja (`payment_status = 'paid'`) mantêm `payment_status = 'paid'` com `financial_reconciliation_status = 'refund_pending'` até o estorno real no caixa (`refund_order_payment`); pedidos não pagos ficam em `'canceled'` e pagamentos desconhecidos permanecem em `'unknown'`. Pendências `refund_pending` ficam visíveis e filtráveis em Contas a Receber (`/finance/receivables`), Conciliação (`/finance/reconciliation`) e no detalhe financeiro do pedido.
- **Validações locais executadas após os ajustes finais:**
  - `pnpm.cmd -r run build`: exit 0 (todos os pacotes, `@saas/api`, `@saas/storefront` e `@saas/merchant-web` compilados sem erros).
  - `pnpm.cmd test`: exit 0 (`packages/utils`, `packages/contracts`, `packages/permissions`, `apps/api` e `migration-gate` sem falhas).
  - `node --experimental-strip-types --test apps\merchant-web\src\app\orders\order-kanban.test.ts`: exit 0.
  - `node scripts/postgis/verify-mvp10-2-migration-upgrade.cjs`: exit 0 (`MVP10_2_UPGRADE_VERIFICATION_PASS` — upgrade real de 28 -> 29 migrations, preservação de constraints diretas/marketplace, fluxo real da RPC `create_public_order` em checkout geográfico, estorno de estoque e todos os cenários financeiros de cancelamento/reembolso).
  - `node scripts/postgis/run-http-integrated.cjs` (`P2_AUTH_E2E=1`): `E2E_MVP10_INTEGRATIONS=1` (2/2) e `E2E_MVP05_PAYMENTS_CASH=1` (1/1) exit 0 contra Docker PostGIS + migrations locais + API + Web.
- **Sequência Registrada na Entrega do MVP-10.2 — MVP-10.3 (entregue na sequência acima na mesma branch):**
  - Incremento posteriormente implementado nesta mesma branch `feat/mvp10-99food-selfservice-ux` conforme seção **MVP-10.3** no topo deste documento.

## MVP-10 (Hub de Integrações Externas — Prioridade 99Food) — 13/11/2026

Incremento implementado e validado localmente na branch `feat/mvp10-integrations-99food` (Draft PR contra `main`; migration ainda não aplicada no Supabase Cloud DEV):

- **Priorização Oficial do Hub (`docs/ROADMAP.md`, `docs/MODULOS.md`, `docs/INTEGRATIONS_99FOOD.md`):**
  - Ordem oficial: (1) **99Food**, (2) iFood, (3) Gateways de pagamento/Pix dinâmico, (4) Impressoras térmicas ESC/POS.
- **Migration Local (`supabase/migrations/20261115120000_integrations_hub_99food.sql` — 28ª migration):**
  - 6 tabelas criadas com RLS e `REVOKE ALL FROM PUBLIC, anon, authenticated`: `integration_connections`, `integration_product_mappings`, `integration_external_orders`, `integration_events`, `integration_sync_jobs`, `integration_audit_logs`.
  - Evolução aditiva em `orders`, `order_items` e `order_item_modifiers` (`orders_source_check` permitindo `'99food'`, vínculo externo idempotente e sinalização de itens não mapeados sem substituição silenciosa).
  - RPC `SECURITY DEFINER` `import_external_marketplace_order` para importação transacional idempotente e compatível com `apply_order_inventory_consumption`.
- **Backend NestJS (`IntegrationsModule`), Contratos Zod e RBAC/Entitlements:**
  - Contratos em `packages/contracts/src/{integrations.ts,orders.ts,kds.ts}`.
  - Permissões `integrations:view`, `integrations:manage`, `integrations:sync` em `packages/permissions/src/index.ts`.
  - `EntitlementsGuard` atualizado com dependência `integrations -> orders`.
  - `Nine9FoodAdapter` + `IntegrationsService` + `IntegrationsController` + `IntegrationsWebhookController` (`POST /api/public/integrations/99food/webhook/:connectionId` com validação HMAC-SHA256 sobre `rawBody`, polling/reconciliação, fila de saída transacional, proteção de segredos e prevenção de loops).
- **Merchant Web (`apps/merchant-web`):**
  - Seção `Integrações` na sidebar (`/integrations`, `/integrations/99food`, `/integrations/events`, `/integrations/mappings`) e selos `99Food` na Central Kanban (`/orders`) e no KDS (`/kds`).

## MVP-09 (Marketing, CRM e Fidelidade) — 13/11/2026

Incremento concluído, auditado e integrado à branch `main` via Pull Request #17 (merge commit `9cc812a1a5aa3e0a968a2f5e6ccefa7f501a84dc`):

- **Migration Aplicada no DEV (`supabase/migrations/20261114120000_marketing_crm_loyalty.sql`):**
  - Aplicada no Supabase Cloud DEV `zuysaglsyixtxszmrlex` via Supabase CLI oficial (`supabase db push --remote`).
  - Total de 27/27 migrations sincronizadas com zero pendências e zero drift auditadas pelo `migration-gate`.
  - 9 tabelas multi-tenant/store criadas e ativas com RLS e `REVOKE ALL FROM PUBLIC, anon, authenticated`: `coupons`, `coupon_redemptions`, `cashback_settings`, `cashback_transactions`, `loyalty_points_settings`, `loyalty_rewards`, `loyalty_points_transactions`, `marketing_campaigns`, `marketing_audit_logs`.
  - Extensão aditiva em `orders` (`coupon_id`, `coupon_code`, `cashback_redeemed_cents`, `points_reward_id`, `points_redeemed`, `promotion_snapshot`) e atualização de `orders_discount_cents_check` preservando os 598 pedidos históricos intactos.
  - 4 RPCs `SECURITY DEFINER` ativas com acesso exclusivo para `service_role`: `create_public_order`, `create_pos_order`, `accrue_order_loyalty`, `reverse_order_loyalty` (crédito FIFO exclusivamente após pagamento confirmado e estorno automático em cancelamentos/reembolsos).
- **Backend NestJS (`MarketingModule`), Contratos Zod e RBAC/Entitlements:**
  - Contratos compartilhados em `packages/contracts/src/{marketing.ts,orders.ts,pos.ts}`.
  - Permissões `crm:view`, `crm:manage`, `loyalty:view`, `loyalty:manage` em `packages/permissions/src/index.ts`.
  - `EntitlementsGuard` atualizado com dependência `crm_loyalty -> orders`.
  - Motor único de validação e cálculo de cupons (`coupon-engine.ts`) integrado a `/api/public/menu/:tenantSlug/:storeSlug/{coupons/validate,orders}`, `/api/pos/{quote,orders,customers/:customerId/loyalty,rewards}`, `/api/payments/:orderId/{confirm,refund}` e `/api/marketing/*`.
- **Storefront e Merchant Web (`apps/storefront` e `apps/merchant-web`):**
  - Checkout público com validação e aplicação de cupom promocional e recálculo integral no servidor.
  - PDV (`/pos`) com aplicação de cupom, consulta de saldo de cashback/pontos do cliente selecionado e resgate de cashback/recompensas.
  - Painel administrativo `Marketing & Fidelidade` (`/marketing`, `/marketing/coupons`, `/marketing/loyalty`, `/marketing/segments`) + carteira de fidelidade no histórico de clientes (`/customers`).

## MVP-08 (Gestão Financeira Avançada e DRE Operacional + Correção Monetária) — 13/11/2026

Incremento concluído, auditado e integrado à branch `main` via Pull Request #15:

- **Migration Aplicada no DEV (`supabase/migrations/20261114010000_finance_and_dre.sql`):**
  - Aplicada no Supabase Cloud DEV `zuysaglsyixtxszmrlex` via Supabase CLI oficial (`supabase db push`).
  - Total de 26/26 migrations sincronizadas com zero pendências e zero drift auditadas pelo `migration-gate`.
  - 7 tabelas criadas e ativas com RLS e `REVOKE ALL FROM anon, authenticated`: `finance_categories`, `finance_payables`, `finance_payable_settlements`, `finance_manual_receivables`, `finance_receivable_settlements`, `finance_reconciliations`, `finance_audit_logs`.
  - 6 RPCs `SECURITY DEFINER` ativas com acesso exclusivo para `service_role`: `ensure_default_finance_categories`, `settle_finance_payable`, `cancel_finance_payable`, `settle_finance_manual_receivable`, `cancel_finance_manual_receivable`, `reconcile_order_payment`.
  - 598 pedidos históricos preservados intactos.
- **Correção Monetária Consolidada (`@saas/utils`, `/cash`, `/payments`):**
  - Adicionado `formatCurrencyCentsBRL` em `packages/utils/src/formatters.ts` e corrigida a exibição de centavos em `apps/merchant-web/src/app/cash/page.tsx` e `apps/merchant-web/src/app/payments/page.tsx`.
- **Backend NestJS (`FinanceModule`), Contratos Zod e RBAC/Entitlements:**
  - Contratos compartilhados em `packages/contracts/src/finance.ts`.
  - Permissões `finance:view` e `finance:manage` habilitadas para `super_admin`, `owner`, `admin` e `manager` em `packages/permissions/src/index.ts`, mantendo bloqueio para `cashier`, `attendant`, `kitchen` e `driver`.
  - `EntitlementsGuard` atualizado com dependência `finance -> orders`.
  - Endpoints `/api/finance/{overview,categories,payables,receivables,reconciliation,cash-flow,dre}` integrando pedidos/pagamentos (MVP-05), PDV (MVP-06) e snapshots de CMV em `order_inventory_consumptions` (MVP-07) sem recálculo retroativo e sem dupla contagem de compras de estoque.
- **Interface Administrativa (`apps/merchant-web`):**
  - Seção `Financeiro` na sidebar (`MerchantAdminShell` + `AdminLayoutBoundary`) com 6 rotas: `/finance`, `/finance/payables`, `/finance/receivables`, `/finance/reconciliation`, `/finance/cash-flow` e `/finance/dre`.
- **Validações Locais:**
  - `pnpm.cmd -r run build` e `pnpm.cmd test` aprovados.
  - Suíte E2E integrada `E2E_MVP08_FINANCE=1` (`mvp08-finance-and-dre.spec.cjs`, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0`) aprovada em container PostgreSQL/PostgREST/GoTrue descartável.

## MVP-07 (Controle de Estoque e Ficha Técnica) — 13/11/2026

Incremento concluído, auditado e integrado à branch `main` via Pull Request #14 (merge commit `215c31e69f28a1ee7017bb537532fbd30aa02bc1`):

- **Migration Aplicada no DEV (`supabase/migrations/20261113180000_inventory_and_recipes.sql`):**
  - Aplicada no Supabase Cloud DEV `zuysaglsyixtxszmrlex` via Supabase CLI oficial (`supabase db push --remote`).
  - Total de 25/25 migrations sincronizadas com zero pendências e zero drift auditadas pelo `migration-gate`.
  - 6 tabelas criadas e ativas: `inventory_ingredients`, `inventory_store_balances`, `inventory_recipes`, `inventory_recipe_items`, `inventory_movements`, `order_inventory_consumptions`.
  - Coluna `store_order_settings.inventory_block_on_insufficient` ativa.
  - 6 RPCs ativas (`inventory_unit_factor_milli`, `record_inventory_movement`, `apply_order_inventory_consumption`, `reverse_order_inventory_consumption`, `transition_order_status`, `create_pos_order`) com acesso exclusivo para `service_role`.
  - 598 pedidos históricos preservados intactos.
- **Backend NestJS (`InventoryModule`), Contratos e RBAC/Entitlements:**
  - Contratos Zod em `packages/contracts/src/inventory.ts` com conversões inteiras em milésimos (`g <-> kg`, `ml <-> l`).
  - Permissões granulares em `packages/permissions/src/index.ts` (`inventory:view`, `inventory:manage`, `inventory:adjust`).
  - `EntitlementsGuard` com dependência `inventory -> catalog`.
  - Conflito `insufficient_inventory` mapeado para `409 ConflictException` em pedidos e PDV.
- **Interface Administrativa (`apps/merchant-web`):**
  - Painel `/inventory` integrado ao `MerchantAdminShell` com abas `Visão geral`, `Ingredientes`, `Estoque & Movimentações` e `Fichas técnicas`, e controle de política de bloqueio por loja.
- **Validações e Merge:**
  - Pull Request #14 merged na `main` (`215c31e69f28a1ee7017bb537532fbd30aa02bc1`).
  - Suítes unitárias (131/131) e E2E em Docker aprovadas.

## MVP-06 (Operações de Loja: PDV de Balcão e KDS de Cozinha) — 13/11/2026

Incremento concluído, auditado e integrado à branch `main` via Pull Request #13 (merge commit `86933c55467d98fc50af9b8ec1c146cc08ad8d1a`):

- **Migration Aditiva Aplicada no DEV (`supabase/migrations/20261113120000_pos_and_kds_operations.sql`):**
  - Aplicada no Supabase Cloud DEV `zuysaglsyixtxszmrlex` via Supabase CLI oficial (`supabase db push --remote`).
  - Total de 24/24 migrations sincronizadas com zero pendências e zero drift auditadas pelo `migration-gate`.
  - RPC `public.create_pos_order` ativa, com `SECURITY DEFINER`, `search_path = ''`, `EXECUTE` exclusivo para `service_role` e acesso revogado para `anon` e `authenticated`. Preservada a integridade de todos os 598 pedidos históricos.
  - Bloco transacional `BEGIN; ... COMMIT;` compatibilizando pedidos presenciais sem cliente cadastrado (`orders.customer_id` e `orders.customer_phone` anuláveis — zero criação de cliente fictício), rastreabilidade de canal (`orders.source IN ('storefront', 'pos')`) e operador (`orders.created_by_user_id`), campo `order_items.notes` (`<= 300` caracteres) e índice parcial `orders_kds_active_idx` para fila ativa do KDS.
  - RPC `public.create_pos_order`: criação transacional atômica e idempotente de pedido no balcão já com `operational_status = 'accepted'`, registro de pagamento opcional (exigindo sessão de caixa aberta para recebimentos confirmados em dinheiro), cálculo de troco no servidor, histórico inicial de status e detecção de divergência idempotente (`idempotency_key_mismatch`).
- **Backend NestJS (`PosModule` e `KdsModule`), Contratos e RBAC/Entitlements:**
  - Contratos Zod compartilhados em `packages/contracts/src/{pos.ts,kds.ts}`.
  - Permissões granulares em `packages/permissions/src/index.ts` (`pos:access`, `pos:create_order`, `kds:view`, `kds:update_status`) e controle de papéis (`cashier` opera PDV sem KDS; `kitchen` opera KDS sem PDV; `driver` bloqueado em ambos).
  - `EntitlementsGuard` atualizado com `MODULE_DEPENDENCIES` (`pos` e `kds` exigem módulo `orders` habilitado no plano).
  - Endpoints `/api/pos/{catalog,customers,quote,orders}` com recálculo integral de preço no servidor (incluindo `price_override_cents` da loja e regras de `free_quantity` em modificadores) e `/api/kds/orders{,/:id,/:id/status}` sincronizados com `OrdersService` e bloqueio de concorrência (`409 ConflictException`).
  - Limitação explícita documentada em `PosService` (`capabilities.fractionalPizzaEnabled: false`) e exibida no `/pos`: pizzas fracionadas multi-sabores (`RN-020`) dependem de modelo próprio de precificação no catálogo e permanecem fora deste escopo sem simulação artificial.
- **Interface Administrativa (`apps/merchant-web`):**
  - `/pos`: PDV de balcão ágil com busca/filtros de categoria, modal de variações/complementos e observações por item, busca opcional de cliente cadastrado ou atendimento avulso (walk-in), cálculo de troco, vínculo ao status do caixa aberto e autorização explícita antes de marcar Pix/Cartão como pagos.
  - `/kds`: monitor em tempo real para preparação (`accepted -> preparing -> ready`), filtro de modalidade, cronômetro de espera com alertas visuais, polling contínuo com `AbortController`/visibilidade de aba e exibição de modificadores e observações por item/pedido.
  - Integração do `MerchantAdminShell` (visibilidade condicional dos menus conforme entitlements e permissões) e exibição de `item.notes` no modal de `apps/merchant-web/src/app/orders/order-modals.tsx`.
- **Validações do Incremento e Merge Concluído:**
  - Pull Request: [#13 — feat(ops): MVP-06 — PDV de Balcão e KDS de Cozinha](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/13) — **MERGED** na branch `main` (merge commit `86933c55467d98fc50af9b8ec1c146cc08ad8d1a`).
  - `pnpm.cmd -r run build` aprovado (`exit 0`).
  - `pnpm.cmd test` aprovado (`exit 0`): `packages/utils` (4/4), `packages/contracts` (33/33), `packages/permissions` (7/7), `apps/api` (126/126) e `migration-gate` (7/7).
  - Suítes E2E em Docker PostgreSQL/PostgREST/GoTrue descartável aprovadas: `E2E_MVP06_POS_KDS=1` (`mvp06-pos-kds.spec.cjs`, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0`) e regressão `E2E_MVP05_PAYMENTS_CASH=1` (`P2_AUTH_LOCAL_E2E_EXIT_CODE=0`).

## MVP-05 (Gestão de Pagamentos, Fechamento de Caixa e Idempotência End-to-End) — 13/11/2026

Incremento concluído, auditado e integrado à branch `main` via Pull Request #12 (merge commit `9a1d0847c5756856897f37071d5357077b737a8e`):

- **MVP-05A: Gestão de Pagamentos e Conciliação Operacional:**
  - Estados financeiros operacionais: `pending`, `paid`, `canceled`, `refunded`. Pedido criado não é pagamento liquidado.
  - Confirmação manual de recebimentos em dinheiro, Pix e cartão, exigindo estritamente sessão de caixa aberta para recebimentos em dinheiro e calculando o troco corretamente (líquido = `orders.total_cents` na gaveta física, sem inflar com troco devolvido).
  - Transacionalidade atômica via RPCs no PostgreSQL (`confirm_order_payment`, `refund_order_payment`) sincronizando síncrona e consistentemente `orders.payment_status`, `payment_records.status` e gerando trilha auditável em `payment_events`.
  - Proteção contra confirmações e estornos concorrentes (`FOR UPDATE`) com **revalidação pós-lock** de idempotência: requisições paralelas com a mesma chave retornam `replayed: true` (HTTP 201) sem conflito `409` indevido, e reutilização com payload divergente rejeita com `400` (`idempotency_key_mismatch`).
  - Bloqueio estrito de pagamento em pedidos já cancelados operacionalmente (`cannot_pay_canceled_order`, `PT409`).
  - Estorno auditável exigindo motivo detalhado (mínimo de 3 caracteres) e vínculo ao caixa quando efetuado em espécie, com suporte a estorno *cross-session* (debitado da sessão aberta no momento da devolução física, preservando a integridade da sessão fechada original).
- **MVP-05B: Operação de Caixa e Movimentações Financeiras:**
  - Tabelas versionadas: `public.cash_sessions`, `public.cash_movements`, `public.payment_events` com RLS ativado, integridade referencial com `stores` e isolamento multi-tenant/multi-loja.
  - Garantia estrita no banco de dados de **no máximo uma sessão de caixa aberta por loja simultaneamente** via índice parcial `cash_sessions_single_open_idx` (`WHERE status = 'open'`).
  - RPCs transacionais:
    - `open_cash_session`: abertura com registro de operador, fundo de troco inicial, notas e revalidação pós-lock.
    - `add_cash_movement`: suprimentos (`supply`) e sangrias (`bleed`), bloqueando sangria que exceda o saldo físico disponível em dinheiro no caixa e revalidando chave de idempotência após o lock.
    - `close_cash_session`: cálculo soberano do saldo esperado no servidor (`abertura + vendas_dinheiro - estornos_dinheiro + suprimentos - sangrias`), conferência com valor contado pelo operador, apuração de diferença (`difference_cents`) e obrigatoriedade incondicional de justificativa (`difference_reason`) caso haja sobra ou quebra. Pix e cartão entram nas métricas eletrônicas consolidadas sem afetar o saldo físico.
    - `get_cash_session_metrics`: agregação direta no banco, imune a truncamento em volumes elevados.
- **Compatibilidade com Pedidos Legados do Banco DEV:**
  - Diagnosticados 408 pedidos existentes no Supabase DEV sem registros em `payment_records`.
  - Em `transition_order_status`: cancelamento de pedidos não pagos sem registro financeiro prévio agora executa upsert atômico em `payment_records` (`status = 'canceled'`), garantindo que o registro em `payment_events` satisfaça a FK sem violar integridade referencial e sem exigir backfill destrutivo.
  - Em `confirm_order_payment`: pedidos legados sem registro têm `payment_records` instanciado transacionalmente antes da liquidação.
  - Em `PaymentsService.listAdmin`: removido join restritivo `!inner`, exibindo pedidos legados com seus estados reais na Central de Pagamentos.
- **Idempotência no Frontend Administrativo (`merchant-web`):**
  - Implementado padrão de chave de idempotência por intenção em [`apps/merchant-web/src/app/cash/page.tsx`](apps/merchant-web/src/app/cash/page.tsx) e [`apps/merchant-web/src/app/payments/page.tsx`](apps/merchant-web/src/app/payments/page.tsx).
  - Gera UUID `crypto.randomUUID()` na intenção, reutiliza a mesma chave em retries de falha de rede/timeout, invalida e renova caso dados do formulário sejam alterados, e limpa a chave após sucesso ou cancelamento do modal.
- **Auditoria de Migrations e Gate de Migrations:**
  - Migration: `supabase/migrations/20261112230000_payments_and_cash_management.sql`.
  - Transacionalidade comprovada: envolvida explicitamente em bloco atômico `BEGIN; ... COMMIT;` (comprovado em banco descartável com rollback integral de 100% dos artefatos em caso de erro).
  - Escopo DDL: 3 tabelas (`cash_sessions`, `cash_movements`, `payment_events`) e exatamente **7 RPCs** (`confirm_order_payment`, `refund_order_payment`, `open_cash_session`, `add_cash_movement`, `close_cash_session`, `get_cash_session_metrics`, `transition_order_status`).
  - Hash SHA-256 verificado: `C9385E8FEFF35C0AEC0DE63B22EC352916B7DB429A42E8D1443EAFBED856896E`.
  - Snapshot de segurança pré-migração: gerado via `scripts/backup-dev-snapshot.cjs`, validado via restore isolado em container `saas-03c4-backup-restore` (`mismatches: []`, 0 divergências).
  - Aplicação remota controlada no Supabase DEV (`zuysaglsyixtxszmrlex`) executada com sucesso via `supabase db push --remote --skip-vault --yes` (exit code 0).
  - Execução pós-migração de `node scripts/migration-gate.cjs --target=dev`: **23 migrations no repositório, 23 aplicadas no Supabase Cloud DEV, 0 pendentes, 0 não rastreadas**, status `[OK] HISTÓRICO DE MIGRATIONS SINCRONIZADO` (exit code `0`).
  - Auditoria estrutural e de segurança pós-aplicação no DEV: RLS habilitado nas 3 tabelas financeiras, anon e authenticated com acesso revogado, service_role com acesso operacional, todas as 7 RPCs com SECURITY DEFINER e EXECUTE restrito a service_role (PUBLIC/anon/authenticated bloqueados). Preservada a integridade dos 598 pedidos anteriores e compatibilidade com os 408 pedidos legados sem `payment_records`.
- **Validações Completas do MVP-05 e Pull Request #12 Integrado:**
  - Pull Request: [#12 — feat(finance): MVP-05 — Pagamentos, Gestão de Caixa e Idempotência End-to-End](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/12) — **MERGED** na branch `main` (merge SHA `9a1d0847c5756856897f37071d5357077b737a8e`).
  - Estado de merge: `mergeable: true`, zero conflitos com a `main`.
  - Builds de produção: `pnpm.cmd --filter api build` (exit 0), `pnpm.cmd --filter merchant-web build` (exit 0, 29 rotas), `pnpm.cmd --filter @saas/storefront build` (exit 0, 4 rotas).
  - Suíte de testes offline da API: **113/113 testes passando** (`exit 0`), incluindo cobertura de concorrência com mesma chave pós-lock, pedidos legados sem `payment_records`, concorrência e estornos.
  - Teste E2E integrado Playwright com PostGIS local descartável: **1/1 passed (`2.0m`)** (`P2_AUTH_LOCAL_E2E_EXIT_CODE=0`), validando o ciclo financeiro completo, pedidos legados, concorrência, idempotência e interface web.
- **Estado do Deploy do Storefront na Vercel:**
  - Deployment `dpl_5sBKFAJ7C2hpLiepfC81Xaxc2yNL` confirmado **READY** em produção na branch `main` (`bfcad765`).
  - Vercel detectou Next.js 15.5.28 e orquestração Turborepo, compilando `@saas/storefront` com sucesso mantendo Root Directory `null`.
  - Paridade total de ambiente: Node.js 26.x e pnpm 12.16.1 idênticos entre o ambiente local e a infraestrutura da Vercel.

## MVP-04 (Gestão de Clientes e Histórico de Compras + Gate Permanente de Migrations) — 12/11/2026

Incremento concluído na branch local `feat/mvp04-customer-management` em `C:\Projetos\Sistema-SaaS` (criada a partir da `main` atualizada por fast-forward `8bd2566d5b2f1eb71b701d19d531975076e9ae6d`):

- **Gate Permanente de Migrations (`scripts/migration-gate.cjs`, `docs/OPERATIONAL_MIGRATIONS_GATE.md`):**
  - Adicionado mecanismo reutilizável e estritamente somente-leitura para comparar as migrations versionadas no repositório (`supabase/migrations/*.sql`) com o histórico de migrations aplicadas no banco de dados alvo (`supabase_migrations.schema_migrations`).
  - Suporta verificação explícita do ambiente remoto DEV (`--target=dev`, validando o projeto `zuysaglsyixtxszmrlex` via conexão segura com `supabase-ca.crt` e container Docker `postgres:17.11-bookworm`) e de ambientes locais descartáveis (`--target=local`), com opção programática `--json`.
  - Mascaramento rigoroso de senhas e connection strings nos logs; sem exposição de privilégios `service_role` para as aplicações frontend.
  - Bloqueio automático de declaração de prontidão do ambiente (exit code `1`) quando há schema obrigatório pendente.
  - Documentado o procedimento completo de promoção de migrations para DEV e Produção em [`docs/OPERATIONAL_MIGRATIONS_GATE.md`](docs/OPERATIONAL_MIGRATIONS_GATE.md).
- **Auditoria de Migrations no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`):**
  - Total de migrations versionadas no código: **22**.
  - Total de migrations aplicadas no banco DEV: **22** (histórico de migrations sincronizado).
  - As 3 migrations anteriormente pendentes foram promovidas ao DEV pelo proprietário:
    1. `20261112010000_team_invitations_and_management.sql` (P3A — Gestão de Equipe, Convites e Proteção de Último Proprietário).
    2. `20261112020000_driver_assignments_and_delivery_ops.sql` (P3B — Gestão de Entregadores e Atribuições Operacionais).
    3. `20261112120000_geographic_checkout_foundation.sql` (03C.5A — Fundação do Checkout Geográfico e Cotações PostGIS).
  - Migrations pendentes: **0**.
  - Schema drift / migrations untracked no banco: **0**.
  - Validação via `node scripts/migration-gate.cjs --target=dev`: **Aprovado com exit code 0 (`STATUS: HISTÓRICO DE MIGRATIONS SINCRONIZADO (22/22)`)**.
  - Estado de implantação remota: nenhuma migration nova foi necessária para o MVP-04. A API e o frontend do MVP-04 ainda não foram implantados remotamente no Dokploy/Vercel (aguardando PR Draft e release). O provedor Geoapify comercial permanece aguardando chave oficial em gate separado.
- **Módulo de Gestão de Clientes e Histórico de Compras (`@saas/contracts`, `@saas/permissions`, `@saas/api`):**
  - Reutilizada a infraestrutura existente de `public.customers` e `public.orders`, mantendo a unicidade `(tenant_id, phone)` e o vínculo `orders.customer_id`. Nenhuma nova migration foi necessária.
  - Adicionada permissão `Permissions.CUSTOMERS_VIEW` (`customers:view`) em [`packages/permissions/src/index.ts`](packages/permissions/src/index.ts), atribuída a `super_admin`, `owner`, `admin` e `manager`, bloqueando entregadores (`driver`), cozinha (`kitchen`) e outros papéis operacionais.
  - Criados contratos Zod e tipos em [`packages/contracts/src/customers.ts`](packages/contracts/src/customers.ts) (`customersQuerySchema`, `CustomerSummary`, `CustomerOrderSummary`, `CustomerDetail`, `CustomerOverviewMetrics`, `CustomersListResponse`).
  - Implementado `CustomersService` em [`apps/api/src/modules/customers/customers.service.ts`](apps/api/src/modules/customers/customers.service.ts) e `CustomersController` em [`apps/api/src/modules/customers/customers.controller.ts`](apps/api/src/modules/customers/customers.controller.ts), protegidos por `AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard` e `EntitlementsGuard`.
  - Agregação real de métricas no servidor (pedidos totais, pedidos válidos, cancelamentos, volume total em pedidos não cancelados e ticket médio por cliente na loja ativa), sem expor PII nos logs e sem confundir volume de pedidos gerados com pagamentos liquidados.
  - Busca de clientes por nome ou dígitos do telefone, filtros de período (`7d`, `30d`, `90d`, `180d`, `all`) e frequência (`new`, `recurrent`, `inactive`, `all`), com paginação backend e endpoint `/api/customers/:id` retornando histórico cronológico de pedidos (`order_number`, modalidade, itens, valor e status operacional).
- **Interface Administrativa em `/customers` (`@saas/merchant-web`):**
  - Desenvolvida a página [`apps/merchant-web/src/app/customers/page.tsx`](apps/merchant-web/src/app/customers/page.tsx) com Cards de resumo, tabela responsiva, busca em tempo real com debounce, seletores de filtro, paginação, Drawer modal de detalhes com histórico cronológico de compras, estados de loading/error/empty e suporte a tema Claro/Escuro.
  - Adicionado item "Clientes" na navegação da Sidebar em [`merchant-admin-shell.tsx`](apps/merchant-web/src/components/merchant-admin-shell.tsx) sob a seção "Operação" (visível apenas para usuários com `CUSTOMERS_VIEW`) e integrado ao [`admin-layout-boundary.tsx`](apps/merchant-web/src/components/admin-layout-boundary.tsx).
- **Validações do MVP-04:**
  - `pnpm.cmd -r run build` aprovado (`exit 0`), compilando todos os 11 pacotes e apps (`merchant-web` com 27 rotas).
  - `pnpm.cmd test` aprovado com **137 testes unitários/offline** (**0 falhas**):
    - `packages/contracts`: **25/25** (incluindo schemas de consulta e limites de clientes).
    - `packages/permissions`: **6/6** (incluindo isolamento RBAC de `CUSTOMERS_VIEW`).
    - `packages/utils`: **4/4** (formatadores monetários e telefônicos BRL).
    - `apps/api`: **98/98** (incluindo suíte completa de `CustomersService` e `CustomersController`).
    - `scripts/migration-gate.test.cjs`: **4/4** (sincronização, detecção de pendências, drift e sanitização).
  - `node scripts/migration-gate.cjs --target=dev` executado com sucesso: confirmou 22 de 22 migrations aplicadas no Supabase Cloud DEV, zero pendências e declarou o ambiente pronto (exit code `0`).
  - `P2_AUTH_E2E=1 E2E_MVP04_CUSTOMERS=1 node scripts/postgis/run-http-integrated.cjs` (**1 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0` em [`mvp04-customers.spec.cjs`](apps/merchant-web/e2e/mvp04-customers.spec.cjs)): validou criação de pedidos públicos com associação `customer_id`, autenticação UI, navegação via Sidebar, cards de resumo, listagem de clientes, busca por nome e telefone, filtro de frequência, abertura do modal de histórico cronológico de pedidos e isolamento multiloja em container descartável PostGIS.

## 03C.5B (Geoapify e Checkout Geográfico) — 12/11/2026

Incremento concluído na branch local `feat/03c5b-geoapify-integration` em `C:\Projetos\Sistema-SaaS` (criada a partir de `feat/03c5a-geographic-checkout-foundation` `5d6d048a7b9493365aaaad202b1254684ede166a`; nenhuma nova migration SQL foi necessária):

- **Adaptador `GeoapifyGeocodingProvider` (`@saas/api`, `@saas/contracts`):** implementado em [`geocoding.provider.ts`](apps/api/src/modules/orders/geocoding.provider.ts) reutilizando a interface `GeocodingProvider` da `03C.5A`, consumindo `/v1/geocode/autocomplete` e `/v1/geocode/search` com filtro `countrycode:br`, normalização de endereço brasileiro (CEP, rua, número, bairro, cidade, UF), validação estrita de precisão em nível de imóvel (`building`/`amenity`, rejeitando coordenadas aproximadas de CEP, rua sem número ou cidade e resultados ambíguos com `422`), timeout via `AbortController`, tratamento *fail-closed* (`503`) para HTTP `429`, `5xx` e ausência de `GEOAPIFY_API_KEY`, orçamento de consumo por unidade (`tenantId:storeId`), cache de curta duração indexado por hash `SHA-256` sem PII, observabilidade sanitizada e atribuição obrigatória (`Powered by Geoapify · © OpenStreetMap contributors`).
- **Autocomplete e confirmação no checkout público (`@saas/api`, `@saas/storefront`):** adicionados contratos `deliveryAddressAutocompleteQuerySchema`, `deliveryAddressSuggestionSchema` e `deliveryAddressAutocompleteResponseSchema` em [`orders.ts`](packages/contracts/src/orders.ts), endpoint `POST /api/public/menu/:tenantSlug/:storeSlug/address-autocomplete` protegido por `PublicRateGuard` em [`orders.controller.ts`](apps/api/src/modules/orders/orders.controller.ts) e [`orders.service.ts`](apps/api/src/modules/orders/orders.service.ts), e evoluído [`checkout-panel.tsx`](apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/checkout-panel.tsx) com busca de sugestões com debounce (`300ms`), cancelamento de consultas obsoletas via `AbortController`, distinção visual e alerta quando uma sugestão aproximada é selecionada (`address-precision-warning`), atribuição visível ao Geoapify/OpenStreetMap e preservação integral de `LEGACY`, `SHADOW` e `pickup`.
- **Estado de homologação externa e modo comercial:** **a `03C.5B` está implementada e validada localmente com respostas HTTP simuladas, mas sua homologação externa exige chave real (`GEOAPIFY_API_KEY`) e bateria de testes de precisão (gate separado, ainda não aprovado). O modo `GEOGRAPHIC` permanece bloqueado para ativação comercial (`400`) e nenhuma alteração foi aplicada ao Supabase DEV.**
- **Validações da entrega 03C.5B:**
  - `pnpm.cmd -r run build` aprovado (`exit 0`).
  - `pnpm.cmd test` aprovado (`packages/utils` **4/4**, `packages/contracts` **22/22**, `packages/permissions` **5/5**, `apps/api` **91/91** incluindo a suíte dedicada do `GeoapifyGeocodingProvider` em [`orders.service.test.ts`](apps/api/src/orders.service.test.ts)).
  - `P2_AUTH_E2E=1 E2E_03C5A_GEO_CHECKOUT=1 node scripts/postgis/run-http-integrated.cjs` (**1 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0` em [`03c5a-geographic-checkout.spec.cjs`](apps/storefront/e2e/03c5a-geographic-checkout.spec.cjs)), exercitando autocomplete Geoapify, seleção aproximada vs imóvel confirmado na UI, rejeição de CEP aproximado/ambiguidade/endereço inexistente (`422`), timeout/429/5xx (`503`), sigilo da `GEOAPIFY_API_KEY`, revalidação transacional (`409`), idempotência e preservação de `LEGACY`/`SHADOW`/`pickup`, com zero containers ou redes `saas-03c4` remanescentes.

## 03C.5A (Fundação do Checkout Geográfico) — 12/11/2026

Incremento concluído na branch local `feat/03c5a-geographic-checkout-foundation` em `C:\Projetos\Sistema-SaaS` (criada a partir da `main` consolidada `572e7c8e0e8be1a62da6527a7b4f9a1eb0062cd8`, de forma independente da branch `feat/03c6-dashboard-comercial`):

- **Migration local (`supabase/migrations`):** adicionada [`20261112120000_geographic_checkout_foundation.sql`](supabase/migrations/20261112120000_geographic_checkout_foundation.sql) criando `public.delivery_quotes` (RLS habilitado, sem privilégios para `PUBLIC`/`anon`/`authenticated`, `SELECT, INSERT` exclusivos de `service_role`), estendendo `public.orders` com `delivery_area_id`, `delivery_quote_id`, `delivery_coverage_snapshot` e constraint `orders_fulfillment_coverage_chk`, além das RPCs `public.evaluate_delivery_coverage_point` e `public.create_delivery_quote` e da atualização transacional de `public.create_public_order` (preservando 100% do modo `LEGACY` e da retirada `pickup`, registrando avaliação comparativa no modo `SHADOW` sem alterar a taxa comercial da zona nominal e revalidando cotações geográficas dentro da mesma transação contra as áreas PostGIS vigentes). **Migration local apenas; não aplicada ao Supabase DEV.**
- **Contratos e provedor de geocodificação desacoplado (`@saas/contracts`, `@saas/api`):** adicionados contratos estritos em [`packages/contracts/src/orders.ts`](packages/contracts/src/orders.ts) (`brazilianCepSchema`, `structuredDeliveryAddressSchema`, `confirmedCoordinatesSchema`, `deliveryQuoteInputSchema`, `deliveryQuoteResponseSchema`, `normalizeDeliveryAddressForHash`), rejeitando CEP inválido, rua composta apenas por dígitos/CEP ou tentativa do cliente enviar coordenadas, `feeCents`, `areaId` ou `ruleVersion`; implementados [`geocoding.provider.ts`](apps/api/src/modules/orders/geocoding.provider.ts) (`GeocodingProvider`, `UnconfiguredGeocodingProvider` ativo por padrão em runtime comercial bloqueando o fluxo geográfico com `503` e `DeterministicHarnessGeocodingProvider` restrito exclusivamente ao harness local de testes), endpoint `POST /api/public/menu/:tenantSlug/:storeSlug/delivery-quote` protegido por `PublicRateGuard` em [`orders.controller.ts`](apps/api/src/modules/orders/orders.controller.ts) e confirmação transacional em [`orders.service.ts`](apps/api/src/modules/orders/orders.service.ts). O modo `GEOGRAPHIC` permanece bloqueado para ativação comercial (`400` em `PUT /api/delivery-areas/mode`).
- **Vitrine pública (`@saas/storefront`) e documentação (`docs/03c`):** atualizado [`checkout-panel.tsx`](apps/storefront/src/app/menu/[tenantSlug]/[storeSlug]/checkout-panel.tsx) preservando intacto o seletor de zonas nominais quando `zones.length > 0` (`LEGACY`/`SHADOW`) e suportando a jornada **Endereço confirmado → Cotação (`Calcular cobertura e frete`) → Revisão → Confirmação do pedido** com invalidação automática da cotação ao editar qualquer campo de endereço ou em conflito `409`; documentada a arquitetura e as dependências para `03C.5B` em [`03C5_GEOGRAPHIC_CHECKOUT_FOUNDATION.md`](docs/03c/03C5_GEOGRAPHIC_CHECKOUT_FOUNDATION.md).
- **Validações da entrega 03C.5A:**
  - `pnpm.cmd -r run build` aprovado (`exit 0`).
  - `pnpm.cmd test` aprovado (`packages/utils` **4/4**, `packages/contracts` **22/22**, `packages/permissions` **5/5**, `apps/api` **90/90**).
  - `P2_AUTH_E2E=1 E2E_03C5A_GEO_CHECKOUT=1 node scripts/postgis/run-http-integrated.cjs` (**1 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0` em [`03c5a-geographic-checkout.spec.cjs`](apps/storefront/e2e/03c5a-geographic-checkout.spec.cjs)): validou checkout `LEGACY` inalterado, modo `SHADOW` comparativo sem alterar o preço comercial (`LEGACY_ZONE`), regras espaciais PostGIS (prioridade, menor taxa em empate, fronteira inclusiva `ST_Covers` e precedência de `exclude`), jornada `Endereço confirmado → Cotação → Revisão → Confirmação`, revalidação transacional (`409` quando área/taxa mudam após a cotação), idempotência (`201` replay / `409` reuso de chave com payload divergente), preservação de `pickup`, bloqueio de ativação comercial de `GEOGRAPHIC` (`400`) e isolamento multi-tenant/multi-store, com zero containers ou redes `saas-03c4` remanescentes.

## 03C.6 (Dashboard Comercial com Indicadores Reais) — 12/11/2026

Incremento concluído na branch local `feat/03c6-dashboard-comercial` em `C:\Projetos\Sistema-SaaS` (a partir da `main` consolidada `572e7c8`):

- **Semântica financeira e agregação no backend (`@saas/contracts`, `@saas/api`):**
  - Adicionados contratos Zod e tipos em [`packages/contracts/src/orders.ts`](packages/contracts/src/orders.ts) (`DASHBOARD_PERIODS`, `DashboardPeriod`, `dashboardQuerySchema`, `DashboardDailyMetric`, `CommercialDashboardResponse`).
  - Implementado [`OrdersService.dashboardMetrics`](apps/api/src/modules/orders/orders.service.ts) e o endpoint `GET /api/orders/dashboard?period=today|7d|30d` em [`OrdersController`](apps/api/src/modules/orders/orders.controller.ts), protegido por `AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard`, `EntitlementsGuard` (`@RequireModule('catalog')`, `@RequirePermissions(Permissions.ORDERS_VIEW, Permissions.STORE_SETTINGS_MANAGE)`).
  - Cálculo agregado no servidor com paginação em lotes de 1.000 linhas usando o índice `orders_store_created_idx`, respeitando `stores.settings.timezone` (fallback explícito para `America/Sao_Paulo`), sem exposição de PII e separando explicitamente valor de pedidos elegíveis (não cancelados), ticket médio elegível, pedidos cancelados, pagamentos confirmados (`payment_status = 'paid'`) e pagamentos pendentes (`payment_status = 'pending'`), declarando que pedidos do checkout atual permanecem com pagamento pendente até integração com gateway ou baixa financeira. Nenhuma migration adicional foi necessária.
- **Dashboard em `/dashboard` (`@saas/merchant-web`):**
  - Evoluído [`dashboard/page.tsx`](apps/merchant-web/src/app/dashboard/page.tsx) preservando seletor/criação de lojas e acesso rápido ao catálogo, adicionando filtro de período (`Hoje`, `7 dias`, `30 dias`), atualização manual, cartões de KPI, bloco de separação financeira, gráfico responsivo de evolução diária, distribuição por status operacional, estados de carregamento/erro/vazio/acesso restrito e prevenção de *race conditions* na troca rápida de loja (`requestSeqRef`).
- **Validações após a implementação 03C.6:**
  - `pnpm.cmd -r run build` aprovado (`exit 0`, incluindo `@saas/contracts`, `@saas/api`, `@saas/storefront` e `@saas/merchant-web` com 26 rotas).
  - `pnpm.cmd test` aprovado (`packages/utils` **4/4**, `packages/contracts` **21/21**, `packages/permissions` **5/5**, `apps/api` **91/91** incluindo os novos testes de [`orders.service.test.ts`](apps/api/src/orders.service.test.ts) para fuso horário, períodos, cancelamentos, separação financeira, RBAC e isolamento).
  - `P2_AUTH_E2E=1 E2E_03C6_DASHBOARD=1 node scripts/postgis/run-http-integrated.cjs` (**1 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0` em [`03c6-dashboard.spec.cjs`](apps/merchant-web/e2e/03c6-dashboard.spec.cjs)): validou cálculo real em PostgreSQL para `Hoje`, `7 dias` e `30 dias`, separação financeira pendente vs pago vs cancelado, recuperação de erro `500`, troca de loja sem vazamento entre unidades, estado vazio, responsividade mobile (`390x844`) sem overflow horizontal e bloqueio RBAC (`403` na API e aviso na UI para `driver`). Zero containers ou redes `saas-03c4` remanescentes.

## P3C (Acompanhamento de Entrega e Experiência do Cliente) — 12/11/2026

Incremento concluído na branch local `feat/p3c-customer-delivery-tracking` em `C:\Projetos\Sistema-SaaS` (empilhada sobre `feat/p3b-driver-management` `cd68a207dfb40ce3cbbff8da3f7604c31c2c04d3`):

- **Contratos e API pública de rastreamento (`@saas/contracts`, `@saas/api`):** adicionados contratos de resposta pública e sanitização de nome de entregador em [`packages/contracts/src/orders.ts`](packages/contracts/src/orders.ts) (`PublicOrderTrackingResponse`, `PublicOrderDeliveryInfo`, `PublicOrderStatusHistoryItem`, `sanitizeDriverPublicDisplayName`, `isTerminalOrderStatus`); enriquecido [`OrdersService.publicTracking`](apps/api/src/modules/orders/orders.service.ts) (`GET /api/public/orders/:token`) retornando linha do tempo cronológica (`statusHistory`), detalhes de subtotal/taxa/adicionais e dados públicos da entrega (`delivery`: `driverAssigned`, `driverDisplayName` restrito apenas ao primeiro nome sanitizado, `assignedAt`, `zoneName`), sem expor `id`, `tenant_id`, `store_id`, `customer_name`, `customer_phone`, `delivery_address`, `assigned_driver_id`, e-mail do entregador ou histórico interno de reatribuições (`order_driver_assignments`). Nenhuma migration adicional foi necessária.
- **Experiência do cliente em `/order/[token]` (`@saas/storefront`):** implementados [`tracking-model.ts`](apps/storefront/src/app/order/[token]/tracking-model.ts), [`tracking.tsx`](apps/storefront/src/app/order/[token]/tracking.tsx) e estilos responsivos em [`style.css`](apps/storefront/src/app/style.css) com linha do tempo visual (`6` etapas para `delivery` e `5` para `pickup`), mensagens dedicadas por modalidade, seção de entrega refletindo atribuição e reatribuição de entregador da P3B sem prometer GPS em tempo real, histórico de eventos, diferenciação entre `404`/`400` (`tracking-not-found-error`, sem polling) e falhas transitórias de rede/API (`tracking-transient-error` no carregamento inicial após retry limitado de 2 tentativas e `tracking-connection-warning` preservando os dados já exibidos em tela), uso de `AbortController`, bloqueio de requisições sobrepostas, pausa com aba oculta (`visibilitychange`) e encerramento automático do polling em pedidos finalizados (`delivered` / `canceled`).
- **Validações após a implementação P3C:**
  - `pnpm.cmd --filter @saas/contracts --filter @saas/api --filter @saas/storefront run build` aprovado (`exit 0`).
  - `pnpm.cmd test` aprovado (`packages/utils` **4/4**, `packages/contracts` **21/21**, `packages/permissions` **5/5**, `apps/api` **89/89** incluindo o teste HTTP de rastreamento público em [`orders.service.test.ts`](apps/api/src/orders.service.test.ts)).
  - `node --test apps/storefront/e2e/tracking-model.test.mjs` (**3/3** aprovados).
  - `P2_AUTH_E2E=1 P3C_TRACKING_E2E=1 node scripts/postgis/run-http-integrated.cjs` (**1 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0` em [`p3c-customer-tracking.spec.cjs`](apps/storefront/e2e/p3c-customer-tracking.spec.cjs)): validou isolamento entre pedidos e tenants, ausência de PII/IDs internos, diferenciação entre `404` e falha transitória `503` com retry e recuperação, fluxo completo de retirada (`pickup`), fluxo completo de entrega (`delivery`) com atribuição e reatribuição da P3B refletidas sem reload, aviso não destrutivo de queda temporária de conexão (`502`), cancelamento com motivo e encerramento de polling após estado terminal. Zero containers ou redes `saas-03c4` remanescentes.

## P3B (Gestão de Entregadores e Atribuição de Pedidos) — 12/11/2026

Incremento concluído na branch local `feat/p3b-driver-management` em `C:\Projetos\Sistema-SaaS` (empilhada sobre `feat/p3a-team-management` `c4e21c20799193c3d9044d3476b5859e009f6045`):

- **Migration local (`supabase/migrations`):** adicionada [`20261112020000_driver_assignments_and_delivery_ops.sql`](supabase/migrations/20261112020000_driver_assignments_and_delivery_ops.sql) estendendo `public.orders` com `assigned_driver_id`, `assigned_at`, `assigned_by_user_id`, `assignment_version` e constraint `orders_pickup_no_driver_chk` (`CHECK (fulfillment_type = 'delivery' OR assigned_driver_id IS NULL)`), criando `public.order_driver_assignments` com `UNIQUE (tenant_id, order_id, assignment_version)` e RLS habilitado sem privilégios para `PUBLIC`/`anon`/`authenticated`, além das RPCs atômicas `public.assign_order_driver` e `public.transition_delivery_order_status` (`SECURITY DEFINER SET search_path = ''`, execução restrita a `service_role`, bloqueio `FOR UPDATE` e validação de versão/autorização). **Migration local apenas; não aplicada ao Supabase DEV.**
- **Contratos e API mobile-ready (`@saas/contracts`, `@saas/api`):** adicionados contratos Zod e tipos desacoplados da UI administrativa em [`packages/contracts/src/deliveries.ts`](packages/contracts/src/deliveries.ts) (reutilizáveis em futuro app de entregador React + Vite + Capacitor); implementado [`DeliveriesModule`](apps/api/src/modules/deliveries/deliveries.module.ts) (`DeliveriesController`, `DeliveriesService`) com endpoints `/api/deliveries/overview`, `/api/deliveries/drivers`, `/api/deliveries/my-orders`, `/api/deliveries/orders/:orderId`, `/api/deliveries/orders/:orderId/assign` e `/api/deliveries/orders/:orderId/status`, protegidos por `AuthGuard`, `TenantGuard`, `StoreGuard`, `EntitlementsGuard` e `PermissionsGuard` (`DELIVERIES_VIEW`, `DELIVERIES_DISPATCH`, `DELIVERIES_COMPLETE`), enriquecendo também `OrdersService.listAdmin` e `OrdersService.adminDetail` com dados de entregador atribuído e histórico de atribuições.
- **Painel `/deliveries` e integração em `/orders` (`@saas/merchant-web`):** criada a central operacional [`deliveries/page.tsx`](apps/merchant-web/src/app/deliveries/page.tsx) (com visão administrativa para despacho/reatribuição/histórico/disponibilidade `Disponível`/`Em rota` e visão restrita do entregador para suas próprias entregas ativas e concluídas), integrada ao menu lateral (`Entregas`), `middleware.ts`, `admin-layout-boundary.tsx` e à Central Kanban [`orders/page.tsx`](apps/merchant-web/src/app/orders/page.tsx) (`order-card.tsx`, `order-modals.tsx` com `OrderAssignDriverModal`).
- **Validações após a implementação P3B:**
  - `pnpm.cmd -r run build` aprovado (`exit 0`, incluindo `@saas/api` e `@saas/merchant-web` com 26 rotas).
  - `pnpm.cmd test` aprovado (`packages/utils` **4/4**, `packages/contracts` **20/20** incluindo [`deliveries.test.ts`](packages/contracts/src/deliveries.test.ts), `packages/permissions` **5/5**, `apps/api` **88/88** incluindo [`deliveries.service.test.ts`](apps/api/src/deliveries.service.test.ts)).
  - `node --test apps/merchant-web/src/app/auth/callback/callback-redirect.test.ts apps/merchant-web/src/app/orders/order-kanban.test.ts` (**4/4** aprovados).
  - `P2_AUTH_E2E=1 P3B_DELIVERIES_E2E=1 node scripts/postgis/run-http-integrated.cjs` (**1 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0`): validou listagem de entregadores autorizados por loja, bloqueio de atribuição em pedido `pickup` (`400`) e em pedido `pending` (`409`), atribuição pelo Kanban `/orders` com persistência pós-reload, conflito de concorrência otimista (`409`), reatribuição com justificativa e histórico em `/deliveries`, isolamento cross-store/cross-tenant e entre entregadores (`403`), progressão pelo entregador (`ready -> dispatched -> delivered`) com atualização de disponibilidade (`Disponível -> Em rota -> Disponível`) e revogação imediata de acesso (`403`). Zero containers ou redes `saas-03c4` remanescentes.

## P3A (Gestão de Equipe e Convites por Loja) — 12/11/2026

Incremento concluído na branch local `feat/p3a-team-management` em `C:\Projetos\Sistema-SaaS` (empilhada sobre `feat/p2-auth-local-e2e` `90e248fd`):

- **Migration local (`supabase/migrations`):** adicionada [`20261112010000_team_invitations_and_management.sql`](supabase/migrations/20261112010000_team_invitations_and_management.sql) com tabela `public.team_invitations` (token armazenado apenas em hash SHA-256 `token_hash`, índice parcial único `(tenant_id, lower(email)) WHERE status = 'pending'`, RLS habilitado sem privilégios para `anon`/`authenticated`) e RPCs atômicas `public.accept_team_invitation` e `public.update_team_member_access` (`SECURITY DEFINER SET search_path = ''`, execução restrita a `service_role`, proteção contra perda do último `owner` ativo e sincronização transacional de `tenant_memberships`, `store_memberships` e `profiles`). **Migration local apenas; não aplicada ao Supabase DEV.**
- **Contratos e API (`@saas/contracts`, `@saas/api`):** adicionados contratos Zod e helpers de papéis em [`packages/contracts/src/team.ts`](packages/contracts/src/team.ts) (bloqueando escalação para `super_admin` e exigindo ao menos uma loja para papéis operacionais); implementado [`TeamModule`](apps/api/src/modules/team/team.module.ts) (`TeamController`, `TeamService`, `TeamMailerService` SMTP com Mailpit/fallback seguro e mascaramento de PII na auditoria) com `AuthGuard`, `TenantGuard`, `PermissionsGuard` (`Permissions.TENANT_MEMBERS_MANAGE`), bloqueio para não-`owner` convidando/editando `owner` e revogação efetiva imediata em sessões existentes.
- **Painel `/settings/team` e fluxo de aceite `/invite` (`@saas/merchant-web`):** preservado destino seguro `/invite?token=...` em [`callback-redirect.ts`](apps/merchant-web/src/app/auth/callback/callback-redirect.ts), [`login/page.tsx`](apps/merchant-web/src/app/login/page.tsx) e [`signup/page.tsx`](apps/merchant-web/src/app/signup/page.tsx); adicionado card em [`settings/page.tsx`](apps/merchant-web/src/app/settings/page.tsx) (visível apenas para quem possui `TENANT_MEMBERS_MANAGE`), tela completa [`settings/team/page.tsx`](apps/merchant-web/src/app/settings/team/page.tsx) com modais `ModalForm` para convite, edição de papel/lojas, cancelamento de convite e revogação/reativação, além de [`invite/page.tsx`](apps/merchant-web/src/app/invite/page.tsx) para prévia pública sem PII e aceite autenticado.
- **Validações após a implementação P3A:**
  - `pnpm.cmd -r run build` aprovado (`exit 0`, incluindo `@saas/api` e `@saas/merchant-web` com 25 rotas).
  - `pnpm.cmd test` aprovado (`packages/utils` **4/4**, `packages/contracts` **18/18**, `packages/permissions` **5/5**, `apps/api` **87/87**, incluindo [`team.service.test.ts`](apps/api/src/team.service.test.ts)).
  - `node --test apps/merchant-web/src/app/auth/callback/callback-redirect.test.ts apps/merchant-web/src/app/orders/order-kanban.test.ts` (**4/4** aprovados).
  - `P2_AUTH_E2E=1 P3A_TEAM_E2E=1 node scripts/postgis/run-http-integrated.cjs` (**1 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0`): validou convite SMTP real no Mailpit, cadastro e confirmação PKCE retornando a `/invite?token=...`, uso único (`409`), isolamento cross-tenant/cross-store (`200`/`403`), bloqueio de usuário sem `TENANT_MEMBERS_MANAGE`, edição ao vivo de papel e loja autorizada, cancelamento de convite, proteção do último `owner` ativo e revogação imediata de sessão ativa.
  - `P2_AUTH_E2E=1 node scripts/postgis/run-http-integrated.cjs` (**2 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0`): regressão completa da P2 aprovada sem alterações em checkout, preços, PostGIS ou banco DEV; sem push, merge ou escrita remota.

## P2 (Autenticação Local por E-mail e Regressão Multiloja) — 12/11/2026

Incremento concluído na branch local `feat/p2-auth-local-e2e` em `C:\Projetos\Sistema-SaaS-Orders-Kanban` (empilhada sobre `d44b4e56`, preservando o commit do Kanban de pedidos):

- **Callback PKCE, middleware SSR e recuperação de senha (`@saas/merchant-web`):** extraída a resolução de destino em [`callback-redirect.ts`](apps/merchant-web/src/app/auth/callback/callback-redirect.ts) e [`route.ts`](apps/merchant-web/src/app/auth/callback/route.ts) permitindo `/dashboard`, `/onboarding` e `/reset-password` (com `?recovery=1` no sucesso e `/reset-password?auth_error=link` em código inválido/expirado, bloqueando *open redirects*); adicionadas `/orders` e `/settings` a `protectedPaths` em [`middleware.ts`](apps/merchant-web/src/middleware.ts); ajustados [`reset-password/page.tsx`](apps/merchant-web/src/app/reset-password/page.tsx) (SSR PKCE callback + `signOut` após `updateUser`), [`signup/page.tsx`](apps/merchant-web/src/app/signup/page.tsx), [`resend-confirmation/page.tsx`](apps/merchant-web/src/app/resend-confirmation/page.tsx), [`login/page.tsx`](apps/merchant-web/src/app/login/page.tsx) (limpeza de `saas_tenant_*`/`saas_store_*` quando sem empresas) e [`onboarding/page.tsx`](apps/merchant-web/src/app/onboarding/page.tsx) (guarda de hidratação/submissão dupla).
- **Harness descartável com Mailpit e suíte E2E P2:** atualizado [`run-http-integrated.cjs`](scripts/postgis/run-http-integrated.cjs) com modo `P2_AUTH_E2E=1` (`axllent/mailpit:latest` para entrega SMTP real do GoTrue com `GOTRUE_MAILER_AUTOCONFIRM=false` conectado diretamente ao banco `saas_03c4_commercial`, além de [`geo-harness-server.cjs`](scripts/postgis/geo-harness-server.cjs) expondo `StoresController`) e criada [`p2-auth-and-multistore.spec.cjs`](apps/merchant-web/e2e/p2-auth-and-multistore.spec.cjs) via [`playwright.p2-auth-local.config.cjs`](playwright.p2-auth-local.config.cjs).
- **Validações após as últimas edições de código:**
  - `node --test apps/merchant-web/src/app/auth/callback/callback-redirect.test.ts apps/merchant-web/src/app/orders/order-kanban.test.ts` (**4/4** aprovados).
  - `pnpm.cmd --filter @saas/merchant-web build` (exit **0**, 23 rotas compiladas).
  - `pnpm.cmd test` (exit **0**: `packages/utils` **4/4**, `packages/contracts` **16/16**, `packages/permissions` **5/5**, `apps/api` **86/86**).
  - `P2_AUTH_E2E=1 node scripts/postgis/run-http-integrated.cjs` (**2 passed**, `P2_AUTH_LOCAL_E2E_EXIT_CODE=0`): validou cadastro com bloqueio pré-confirmação (`400`), entrega SMTP no Mailpit, callback PKCE -> onboarding idempotente, logout/login SSR com proteção de `/orders`, recuperação e redefinição de senha + login com nova senha, isolamento cross-tenant/cross-store entre 2 empresas e 3 lojas, abort/descarte de polling atrasado na troca de loja, alertas isolados sem duplicidade e RBAC de `owner`, `kitchen` e `driver`. Nenhuma alteração em checkout, preços, PostGIS ou banco DEV; sem push ou escrita remota.

## P2 (Operação de Pedidos) — Central de pedidos em Kanban e alertas — 11/11/2026

Entrega implementada em worktree isolada (`feat/orders-kanban-alerts` em `C:\Projetos\Sistema-SaaS-Orders-Kanban`, baseada em `8bdfc98a`):

- **Contratos e API (`@saas/contracts`, `@saas/api`):** exportadas constantes e regras puras de transição em [`packages/contracts/src/orders.ts`](packages/contracts/src/orders.ts) (`ORDER_OPERATIONAL_STATUSES`, `ACTIVE_ORDER_STATUSES`, `getNextOrderStatus`, `isValidOrderTransition`); enriquecida a listagem administrativa em [`OrdersService.listAdmin`](apps/api/src/modules/orders/orders.service.ts) com resumo de itens (`order_items`), `delivery_zone_name`, `updated_at` e busca normalizada por `#número` (mantendo isolamento estrito por `tenant_id` e `store_id` e conflito `409` via `transition_order_status`).
- **Central de pedidos (`/orders`):** modularizada em `apps/merchant-web/src/app/orders/` (`order-kanban.ts`, `order-alerts.ts`, `order-card.tsx`, `order-modals.tsx`, `page.tsx`) com visão Kanban alinhada aos 7 status reais do backend (`pending`, `accepted`, `preparing`, `ready`, `dispatched`, `delivered`, `canceled`), visão paginada `Lista / Histórico`, ações e arraste válidos controlados por RBAC (`ORDERS_VIEW`, `ORDERS_UPDATE_STATUS`, `ORDERS_CANCEL`), destaque visual para novos pedidos pendentes com controle de pedidos já vistos por escopo `tenantId:storeId`, alerta sonoro opcional via Web Audio API com desbloqueio por gesto do usuário e fallback seguro para bloqueio de autoplay, além de polling de 5s com `AbortController`, pausa/retomada e revalidação por visibilidade/rede preservando busca e filtros.
- **Testes:** `pnpm.cmd -r run build` aprovado; `pnpm.cmd test` aprovado (`packages/utils` 4/4, `packages/contracts` 16/16, `packages/permissions` 5/5, `apps/api` **86/86** incluindo [`orders.service.test.ts`](apps/api/src/orders.service.test.ts) cobrindo guards, RBAC por perfil, isolamento cross-tenant/cross-store, busca, transições delivery/pickup, cancelamento e conflito `409`); E2E isolados em Docker aprovados em [`mvp-local.spec.cjs`](apps/storefront/e2e/mvp-local.spec.cjs) (`MVP_P1_COMMERCIAL_E2E_EXIT_CODE=0`) e [`checkout-isolated.spec.cjs`](apps/storefront/e2e/checkout-isolated.spec.cjs) (`CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0`). Nenhuma migration criada; nenhum push, merge ou escrita remota executados.

## P1.2 — contexto administrativo e jornada comercial local em worktree isolada — 11/11/2026

**P1 aprovada e isolada na branch `fix/p1-mvp-local-e2e-grants`** (worktree `C:\Projetos\Sistema-SaaS-P1-MVP`, empilhada sobre o commit base de hardening `3d559fb6`). A falha de contexto administrativo no bootstrap limpo foi superada com privilégios mínimos em banco descartável (`scripts/postgis/commercial-p1-local-grants.sql`: `USAGE` em `public` e `SELECT` para `authenticated` em `tenant_memberships`, `tenants`, `stores` e `roles`, sem alterar ou contornar RLS). O harness comercial local (`scripts/postgis/run-http-integrated.cjs` e `scripts/postgis/geo-harness-server.cjs`) clona `auth.users` apenas quando `MVP_P1=1` e expõe `CatalogController` no servidor Nest local.

A jornada [mvp-local.spec.cjs](apps/storefront/e2e/mvp-local.spec.cjs) validou login real no GoTrue local, contexto de empresas, onboarding idempotente de dois tenants isolados, configurações, publicação e uso de catálogo com complemento, cálculo no storefront, criação e detalhamento do mesmo pedido no painel `/orders`, transição `pending → accepted`, recarga persistida, rastreio público e rejeição de contexto cruzado.

Diagnóstico de corrida no `/login`: evidência no Playwright registrou `ADMIN_HYDRATED_ON_GOTO=false` no retorno de `goto('/login')` em `next dev`. Para determinismo sem mascarar falhas reais, `mvp-local.spec.cjs` aguarda a hidratação React do `<form>` antes de preencher/clicar mantendo a asserção `toHaveURL(/dashboard/)`; `checkout-isolated.spec.cjs` e `delivery-areas-real-auth.spec.cjs` permaneceram intactos fora do commit P1 e mantêm esse risco documentado.

Regressões verificadas na worktree P1: `pnpm -r run build` aprovado; `pnpm test` e `pnpm -r test` aprovados (**81 testes da API** e **24 testes de packages**); `MVP_P1=1` com sentinelas remotas retornou `GEO_REAL_INTEGRATED_EXIT_CODE=0` e `MVP_P1_COMMERCIAL_E2E_EXIT_CODE=0`; `GEO_CHECKOUT_ONLY=1` passou na reexecução com `CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0` (após falha transitória inicial durante compilação fria de `/order/[token]`); cleanup confirmou zero containers/redes `saas-03c4` remanescentes. Backlog detalhado em [MVP_BACKLOG_LOCAL.md](docs/MVP_BACKLOG_LOCAL.md).

**P1_E2E_MVP=APROVADO; RLS_PRESERVADA=SIM; ISOLAMENTO_MULTI_TENANT=APROVADO; CHECKOUT_LEGACY_SHADOW=APROVADO; ESCRITA_REMOTA=NÃO; PUSH_EXECUTADO=NÃO.**

## Aplicação controlada da idempotência no DEV — 10/11/2026

Autorização explícita recebida e pré-checks repetidos sem divergência. Foi executado uma única vez `supabase db push --remote --skip-vault --yes` pela CLI 3.0.0, com destino confirmado pelo project ref `zuysaglsyixtxszmrlex`; exit code 0, uma migration, sem seeds ou roles. A label “production” exibida pela CLI refere-se à branch principal do projeto e não alterou o project ref autorizado. `20261109234459_delivery_area_creation_idempotency.sql` está registrado exatamente uma vez; o histórico remoto passou para 19 migrations.

Pós-check somente leitura aprovado: `delivery_area_creation_requests` existe, inicia com zero linhas, tem RLS, PK `(tenant_id, store_id, request_key)` e uma FK; `create_delivery_area_once` é `SECURITY INVOKER`, `search_path=""`, sem EXECUTE para `anon`/`authenticated` e com EXECUTE apenas para `service_role`. A tabela não concede privilégios a `anon`/`authenticated`; `service_role` tem `SELECT, INSERT`. Dados preservados: 321 tenants, 571 lojas, 316 usuários Auth, 597 pedidos, 154 zonas, 814 produtos, 1075 categorias e zero áreas/modos/auditorias geográficas. Fixtures históricas continuam presentes (2 tenants, 3 lojas e usuário Auth comprovado). `create_public_order` permanece com MD5 `5a12021e7fab820ef8a42c59d11f73e2`; checkout nominal continua LEGACY, sem pedidos ou fixtures novos.

**MIGRATION_DEV_APLICADA=SIM; POST_CHECK_APROVADO=SIM; DADOS_COMERCIAIS_PRESERVADOS=SIM; CHECKOUT_LEGACY_PRESERVADO=SIM; FIXTURES_HISTORICAS_PRESERVADAS=SIM.**

## Preparação da migration de idempotência — 10/11/2026

**Aplicação no DEV: não autorizada e não executada.** Pré-check exclusivamente de leitura do projeto `zuysaglsyixtxszmrlex`: PostgreSQL 17.11, PostGIS 3.3.7 em `extensions`, 18 migrations, 321 tenants, 571 lojas, 316 usuários Auth, 597 pedidos, 154 zonas nominais e zero áreas/modos/auditorias geográficas. A infraestrutura geográfica anterior permanece presente; a tabela e a RPC de idempotência não existem e a versão `20261109234459` não consta do histórico. As fixtures históricas permanecem: dois tenants, três lojas, 2 categorias, 8 produtos, 7 variações, nenhum pedido/zona e o usuário Auth comprovado ainda presente; não houve remoção, reutilização ou criação de fixture.

Backup lógico atualizado foi produzido fora do Git, restaurado em PostgreSQL 17.11/PostGIS 3.3.7 isolado (rede `none`, sem portas nem mounts) e comparado sem divergências: contagens de tenants, lojas, zonas, pedidos, usuários, migrations, FKs, constraints, RLS, funções, triggers e policies coincidiram; FKs não validadas: zero. Ele cobre banco lógico, roles sem senhas e metadados de auth/storage presentes no PostgreSQL; não recupera binários Storage nem configurações externas de Auth/API/SMTP/JWT/Vault. A migration ativa é cópia bit a bit da proposta homologada: blob Git `a9cc5c323e87e489019ffa2634dce2863fbf1518`, SHA-256 `c070a3fabedaede2cb825caf4b08d64355f20db546ad1cd153f7d92cc89172bb`.

`supabase migration list --remote` confirmou somente `20261109234459` pendente e `supabase db push --remote --dry-run --skip-vault` listou exclusivamente `20261109234459_delivery_area_creation_idempotency.sql`, sem seed, roles ou outra migration. A CLI identifica a branch principal como “production”; o destino efetivo foi confirmado pelo project ref autorizado. **GATE_BACKUP_RESTAURACAO=APROVADO; GATE_SQL_IDEMPOTENCIA=APROVADO; GATE_DRY_RUN=APROVADO; AUTORIZACAO_APLICACAO_DEV=PENDENTE.**

A regressão isolada final passou: build completo, `pnpm test` e `pnpm -r test` (81 testes API aprovados), `POSTGIS_ISOLATED_EXIT_CODE=0`, `GEO_REAL_INTEGRATED_EXIT_CODE=0` e `CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0`. O harness HTTP foi corrigido para não aplicar duas vezes a migration de idempotência depois de sua promoção ao diretório ativo; não há mudança de checkout nem do banco DEV.

## Bloqueio de testes remotos e inventário — 10/11/2026

`pnpm test` executa suítes offline com bloqueio de conexões externas; as duas suítes que criam fixtures remotas foram renomeadas e excluídas da descoberta padrão. O build limpa artefatos antigos. Elas exigem o comando dedicado `pnpm --filter @saas/api test:connected:write --project zuysaglsyixtxszmrlex --confirm-write=zuysaglsyixtxszmrlex --cleanup-fixtures`, validam o hostname HTTPS exato e gravam ledger privado por execução antes de criar qualquer recurso. Falha ou interrupção preserva os IDs exatos no ledger e não declara limpeza concluída; a recuperação exige confirmação adicional do run ID. A confirmação é necessária em cada execução e não constitui autorização nesta rodada. O roteiro legado de 03B também exige confirmação explícita.

Build completo e `pnpm test` passaram com `.env` presente: 76 testes da API e 24 dos pacotes, incluindo bloqueio sem confirmação e rejeição de projeto incorreto. A migração proposta de idempotência foi auditada sem alteração e executada somente em banco descartável: `POSTGIS_ISOLATED_EXIT_CODE=0`; Auth, RBAC, HTTP/PostGIS, concorrência e E2E de checkout LEGACY/SHADOW passaram com `GEO_REAL_INTEGRATED_EXIT_CODE=0` e `CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0`. A [CI do commit de implementação](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42747813086) aprovou PostgreSQL 17.11 nas matrizes PostGIS 3.3.7 e 3.7.0; alterações posteriores exigem sua própria CI.

O [inventário e plano de limpeza](docs/03c/03C4_INCIDENTE_FIXTURES_DEV.md) relaciona os UUIDs encontrados e diferencia um usuário Auth comprovado de três usuários sem origem comprovada. Nada foi removido. No início e no fim das validações, leitura do DEV registrou 321 tenants, 571 lojas, 316 usuários Auth, 597 pedidos e 154 zonas; a migration proposta continua ausente do histórico e a tabela de idempotência não existe no DEV. Contagens agregadas não excluem mudanças compensatórias concorrentes. Backup anterior disponível não substitui backup atualizado para uma eventual limpeza.

Parecer: o SQL proposto está apto a revisão e pedido de autorização separada para DEV, condicionado a nova auditoria, backup e pré-checks; PR e merge exigem revisão independente, CI e decisão sobre as fixtures. Não executar limpeza ou migration com base neste registro.

## Gate final do roteiro conectado — 10/11/2026

O roteiro `validate-supabase-dev.cjs` foi reforçado sem ser executado contra o DEV: cada execução autorizada cria ledger privado com IDs exatos antes das mutações, tenta cleanup no término normal ou falha capturada, valida resíduos e falha se a limpeza não puder ser comprovada. Sinais de interrupção preservam um ledger `interrupted`; a recuperação exige comando separado, confirmação adicional do run ID e só aceita os IDs daquele ledger. A correção não toca as fixtures do incidente e não autoriza exclusões no DEV.

Na revisão da PR #6, o bootstrap passou a reter explicitamente a confirmação validada e a criar o ledger assinado antes de instanciar qualquer cliente. O manifesto e sua assinatura precisam estar no diretório privado esperado; recovery rejeita caminho externo, projeto divergente, run ID incorreto ou conteúdo adulterado. A limpeza utiliza a API oficial do Storage, verifica também categorias, variações, complementos, disponibilidades, configurações, assinaturas, planos, auditoria, usuários Auth e todas as dependências criadas pelo roteiro. A recuperação registra atomica e persistentemente `cleaned` ou `cleanup_failed`, com horário, contagens e falhas. As suítes legadas `catalog-connected.connected.ts` e `settings-connected.connected.ts` foram desativadas para escrita remota até serem substituídas por cobertura equivalente descartável; o runner dedicado falha deliberadamente mesmo com flags válidas.

`pnpm test` e `pnpm -r test` passaram com credenciais locais presentes, sem iniciar gravação remota: 81 testes da API e 24 testes dos pacotes. As regressões de bloqueio cobrem ausência de confirmação, projeto divergente, ausência de autorização de cleanup, bootstrap simulado, criação parcial, interrupção, intenção não resolvida de criação com ID do servidor, manifesto adulterado, Storage indisponível, resíduos ampliados e recuperação repetida. O build completo passou. PostGIS isolado concluiu com `POSTGIS_ISOLATED_EXIT_CODE=0`; a regressão integrada local concluiu com `GEO_REAL_INTEGRATED_EXIT_CODE=0`, incluindo Auth/HTTP/PostGIS, idempotência concorrente e checkout LEGACY/SHADOW (`CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0`). Nenhum roteiro conectado foi executado contra o DEV nesta etapa. A migration `20261109234459_delivery_area_creation_idempotency.sql` continua apenas como proposta e o backend que depende dela não deve ser implantado antes de sua autorização e aplicação.

## Gate de idempotência de áreas — 09/11/2026

**Em validação; proposta de migration não aplicada ao DEV.** O POST usa UUID v4 por intenção e hash do payload, com registro único por tenant/loja e criação/auditoria na mesma transação. Replay devolve a mesma área atual; corpo diferente com a mesma chave retorna 409. Duas sessões autenticadas independentes, escopos distintos, chave inválida e recuperação de resposta perdida são exercitados no ambiente descartável. O contrato, privilégios, retenção e recuperação estão em [integração HTTP](docs/03c/03C4_HTTP_POSTGIS_INTEGRATION.md); a migration proposta é `20261109234459_delivery_area_creation_idempotency.sql`. A aplicação no DEV depende de autorização explícita posterior. Até então o novo POST não está pronto para implantação no DEV.

O build do monorepo passou. Em isolamento, passaram 27 testes selecionados da API, 24 testes dos pacotes, 3 testes de interface, a suíte espacial PostgreSQL 17.11/PostGIS 3.7.0 com concorrência e grants, e os testes de Auth, HTTP e navegador geográfico em PostGIS 3.3.7. A regressão integrada concluiu com `GEO_REAL_INTEGRATED_EXIT_CODE=0`, incluindo checkout LEGACY/SHADOW no navegador com `CHECKOUT_COMMERCIAL_E2E_EXIT_CODE=0`. A [CI do commit de implementação](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42743032256) e a [CI do registro documental](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42743134096) passaram em PostGIS 3.3.7 e 3.7.0; futuras alterações ainda exigem sua própria CI.

**Ocorrência no DEV:** ao executar inadvertidamente `pnpm -r --if-present test`, a suíte genérica da API carregou `apps/api/.env` e iniciou `catalog-connected.test.ts` contra o Supabase DEV. O processo foi interrompido após oito cenários registrados como aprovados. Uma consulta somente de leitura identificou duas empresas de teste com o prefixo da suíte criadas na janela dessa execução; a interrupção impediu a limpeza completa prevista. Podem existir registros filhos e usuário de teste associados. Não foi feita limpeza remota automática nem aplicado DDL. A identificação detalhada e eventual limpeza devem ser tratadas separadamente; as demais validações desta rodada foram direcionadas ao ambiente descartável.

Os registros anteriores abaixo são históricos quando mencionam a antiga limitação do marcador único por loja.

## Gate de correções 03C.4 — 09/11/2026

**Correções e testes integrados executados em ambiente descartável; auditoria independente e CI do commit permanecem gates de integração.** O editor preserva alterações feitas após o envio de POST/PATCH, comunica o que continua pendente, reinicia os campos de nova área e não informa sucesso em recarga cancelada. O mapa distingue salvas ativas/inativas, exclusões e rascunhos da página carregada; a seleção de ponto suspende desenho e invalida resultados anteriores. Criação com resposta incerta conserva marcador local por usuário/tenant/loja até conferência; não equivale a idempotência transacional entre dispositivos ou abas simultâneas.

CI espacial do commit de implementação `26f5bc4705ad5e5ba45dc3c6f98a157748d1ca98`: [execução 42718690488](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42718690488), jobs PostGIS3.3.7 e 3.7.0 aprovados. Ela exercita SQL isolado; Auth/HTTP/Edge e checkout foram validados localmente pelo roteiro descrito abaixo. A CI do commit documental posterior deve ser conferida no GitHub.

O roteiro reproduzível `node scripts/postgis/run-http-integrated.cjs` utilizou PostgreSQL17.11/PostGIS3.3.7, Auth local, PostgREST, controllers/serviços/guards Nest reais e Next/Edge. Passaram Auth/RBAC real (1/1), HTTP/PostGIS e concorrência (2/2), editor integrado (2/2) e checkout comercial (1/1). A prova de salvamento reteve a resposta **após a gravação**, cancelou e confirmou troca de A para B, verificou 200 no escopo A, 404 em B e recuperação ao retornar. O teste comercial confirmou checkout por zona nominal, persistência, rastreio, detalhe administrativo do mesmo ID, repetição idempotente, zona de outra loja, módulo desabilitado e equivalência da taxa/total em LEGACY e SHADOW. O Auth local confirma e-mails automaticamente apenas no container; não se trata de teste de entrega real.

A repetição final da prova em voo também confirmou que, ao voltar para A, uma nova tentativa é bloqueada antes de outro POST até a conferência do resultado anterior. A garantia é restrita ao marcador compartilhado pelo navegador e não cobre concorrência de clientes independentes.

Build completo `pnpm.cmd -r run build`: saída 0. Testes unitários selecionados da API: 70 aprovados, 2 conectados ignorados nessa execução e exercitados separadamente no roteiro local; contratos 15/15, permissões 5/5 e utilitários 4/4. Edge visual isolado: 3/3, incluindo POST e PATCH com respostas atrasadas. As suítes comerciais antigas configuradas para escrever no DEV foram intencionalmente ignoradas nesta rodada e não são substituídas na contagem pelo E2E novo.

A regressão `scripts/postgis/run-checkout-legacy.ps1` passou com `CHECKOUT_LEGACY_SQL_EXIT_CODE=0`: 18 migrations originais em banco sem rede, registros transacionais, snapshot de zona/taxa, token, pagamento pendente, idempotência, SHADOW e rollback. O roteiro espacial SQL existente passou em PostgreSQL17.11/PostGIS3.7.0 com `POSTGIS_ISOLATED_EXIT_CODE=0`; uma corrida no healthcheck foi corrigida após a primeira tentativa. A CI SQL não é evidência automática dos testes HTTP/Edge. Build e resultados detalhados estão em `docs/03c/03C4_HTTP_POSTGIS_INTEGRATION.md`; nenhum teste de carga de produção ou e-mail remoto foi executado.

Nenhum dado ou migration foi alterado no Supabase DEV, nenhuma PR, merge ou deploy foi realizado. Não foram alterados `delivery_zones`, `create_public_order` ou o checkout no código. Os containers sintéticos foram removidos. O Docker foi encerrado entre as execuções e o container temporário da restauração anterior está parado; seu conteúdo em tmpfs não é armazenamento persistente. Os arquivos externos de backup não foram alterados. Resta verificar a CI do commit final, realizar auditoria independente e decidir se o produto exige idempotência entre clientes independentes antes do merge. Os registros seguintes descrevem estados anteriores e devem ser lidos com suas datas e limites.

## Integração administrativa geográfica 03C.4 — 09/11/2026

**Implementada e validada em ambiente isolado; auditoria independente pendente.** API NestJS e editor conectados para listar, criar, editar e ativar/desativar áreas versionadas, alterar LEGACY/SHADOW e testar pontos. Os guards existentes, `STORE_SETTINGS_MANAGE` e entitlement `catalog` protegem todos os endpoints; tenant, loja e ator vêm do contexto autorizado. Concorrência é condicional e retorna 409; o editor preserva o rascunho e protege troca de contexto.

No PostgreSQL17.11/PostGIS3.3.7 e PostgREST locais, HTTP conectado comprovou os quatro formatos, SRID, polígonos com buracos, validação, escopo, modos, resultado espacial, auditoria e concorrência; falha forçada da auditoria reverteu a transação. Sessões reais do Supabase Auth local passaram pelos guards e tiveram acesso direto à tabela negado. No Edge, uma jornada integrada com Auth local real, NestJS e PostGIS passou (1/1): login, criação, recarga, edição, conflito, exclusão, SHADOW, ponto, troca de loja, temas e três larguras. Há também regressão visual isolada e jornada com autenticação simulada, que não substituem a validação integrada.

Resultados desta execução: `pnpm -r run build` saída 0; testes unitários selecionados da API 70 aprovados e 2 conectados ignorados nessa execução offline, depois executados em ambiente isolado (3/3 incluindo conversão); contratos 15/15, permissões 5/5, utilitários 4/4; Playwright visual 2/2 e integrado com Auth real 1/1. HTTP também verificou fronteira, prioridade e menor taxa em empate. O teste visual reteve uma listagem da loja anterior até depois da troca; salvamento em voo ainda precisa de teste específico. As suítes conectadas comerciais que poderiam escrever no DEV não foram executadas. A montagem do Auth/PostgREST descartável usada na jornada foi operacional local e ainda não está empacotada como harness reproduzível único.

Ensaio local reversível de 5.000 áreas: listagem 2,920 ms; consulta espacial combinada 8,354 ms; RPC 12,907 ms, com GiST nos planos espaciais e sem forçar seqscan. Esses valores são pontuais, não garantia de produção. Detalhes, endpoints, segurança e limitações em `docs/03c/03C4_HTTP_POSTGIS_INTEGRATION.md`.

Não houve escrita nem criação de fixtures no DEV, nova migration, mudança no checkout ou implantação de produção nesta etapa. As contagens 319/568/154/597/312 e o hash do checkout abaixo são do pós-check anterior, não uma nova medição. A regressão transacional do checkout não foi repetida nesta execução; não há comprovação nova de integração comercial E2E. Rotação da senha DEV anteriormente exposta segue pendente de confirmação. A instalação e o checkout geográfico de produção pertencem a gates futuros; nenhuma PR ou merge foi realizado.

Os registros de implantação abaixo descrevem o estado histórico anterior à integração HTTP.

## Implantação controlada da infraestrutura geográfica 03C.4 — 09/11/2026

**MIGRATION APLICADA NO DEV; integração HTTP geográfica ainda pendente.** Projeto autorizado `Sistema-SaaS-PRO` / `zuysaglsyixtxszmrlex`. SQL ativo `20261109055653_geographic_delivery_areas.sql` idêntico à proposta e ao commit homologado `8ecfe83b08e8c315e537daeefab69e7d5ca63964`, SHA256 `1455b160dea08c96853a3f488ad07ceeb3d525e515171c01c5465f5ed0b09a0d`.

- Pré-checks: backup lógico restaurado duas vezes e hashes dos arquivos principais verificados; PostgreSQL17.11, PostGIS3.3.7 disponível e não instalado, 17 migrations e nenhuma tabela geográfica; todas as contagens coincidiam com o snapshot. `migration list --remote` EXIT0, 17 versões locais/remotas iguais e somente `20261109055653` pendente. `db push --remote --dry-run --skip-vault` EXIT0 listou exclusivamente a migration, sem seeds ou roles.
- Aplicação autorizada: `db push --remote --skip-vault --yes` EXIT0; resposta identificou exclusivamente a migration e projeto aprovado, sem seeds/roles. `--skip-vault` impede atualização lateral de segredos. CLI rotula `production` a branch principal hospedada; o projeto pelo ID é o DEV confirmado pelo proprietário.
- Pós-checks somente leitura: PostGIS3.3.7 instalado no schema `extensions`; histórico contém 18 migrations e `20261109055653` uma única vez. `delivery_areas`, `delivery_area_modes` e `delivery_area_audit` existem, RLS habilitada, nenhuma policy permissiva e zero registros. anon/authenticated não têm SELECT/INSERT/UPDATE/DELETE; service_role tem SELECT/INSERT/UPDATE em áreas/modos e SELECT/INSERT em auditoria, sem DELETE. EXECUTE da RPC `test_delivery_coverage` exclusivo de service_role; PUBLIC/anon/authenticated bloqueados. Triggers de versão e auditoria habilitados, funções INVOKER com search_path vazio; service_role não tem EXECUTE direto nos triggers nem USAGE no schema private.
- Antes/depois: tenants319, lojas568, zonas154, pedidos597, usuários Auth312. O hash MD5 da definição de `create_public_order(uuid,uuid,uuid,text,jsonb)` manteve `5a12021e7fab820ef8a42c59d11f73e2`. Ausência de registros em delivery_area_modes mantém LEGACY; nenhuma requisição comercial ou criação de fixture foi executada. Essas verificações não são um teste E2E do checkout.
- Segurança operacional: uma senha de banco foi exposta no registro de uma tentativa de análise da conexão. **Rotação da senha e atualização local são pendentes**; o valor não foi incluído na documentação, diff ou commit. Nenhuma senha foi alterada automaticamente.
- Pendências: implementar e testar os endpoints/guards/RBAC/entitlements geográficos, integração e concorrência HTTP, avaliar desempenho com carga representativa e recuperação integral de Storage/configurações/segredos. Checkout geográfico e 03C.5 continuam não implementados. Detalhes e limitações do backup em `docs/03c/03C4_BACKUP_RESTAURACAO_DEV.md`.

## Backup pré-migration 03C.4 — 09/11/2026

**BACKUP LÓGICO RESTAURADO E COMPARADO LOCALMENTE; recuperação integral da plataforma não comprovada. Migration DEV não autorizada nesta execução.** Docker Engine29.9.2/Compose5.6.1 operacionais; pasta privada fora do Git com ACL exclusiva do usuário. Após obtenção da CA do painel, conexão `verify-full` ao Session Pooler do projeto autorizado. `pg_dump` custom e contagens compartilharam snapshot REPEATABLE READ, 09/11/2026 12:40:52 BRT; dump e roles EXIT0. Roles exportadas separadamente, sem senhas.

Restauração PostgreSQL17.11 em `supabase/postgres:17.11.0.011`, container `saas-03c4-backup-restore`, rede `none`, zero portas/bind mounts, destino `saas_03c4_restore` via Unix socket. Roles e banco restaurados com transação única e ON_ERROR_STOP, ambos EXIT0; foram preservados os CREATE de 2 roles faltantes e omitidos somente os CREATE de 14 roles já existentes, mantendo ALTER/GRANT. `verify-dev-backup-isolated.cjs` EXIT0: origem e destino iguais em 319 tenants, 568 lojas, 154 zonas, 597 pedidos, 312 usuários Auth, 17 migrations, 63 FKs, 277 constraints, 46 tabelas com RLS, 16 funções e 11 triggers (contagens de objetos nos schemas public/private/auth); 22 policies nos schemas public/private/auth/storage no catálogo do arquivo e no destino; nenhuma FK não validada. Ausência de erros/warnings nos logs verificada. Contagens iguais não provam equivalência semântica completa nem funcionamento de todos os serviços.

Segunda restauração em `saas_03c4_restore_2`: EXIT0, contagens iguais, com hostname, isolamento da rede e identidade do banco conferidos antes do restore. Relatório privado SHA256 `eed4f0a4c270598d80bf524c117a0179178433ee8feea0addb715e57c47cf979`. Scripts passaram na verificação de sintaxe; guardas recusaram sobrescrever tanto backup quanto banco existente. Sem envio de dados ao GitHub.

Arquivos privados principais: `database.dump` 1.290.316 bytes, SHA256 `fc88f865c2e262e684dde52d72491b51a9f777be51875284898cc2df743f5cba`; `roles.sql` 6.173 bytes, SHA256 `1dbd7bb3b50212cba536ce5fd32dc6c6eca18d077620dad1248cab62086d6d04`; snapshot 293 bytes, SHA256 `372fc3aa066dff5409bf0fad62fd0c9f285b9da39d9bca2e3f159678158ac0bd`; relatório de validação 1.784 bytes, SHA256 `0fc906562fae620e19fde12e0fca2636b8459b0bc19eb86dc8373dc395580fd3`. Demais arquivos e hashes em `docs/03c/03C4_BACKUP_RESTAURACAO_DEV.md` e no relatório privado, sem dados pessoais na documentação.

Não inclui binários do Storage, configuração Auth/API/JWT, segredos externos nem prova de recuperação da chave raiz de criptografia/Vault; senhas de roles não foram exportadas. Conta e semântica de policies não equivalem a teste de login ou recuperação integral de infraestrutura. Container permanece isolado para auditoria, usando tmpfs; o arquivo externo é a cópia persistente. Ainda faltam análise dessas limitações, pré-check, dry-run exclusivamente da migration e a autorização aplicável; nenhuma DDL ou alteração comercial foi executada no DEV.

## Gate de compatibilidade PostGIS 3.3.7 — 09/11/2026

**COMPATIBILIDADE 3.3.7 APROVADA NO AMBIENTE ISOLADO.** [Run 42581366381](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42581366381), commit testado `9d81d791a30924f37b7a2e22c78e235adae5ea17`: jobs PostGIS3.3.7 e 3.7.0 aprovados, ambos PostgreSQL17.11 e `POSTGIS_ISOLATED_EXIT_CODE=0`. Em cada versão: 18 assinaturas, 11 assertivas de cobertura, 30 de segurança/geometria/integridade, 36 mutações negativas rejeitadas e uma concorrência em duas sessões; zero falhas. Mesma proposta SQL original aplicada exclusivamente nos containers. O primeiro run falhou porque a checagem textual de versão não aceitava o sufixo Debian; foi corrigida para conferir `server_version_num=170011`, sem alterar a migration nem enfraquecer testes.

PostGIS3.3.7 foi compilado da fonte oficial verificada por SHA256, sobre `postgres:17.11-bookworm`; 3.7.0 usou imagem oficial `postgis/postgis:17-3.7`. Bibliotecas observadas: ambos GEOS3.15.0/PROJ9.9.0; libjson0.16 no 3.3.7 e 0.18 no 3.7.0; a compilação 3.3.7 desabilita raster/topology/protobuf, recursos não utilizados pela proposta. Resultado confirma os cenários exercitados, não equivalência integral aos binários/configuração do DEV.

Signaturas verificadas: `ST_IsEmpty`, `ST_SRID`, `ST_NDims`, `ST_IsValid`, `ST_NPoints`, `ST_NumGeometries`, `ST_NRings`, `ST_CoveredBy`, `ST_MakeEnvelope`, `ST_Area`, `ST_GeometryType`, `ST_Y`, `ST_X`, `ST_Covers`, `ST_DWithin`, `ST_Distance`, `ST_SetSRID`, `ST_MakePoint`, além dos tipos geometry/geography e casts/índices exercitados pela migration. A comparação das duas versões não revelou diferença funcional nos cenários executados. O EXPLAIN de predicados encontrou GiST com seqscan desabilitado; plano do resolvedor completo sob volume representativo permanece pendente.

Segurança: os scripts usam Docker Compose/psql dentro do container, banco e GUC identificadores, rede interna, sem portas expostas ou secrets Supabase. A montagem foi restrita aos scripts de teste e à proposta exata; o contexto do build contém somente `scripts/postgis`. Nenhuma conexão ou alteração DEV. Últimas contagens DEV documentadas são de auditoria anterior, não uma medição nova. [Artifact 3.3.7](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42581366381/artifacts/13657780694); [artifact 3.7.0](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42581366381/artifacts/13657510931), retenção 14 dias.

**Parecer: pronta para solicitar nova auditoria e autorização explícita de aplicação no DEV**, condicionada às verificações prévias de projeto, backup e dry-run. Essa autorização não foi concedida; não aplicar. Integração HTTP/guards, carga representativa e checkout geográfico permanecem fora do escopo deste gate.

## Homologação isolada 03C.4 — GitHub Actions (09/11/2026)

**HOMOLOGAÇÃO SQL ISOLADA APROVADA — proposta disponível para nova auditoria, sem autorização de migration DEV. A Fase 03C.4 continua parcial, com backend espacial não integrado.**

Workflow `postgis-isolated-03c4.yml`: push exclusivamente da branch 03C.4, Ubuntu24.04, contents:read, actions fixadas por SHA, Docker/PowerShell verificados, timeout15min e container limitado a 2 CPUs/1GiB. Sem secrets Supabase, portas ou conexão DEV. Logs/versões/digest/grants preservados por 14 dias, cleanup always.

- Execução real [42577778011](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42577778011): **success**, commit testado `b54120101a17e81418a0f3dcc38cfaf559500999`; `POSTGIS_ISOLATED_EXIT_CODE=0`. Primeira tentativa aprovada; nenhuma asserção enfraquecida.
- Versões reais: PostgreSQL **17.11** (Debian 17.11-1.pgdg13+2), PostGIS **3.7.0**, instalado em **extensions**; Ubuntu24.04.5, PowerShell7.6.9, Compose2.38.2. Imagem `postgis/postgis:17-3.7`, digest `sha256:e11c40a6b74adfcdc703ab92094a0d36254eb3e4e2e3e0981b39dbfbff8cca56`.
- Contagens instrumentadas: **11 assertivas positivas de cobertura, 30 assertivas de geometria/segurança/integridade, 36 mutações negativas corretamente rejeitadas e 1 cenário concorrente**, zero falhas. Rejeições SQLSTATE também verificadas pelo roteiro, sem contagem adicional publicada. Migration aplicada somente no container, suites transacionais revertidas e fixture concorrente removido por UUID exato.
- Segurança comprovada no baseline isolado: RLS nas três tabelas, nenhuma policy permissiva, anon/authenticated sem acesso; funções INVOKER/search_path vazio. service_role executou INSERT/UPDATE/resolvedor e os triggers sem USAGE em private nem EXECUTE direto dos triggers. Audit registrou ator/versões; falha 42501 no audit reverteu UPDATE. Concorrência: um WIN/um CONFLICT (zero linhas), versão2/taxa600 e exatamente dois audits (INSERT+UPDATE). Isso não equivale a HTTP409/RBAC espacial.
- Resolvedor: Polygon/MultiPolygon/buracos/fronteiras/raio/faixa, exclusões ativa/inativa, prioridade/taxa/data/UUID e LEGACY/SHADOW aprovados; geometrias inválidas/excessivas recusadas. EXPLAIN dos predicados mostrou `delivery_areas_geometry_gist` e `delivery_areas_center_gist`; seqscan foi desligado e fixtures são pequenos, portanto desempenho do resolvedor completo permanece pendente.
- [Artifact conferido](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42577778011/artifacts/13655612732): 8 arquivos, ZIP aberto e SHA256 verificado `693c5166422cd6c559413ca2d03fca5fb56fa27961610c771ab44f6935b4a20e`. Evidência final: zero tenants/áreas/audits residuais, zona500/pedido1500 sentinelas preservados. Container/rede removidos com sucesso.
- Ajustes SQL nesta execução: instrumentação de notices e novo roteiro somente leitura de evidências. **Nenhuma alteração funcional na proposta DDL auditada em `856f4ce` foi necessária.** Nenhuma alteração em migrations aplicadas, checkout ou zonas comerciais.

Não houve conexão com Supabase nesta execução nem instalação local. Última leitura anterior permanece a referência DEV: 319 tenants/154 zonas/597 pedidos, sem PostGIS/tabelas geográficas, 17 migrations. Nenhuma ação deste workflow acessa ou altera esses dados. Próximo gate: revisão independente da proposta e autorização explícita antes de qualquer migration DEV; endpoints/guards/HTTP409 espaciais e checkout geográfico continuam fora desta homologação. Sem PR nova, merge ou 03C.5.

## Auditoria corretiva 03C.4 — 09/11/2026

**Estado: PARCIAL — BLOQUEADA POR AMBIENTE para homologação PostGIS. Proposta disponível para revisão SQL; não aplicada no DEV.** Os registros anteriores abaixo descrevem execuções anteriores e não devem ser interpretados como testes espaciais.

- Corrigidas as asserções SQL com `IS DISTINCT FROM` e rejeição explícita de campos ausentes/JSON null. Helper exige todos os metadados de cobertura. Roteiro inclui quatro controles positivos e 36 mutações negativas **planejadas, não executadas**.
- Importações não confiam em consentimento externo: exclusões entram inativas/sem confirmação, preservando propriedades e demais rascunhos. A ativação proposta exige nova confirmação local. Dois testes de contratos adicionados e round trip exercitado no Edge.
- Compatibilidade geométrica: Zod passou a limitar os anéis totais do MultiPolygon a 20, alinhado ao SQL/ADR; mantém 500 vértices/10 polígonos.
- Proposta SQL revisada: INVOKER/search_path vazio, RLS habilitada sem policies permissivas, tabelas/RPC bloqueadas para anon/authenticated. Revogado EXECUTE direto dos triggers para service_role, sem novo private.USAGE; runtime ainda depende de prova em PG17. Prefilter geodésico constante de 100km favorece elegibilidade GiST; EXPLAIN completo ainda pendente.
- Criado `scripts/postgis/` com Compose PostgreSQL17/PostGIS3.7, baseline mínimo, checks de destino/versão/GUC, geometria, roles, rollback de auditoria e duas sessões concorrentes. Rede interna, sem portas, tmpfs, sem credenciais DEV. Arquivos e limites da matriz em `scripts/postgis/README.md`.

| Verificação desta auditoria | Resultado efetivo |
| --- | --- |
| Build completo (`pnpm.cmd -r run build`) | EXIT 0, 11 pacotes/apps |
| Testes offline | 96/96, zero falhas: API72, contratos15, permissões5, utilitários4; processos EXIT 0 |
| Edge (`playwright.geographic-ui.config.cjs`) | 1/1, EXIT 0: import/export, consentimento atual, raio/faixa, desenho Polygon, troca de unidade, Light/Dark e 390/768/1280; zero pageerror/console.error; salvamento/test-point desabilitados |
| Natureza da prova UI | Contexto local controlado, API não iniciada, requests externos bloqueados; não valida Auth/PostGIS |
| SQL/PostGIS isolado | 0 executados; sem versão real disponível. Runner process EXIT 1: Docker não instalado, antes de SQL. Parser PowerShell: zero erros sintáticos |
| Conectados/E2E com fixtures DEV | Não repetidos por restrição expressa de não modificar DEV |

O teste de UI ampliado teve uma falha de seletor (`Raio (m)` em vez de `Raio em metros`), corrigida; a execução final passou. A revisão do novo roteiro SQL também corrigiu delimitadores de blocos antes da entrega. Nenhuma dessas verificações substitui execução PostgreSQL real.

Consulta DEV somente leitura repetida: PostgreSQL17.11; **319 tenants, 154 zonas nominais e 597 pedidos**, 17 migrations, última `20261108151230`; PostGIS não instalado, delivery_areas ausente, service_role sem USAGE em private. Não houve mutação remota, exclusão de tenants históricos, alteração de create_public_order, migration aplicada ou checkout geográfico.

Docker/Podman/PostgreSQL/psql não disponíveis; WSL não instalado. Não foi instalado software. Próximo gate: disponibilizar ambiente isolado autorizado, executar matriz real, revisar planos/roles/concorrência/auditoria e só então avaliar autorização para DEV. Isolamento HTTP e HTTP409 espaciais continuam pendentes com backend ainda não integrado. Working tree e SHA finais serão registrados no relatório Git desta entrega; sem PR nova/merge e sem 03C.5. ADR 013 atualizada com riscos e justificativas.

## Fase 03C.4 — em implementação (09/11/2026)

Branch `feature/03c-4-geographic-delivery-areas`, derivada da main homologada `2f46747`. Auditoria somente leitura confirmou PostgreSQL 17.11, 17 migrations, ausência de PostGIS, RLS nas zonas e checkout nominal transacional. Nenhuma migration/extensão aplicada. Todos os 319 tenants, 154 zonas e 597 pedidos observados são preservados. ADR em `docs/03c/03C4_GEOGRAPHIC_DELIVERY_ARCHITECTURE.md`. Contratos/editor independentes em implementação; persistência/resolvedor/testes conectados espaciais dependem de gate explícito. Não homologada integralmente.

### Entrega independente do gate

- **IMPLEMENTADO E VALIDADO:** contratos estritos de coordenadas, Polygon/MultiPolygon, raio/faixa, taxa, prioridade, confirmação de exclusão e versão esperada; editor `/settings/delivery-areas` com formulário alternativo, desenho Polygon e edição de vértices, prévias vetoriais de círculo/faixa, rascunhos em memória segregados por usuário/tenant/loja, importação/exportação explícita e navegação contextual. Light/Dark e ausência de overflow em 390/768/1280 exercitados no Edge. As skills de Supabase/Postgres orientaram grants/RLS e a proposta de índices; a revisão React levou ao carregamento dinâmico e à desmontagem por contexto.
- **IMPLEMENTADO, AGUARDANDO INTEGRAÇÃO:** contratos e proposta SQL de resolução autoritativa, auditoria transacional por trigger e versionamento; botões remotos permanecem indisponíveis na interface. SQL não foi executado nem homologado.
- **BLOQUEADO POR MIGRATION:** PostGIS, tabelas `delivery_areas`, `delivery_area_modes`, `delivery_area_audit`, endpoint de persistência/teste de ponto e matriz conectada espacial. Proposta `supabase/migrations/proposals/20261109055653_geographic_delivery_areas.sql`, cujo nome foi gerado pelo Supabase CLI. Nenhuma mudança em `create_public_order`, zonas legadas, pedidos ou migrations aplicadas.
- **BLOQUEADO POR FORNECEDOR:** mapa base/tiles. MapLibre 5.24.0 BSD-3-Clause, Terra Draw 1.39.0 MIT e adaptador 1.5.0 MIT fixados; sem acesso externo por padrão. Configuração depende de aprovação explícita e URL HTTPS. Geoapify/MapTiler e hipótese de volume/custos constam da ADR.
- **NÃO IMPLEMENTADO:** edição gráfica multipartes, undo/redo, backend espacial integrado e testes de concorrência/RBAC/RLS das novas tabelas. A entrada de MultiPolygon por GeoJSON está disponível. **FORA DO ESCOPO:** checkout geográfico, geocoding, autocomplete, roteamento e 03C.5.

Validações executadas pelo agente: `pnpm.cmd -r run build` EXIT 0; `pnpm.cmd -r run test` EXIT 0, 122 testes (100 API incluindo suítes conectadas existentes de catálogo/settings, 13 contratos, 5 permissões, 4 utilitários). Após refinamentos, contratos e build do merchant-web repetidos com EXIT 0. A suíte conectada de settings confirmou teardown com zero lojas/tenants/profiles residuais por IDs exatos; os testes anteriores não substituem testes PostGIS. Consulta remota posterior manteve contagens 319/154/597 e última migration `20261108151230`; extensão e tabela geográfica continuam ausentes. Docker e psql não estão no PATH; o roteiro SQL local preparado rejeita banco diferente de `saas_delivery_geo_test` e não foi executado. Não foi realizada regressão E2E de checkout nesta etapa; a API/storefront não foram alterados.

Correção encontrada pela inspeção visual: MapLibre 6.17.0 compilava, mas emitia erro de renderização. A versão 5.24.0 eliminou o erro no E2E e mostrou os contornos reais; teste agora exige que o mapa esteja pronto e sem mensagem de falha. A alternativa sem mapa continua disponível se WebGL falhar. Não há alegação de homologação espacial com base nessa correção.

E2E final: `pnpm.cmd exec playwright test --config playwright.config.cjs settings.spec.cjs public-auth.spec.cjs` EXIT 0, **5/5 aprovados em 48,2s**. Jornada autenticada reaproveita fixture exclusivo e teardown por UUID; cobre nova área radial, taxa, edição sem duplicar rascunho, polígono autointersectante recusado, exclusão com confirmação, desenho real por cliques no canvas, mapa pronto/sem erro, Light/Dark, 390/768/1280 e descarte entre duas lojas. Capturas físicas dessa execução ficam nos artefatos Playwright ignorados em `test-results`; foram inspecionadas pelo agente e não representam evidência de persistência geográfica. Nenhum endpoint espacial foi homologado. Fase 03C.4 **parcial: código independente pronto para auditoria; integração espacial depende de gate**. Não abrir PR nem realizar merge/deploy automaticamente.

## Fase 03C.3 — Configurações da Empresa e das Unidades (09/11/2026)

**Estado: Concluída, revisada pós-auditoria independente e homologada no ambiente de desenvolvimento (09/11/2026) — Pronta para PR.** Segregação modular das configurações do painel administrativo entre os escopos **Empresa (Tenant)**, **Unidade (Loja)** e **Atendimento e Entrega**, com semântica estrita de atualização parcial (preservação de campos omitidos e merge por chave em `address`), rejeição explícita de campos desconhecidos (`.strict()`), concorrência otimista obrigatória (`expectedUpdatedAt`) com UPDATE condicional atômico no PostgreSQL, isolamento HTTP via `AuthGuard`, `TenantGuard`, `StoreGuard` e `PermissionsGuard`, proteção contra adulteração de parâmetro de URL (`x-store-id` vs `:storeId`), auditoria verificada com minimização de PII (`audit.recorded`), blindagem de troca de loja no frontend (`AbortController` + contador monotônico de sequência) e gates de migração revisados.

- **Arquitetura & Especificações (`docs/03c/03C3_SETTINGS_ARCHITECTURE.md`):**
  - **Atualização parcial e rejeição de campos desconhecidos:**
    - `updateTenantInputSchema` e `updateStoreInputSchema` utilizam `.strict()` do Zod, rejeitando com `HTTP 400 Bad Request` qualquer campo desconhecido ou imutável (`slug`, `status`, `id`, `tenant_id`, `settings`, `created_at`, `updated_at`).
    - Distinção estrita entre campo ausente (`undefined` -> preservado sem sobrescrita no banco), campo explicitamente `null` (limpa quando anulável: `document`, `address` e subchaves de `address`) e campo válido informado (validado e normalizado).
    - Em `StoresService.update`, o campo `address` utiliza semântica de JSON Merge Patch (`mergeAddress`): subchaves ausentes são preservadas, subchaves `null` são removidas e subchaves informadas são atualizadas, sem jamais inventar cidade (`"São Paulo"`) ou UF (`"SP"`). A função `assertValidMergedAddress` garante que o endereço resultante do merge, quando não nulo, preserve obrigatoriamente `city` preenchida e `state` (UF válida), rejeitando com `HTTP 400 Bad Request` patches parciais que removam cidade ou UF enquanto mantêm outras chaves de endereço.
    - Estratégia de transição para dados legados: validações de dígitos verificadores de CPF/CNPJ (`isValidCPF`, `isValidCNPJ`), telefone com DDD (`normalizeBrazilianPhone`, 10 ou 11 dígitos) e CEP (`normalizeCEP`, 8 dígitos) incidem apenas sobre os campos efetivamente enviados no `PATCH`. Na interface `/settings/store`, o telefone só é validado e enviado quando modificado pelo operador (`phoneChanged`), permitindo que lojas com telefone legado (8 ou 9 dígitos sem DDD) atualizem livremente nome, documento ou endereço preservando o telefone legado intacto.
  - **Concorrência otimista obrigatória (`expectedUpdatedAt`):**
    - Como `PATCH /tenants/current` e `PATCH /stores/:storeId` são rotas novas, `expectedUpdatedAt` é obrigatório e validado como timestamp ISO 8601 com offset.
    - O `UPDATE` no PostgreSQL inclui `WHERE updated_at = :expectedUpdatedAt` e delega a atualização de `updated_at` ao trigger `public.handle_updated_at()`. Duas gravações simultâneas com a mesma versão resultam em exatamente uma operação vencedora (`HTTP 200`) e outra rejeitada (`HTTP 409 ConflictException`).
  - **Isolamento HTTP, RBAC e Multi-Tenant:**
    - `PATCH /tenants/current`: protegido por `AuthGuard`, `TenantGuard` e `PermissionsGuard` (`Permissions.TENANT_UPDATE`, exclusivo para `owner`); `admin` e demais papéis recebem `HTTP 403 Forbidden`.
    - `GET /stores/:storeId` e `PATCH /stores/:storeId`: protegidos por `AuthGuard`, `TenantGuard`, `PermissionsGuard` (`Permissions.STORE_UPDATE` para `owner`/`admin`) e `StoreGuard`.
    - O `StoreGuard` bloqueia com `HTTP 403 Forbidden` qualquer divergência entre o cabeçalho `x-store-id` e o parâmetro `:storeId` da URL, impedindo que um operador edite outra loja apenas trocando o UUID na URL.
  - **Auditoria verificada e minimização de PII:**
    - Todas as inserções em `audit_logs` (`TENANT_UPDATED`, `STORE_UPDATED`) verificam `{ error }` e retornam `audit: { recorded: boolean }` na resposta HTTP (nunca afirmando auditoria quando a inserção falha, e sem abortar o `UPDATE` já confirmado no banco).
    - Documentos e telefones são mascarados (`maskSensitive`, exibindo apenas os 2 últimos dígitos) e alterações de endereço registram apenas as chaves modificadas (`address_changed_keys`).
    - A fronteira de não-atomicidade entre `UPDATE` e `audit_logs` e a proposta de RPC/trigger para garantia transacional futura estão documentadas no ADR 012.
  - **Blindagem de troca de loja e respostas assíncronas (`apps/merchant-web`):**
    - `apps/merchant-web/src/app/settings/store/page.tsx` e `company/page.tsx` utilizam `AbortController` e contadores monotônicos (`loadSeqRef`, `saveSeqRef`), validando que apenas respostas correspondentes ao `tenantId` e `storeId` atualmente selecionados podem atualizar o formulário.
    - Barreira de renderização (`isStoreMatched`) impede que um formulário carregado para a Loja A seja exibido sob a Loja B durante trocas rápidas.
  - **Revisão da Proposta DDL (`supabase/migrations/proposals/20261109000000_store_operating_hours_and_status.sql`):**
    - Proposta revisada contemplando FK composta `(tenant_id, store_id) REFERENCES public.stores(tenant_id, id)`, prevenção de intervalos sobrepostos via `btree_gist` (`EXCLUDE USING gist`) tanto na linha semanal linear (`weekly_minute_range`) quanto na virada de sábado (`day_of_week = 6`, `spans_next_day = true`) para domingo (`day_of_week = 0`, `wrapped_weekly_minute_range`), exclusão mútua declarativa impedindo coexistência de marcador de dia fechado (`is_closed = true`) com turnos abertos (`is_closed = false`) no mesmo dia/data (`excl_store_operating_hours_closed_vs_open` e `excl_store_operating_exceptions_closed_vs_open`), suporte a turnos que atravessam a meia-noite (`spans_next_day`), dias fechados sem horários artificiais (`open_time`/`close_time` `NULL` quando `is_closed = true`), tabela de exceções de calendário (`store_operating_exceptions`), backfill compatível com lojas existentes (`schedule_enforced = false`), RLS + `REVOKE` para `anon`/`authenticated` e políticas controladas para o bucket `merchant-branding`.
    - Status: **PROPOSTA DOCUMENTADA — NÃO APLICADA NO BANCO SUPABASE DEV**.

- **Validações e Testes Automatizados:**
  - Build do monorepo: `pnpm -r run build` concluído com EXIT 0 em todos os 11 pacotes e apps.
  - Testes do monorepo: `pnpm -r run test` concluído com EXIT 0 (113/113 testes passando: 100 em `@saas/api`, 5 em `@saas/permissions`, 4 em `@saas/contracts`, 4 em `@saas/utils`).
  - Testes Unitários e Pipeline HTTP de Settings (`apps/api/src/settings.service.test.ts`): 11/11 suítes passando, incluindo validadores BR (CPF/CNPJ/CEP/telefone), semântica parcial e `.strict()` nos contratos Zod, preservação de campos omitidos, merge de endereço com validação estrutural do resultado (`assertValidMergedAddress`), preservação de telefone legado (8 ou 9 dígitos) ao atualizar nome ou endereço, rejeição de alteração explícita do telefone para valor inválido, falha simulada de auditoria (`audit.recorded = false`) e pipeline HTTP completo atravessando os guards reais do NestJS.
  - Testes Conectados HTTP + PostgreSQL DEV (`apps/api/src/settings-connected.test.ts`): 9/9 cenários aprovados contra instância NestJS real e Supabase DEV (`zuysaglsyixtxszmrlex`):
    - Cenários 1–3: Consulta autenticada, atualização pelo `owner`, preservação parcial de `document`, mascaramento de PII em `audit_logs` e bloqueio de `admin` em `/tenants/current` com `HTTP 403`.
    - Cenário 4: Duas gravações realmente concorrentes (`Promise.all`) na mesma versão em `/tenants/current` -> uma `HTTP 200` e uma `HTTP 409 Conflict`.
    - Cenários 5–8: Atualização de loja por `admin`, merge parcial de `address` sem perda de chaves anteriores, bloqueio de `attendant` (`HTTP 403`), bloqueio de tenant cruzado (`HTTP 403`), loja de outro tenant (`HTTP 403`), adulteração de `:storeId` na URL com `x-store-id` divergente (`HTTP 403`), e rejeição de campos proibidos (`slug`, `status`) ou ausência de `expectedUpdatedAt` (`HTTP 400`).
    - Cenário 9: Duas gravações realmente concorrentes (`Promise.all`) na mesma versão em `/stores/:storeId` -> uma `HTTP 200` e uma `HTTP 409 Conflict`.
    - Teardown estrito por UUIDs exatos com verificação de `{ error }` nulo em todas as exclusões e contagem residual = 0 para lojas, tenants, profiles e usuários Auth.
  - Testes E2E no Playwright:
    - `settings.spec.cjs`: 1 passed (30.9s) — login, onboarding, hub `/settings`, edição de empresa e unidade com CNPJ válido, simulação de respostas fora de ordem (atraso de 1200ms na Loja A) e alternância rápida entre duas lojas comprovando que dados antigos nunca sobrescrevem a loja ativa e que cidade/UF não são inventadas, além de teardown estrito por UUID com exclusão incondicional do usuário Auth e verificação de `{ error }` em cada DELETE.
    - `authenticated-flow.spec.cjs`: 1 passed (2.8m) — regressão comercial e operacional completa.
    - `product-editor.spec.cjs`: 1 passed (1.6m) — regressão completa do editor integrado de produtos e publicação transacional.
    - `public-auth.spec.cjs`: 4 passed (2.8s) — rotas públicas, recuperação de senha, responsividade e temas.
  - Preservação de dados históricos: os 11 tenants históricos do ambiente DEV permanecem intactos.

## Fase 03C.2 — Editor Integrado de Produtos (08/11/2026)

**Estado: Concluída e homologada no ambiente de desenvolvimento (08/11/2026).** Implementação da experiência comercial unificada de cadastro e edição de produtos, com gate transacional atômico no PostgreSQL via RPC, concorrência otimista ponta a ponta, blindagem estrita de criação e proteção de endpoints legados.

- **Arquitetura & ADR 011 (`docs/03c/03C2_EDITOR_ARCHITECTURE.md`):**
  - Definição do ciclo de vida do agregado de produto com separação clara de três camadas: alterações em memória pendentes de salvamento (`isDirty`), backup local de recuperação no `localStorage` por usuário/tenant/loja (`saas_draft:${userId}:${tenantId}:${storeId}:${productId || 'new'}` com cancelamento estrito de timers para evitar regravação tardia), e estado confirmado pelo servidor via HTTP.
  - Blindagem de criação (`POST /catalog/products`): contrato `productInputSchema` e `CatalogService.createProduct` exigem estritamente `status: 'draft'`, rejeitando tentativas de criação com status `active`, `archived` ou `inactive` com `HTTP 400 BadRequestException`.
  - Idempotência verificável na criação de produtos via UUID do cliente (`clientDraftId`), com detecção de retentativas idênticas e rejeição com `HTTP 409 Conflict` para reutilização com dados divergentes ou IDs de outros tenants.
  - Publicação com fail-closed estrito: ausência da RPC no banco resulta em `HTTP 503 ServiceUnavailableException` controlado, eliminando fallback silencioso para operações não-transacionais.
  - Bloqueio incondicional em produção: inicialização do módulo (`onModuleInit`) aborta com erro fatal de segurança caso `ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=true` seja configurado em ambiente de produção.
  - Resposta da RPC sem erro só é aceita se o payload provar a publicação (`id`, `tenant_id` e `status: 'active'`); `{ data: null, error: null }`, `{}` ou payload incompatível resultam em HTTP 500 sem fallback.
  - Migration transacional `20261108151230_publish_catalog_product_atomic_rpc.sql` aplicada com sucesso no Supabase DEV `zuysaglsyixtxszmrlex`:
    - Validação de loja ativa (`stores.status = 'active'`).
    - Locks determinísticos anti-deadlock (`catalog_products FOR UPDATE`, `catalog_categories FOR SHARE`, `catalog_variants FOR SHARE ORDER BY id ASC`, `catalog_product_groups FOR SHARE ORDER BY group_id ASC`, `catalog_modifier_groups FOR SHARE ORDER BY id ASC`, `catalog_modifier_options FOR SHARE ORDER BY id ASC`).
    - Validação de coerência comercial com o checkout (ao menos 1 variação ativa com preço $\ge 0$, grupos ativos com limites consistentes, verificação de capacidade suficiente de opções para atender a `min_quantity`, opções ativas com preços válidos e seeding de disponibilidade por loja).
    - Restrição de execução exclusiva para `service_role` (código PostgreSQL 42501 para anon/authenticated), search_path blindado (`SET search_path = ''`). `p_actor_id` reservado para auditoria futura e não utilizado nesta fase.
    - Estratégia de retry transitório na API para `40P01` (deadlock) e `40001` (serialization failure): até 3 tentativas, backoff linear sem jitter, com mapeamento para `HTTP 409 Conflict`.
  - Centralização de transições de status: `PUT /catalog/products/:id` utiliza `updateProductInputSchema` (onde `status` é opcional e não possui valor padrão), preservando o status ativo de produtos editados e delegando tentativas de ativação direta ao mesmo gate autoritativo de publicação.
  - Bloqueio otimista de concorrência ponta a ponta via `expectedUpdatedAt` (retornando `HTTP 409 Conflict` em caso de concorrência tanto na edição quanto na publicação).
  - Documentação da fronteira arquitetural: os locks pessimistas no PostgreSQL (`FOR UPDATE`, `FOR SHARE`) atuam como barreira estrita de isolamento ACID durante o ciclo de vida da transação da RPC; após o commit, os locks são liberados. Alterações imediatas em sub-entidades (variações/complementos) de produtos já ativos persistem diretamente nas tabelas de catálogo por ausência de schema de staging de agregado (`catalog_product_drafts`), sendo filtradas dinamicamente no momento da leitura pelo Storefront (`PublicCatalogService.menu`).

- **Rotas e Shell Administrativo:**
  - `/catalog/products/new`: criação com 5 etapas guiadas (Informações básicas, Tamanhos e preços, Complementos, Disponibilidade na loja e Revisão/Publicação).
  - `/catalog/products/[id]/edit`: edição do agregado existente com reidratação imediata e preservação de status ativo.
  - Stepper de navegação com status de prontidão em tempo real, distinção visual entre validação preliminar de interface e validação autoritativa do servidor, indicador de alterações não salvas (`isDirty`), guard de navegação (`beforeunload`) e suporte responsivo (Desktop 1280px com preview fixo na coluna lateral, Tablet 768px e Mobile 390px com abas alternáveis "Formulário" / "Prévia comercial").
  - Modais inline contextuais para criação imediata de categorias (`+ Nova categoria`) e grupos de complementos com opções (`+ Novo grupo`).

- **Validações e Testes Automatizados:**
  - Build do monorepo: `pnpm -r run build` concluído com EXIT 0 em todos os 11 pacotes e apps (`@saas/api`, `@saas/merchant-web`, `@saas/storefront`, `@saas/ui`, `@saas/permissions`, etc.).
  - Testes da API: `pnpm --filter @saas/api test` concluído com EXIT 0 (79/79 testes passando, incluindo 62 unitários e 17 conectados contra a RPC real do PostgreSQL).
  - Testes conectados pós-migration (`catalog-connected.test.ts`): 17/17 cenários da matriz ADR 011 executados e aprovados contra o banco DEV real com isolamento estrito:
    - Prevenção de escrita parcial e integridade: checagens relacionais prévias da RPC abortam antes do seeding; status 'draft' preservado no PostgreSQL com 0 registros órfãos em `catalog_store_variants`.
    - Concorrência entre sessões independentes comprovada: publicações concorrentes serializadas com determinismo (ambas as respostas validadas com status 'active' e zero duplicações no banco); inativações simultâneas em sessões paralelas de categorias, variações e grupos de complementos avaliadas deterministicamente pelos locks PostgreSQL com checagem de erro nulo (`deactResult.value.error === null`), confirmação no PostgreSQL e validação do comportamento do Storefront.
    - Segurança e RBAC comprovados: chamadas diretas anon E authenticated negadas pelo PostgreSQL com código `42501` (sessão JWT real criada para usuário temporário); chamadas com tenant/loja cruzados bloqueadas com 403 Forbidden.
    - Execução da rotina de retry: retentativa após erro transitório `40P01` comprovada com 2 chamadas e sucesso; persistência de 3 erros esgota tentativas com HTTP 409 Conflict.
    - Storefront e checkout integrados: consulta bem-sucedida aos endpoints públicos do storefront (`PublicCatalogService.menu` e `product`) e cálculo do checkout via serviço real em centavos inteiros (3600¢ = R$ 36,00).
    - Limpeza de fixtures estrita por identificadores exatos: exclusão restrita aos UUIDs criados pela execução (sem wildcards em slugs); verificação do resultado de `deleteUser`; contagem residual no banco DEV = 0 produtos e 0 tenants.
  - Testes do monorepo: `pnpm -r run test` concluído com EXIT 0 em todos os 11 pacotes do workspace.
  - Testes E2E no Playwright:
    - `product-editor.spec.cjs`: 1 passed (2.1m) — executado contra a aplicação integrada e a RPC real do banco com `ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'false'` forçado, `reuseExistingServer: false` e conexão exclusiva ao Supabase DEV. Cobertura da jornada completa: criação de categoria contextual, persistência de rascunho com indicador `Sincronizado`, upload de imagem real descartável (PNG válido de 1x1 pixel gerado dinamicamente com magic bytes) via UI, validação de decodificação real no navegador (`naturalWidth > 0`), acesso autorizado via URL assinada Supabase, renderização da foto na prévia comercial e checklist autoritativo do servidor (`Foto cadastrada.`, `Categoria ativa`, `Nome do produto`, `Tamanhos e preços`). Sincronização do timestamp `updated_at` através dos endpoints de imagem para blindagem de concorrência otimista. Publicação atômica confirmada via RPC, reabertura para edição e reidratação comprovadas. Teardown rigoroso de dependências focado estritamente nos UUIDs criados pela execução: limpeza na tabela real `public.catalog_image_cleanup`, varredura paginada e exclusão de objetos no bucket privado `catalog-images` com verificação de `{ error }` nulo (zero chamadas silenciadas com `.catch(() => {})`), confirmação de 0 resíduos de storage e banco do tenant executado, sem dependência frágil de contagem fixa de registros pré-existentes.
    - `authenticated-flow.spec.cjs`: 1 passed (2.6m) — regressão completa de onboarding, autenticação, catálogo, pedidos e configurações administrativas.
    - `public-auth.spec.cjs`: 4 passed (2.5s) — rotas públicas, recuperação de senha e alternância de temas.
  - Auditoria e preservação de registros pré-existentes: os 143 registros existentes em `public.catalog_image_cleanup` pertencem a outros tenants ativos do ambiente DEV (0 órfãos e 0 vinculados aos 11 tenants históricos) e foram integralmente preservados; os 11 tenants legados pré-existentes (`Hamburgueria Premium <id>`) permanecem inalterados.

## Fase 02A.2 — refatoração administrativa (05/11/2026)

**Estado: concluída e validada no ambiente de desenvolvimento.** O painel recebeu shell compartilhado, navegação responsiva e páginas separadas de produtos, categorias e complementos; `/catalog` redireciona para produtos. As ações de catálogo foram colocadas no contexto dos itens, com formulários em modal, e o dashboard passou a mostrar apenas dados e acessos disponíveis. A empresa e a loja ativa são obtidas do contexto autenticado; a troca de loja atualiza as consultas. Módulos futuros não são apresentados como operacionais.

As rotinas técnicas de imagens foram movidas para `/catalog/maintenance`. Uma permissão específica no pacote RBAC reserva os endpoints de manutenção a administradores autorizados; o backend continua aplicando os guards existentes. Não houve alterações em migrations ou na modelagem. Build e 28 testes automatizados passaram; a regressão conectada passou em 18 grupos e cinco testes no Edge passaram. O middleware foi movido para `src/middleware.ts`, restaurando a proteção de rotas após logout.

## Fase 02A.1 — validação final (05/11/2026)

**Fase 02A concluída e validada no ambiente de desenvolvimento**, dentro do escopo administrativo solicitado. As migrations `20261105162150_catalog_storage_cleanup`, `20261105163356_catalog_product_search` e `20261105204613_catalog_product_summaries` foram aplicadas após dry-run. Elas registram descartes de imagens em fila com RLS e acesso direto negado, adicionam pesquisa paginada por disponibilidade e incluem categoria, faixa de preços e disponibilidade da loja na listagem. A API oferece diagnóstico, descoberta paginada de órfãos por tenant, processamento periódico enquanto está ativa e nova tentativa manual, até cinco tentativas, com verificação de referências antes da exclusão pelo Storage. Arquivos de upload são registrados antes do envio; a troca de imagem enfileira o arquivo anterior na transação. A continuação de varreduras grandes foi validada em teste unitário com 5.100 objetos simulados.

A API passou a oferecer consulta de grupos associados, desassociação, variações com disponibilidade/preço da loja e pesquisa paginada por nome, categoria, status e disponibilidade na loja ativa. A interface adiciona edição de variação, grupo e opção, desassociação, busca/paginação de categorias e produtos, imagens na listagem e seleção de loja. O identificador de entitlement efetivo é `catalog`, não `digital_menu`. A matriz RBAC segue no código e as tabelas administrativas permanecem com acesso direto negado; o cliente administrativo do backend depende dos guards e filtros por tenant.

Validações desta execução: diagnóstico inicial com build e 24 testes aprovados; build final e 27 testes automatizados aprovados, incluindo falha simulada, processamento da fila e cursor de varredura em unidade; 17 grupos de regressão conectada passaram, cobrindo preços e disponibilidade independentes para duas lojas, vínculo de loja de usuário comum, plano temporário sem `catalog` bloqueado e revertido, isolamento e Storage. Uma falha de Storage foi simulada com banco real, registro persistido e posterior remoção do objeto de teste no Storage real; duas instâncias do processador preservaram uma imagem referenciada. O teste no Edge passou com cadastros, edições, busca, troca de loja, upload com prévia, duplo clique, módulo desabilitado, paginação de 22 categorias e 22 produtos, temas e verificação de largura em celular, tablet e desktop. As migrations constam no histórico remoto. O Advisor mantém oito avisos informativos de RLS sem policies nas tabelas acessíveis apenas à API, e avisos anteriores de `complete_onboarding` e senhas vazadas.

Limites e pendências não bloqueantes: a varredura acima de 5.000 objetos foi simulada em unidade, e o processamento da fila depende de uma API ativa; após cinco falhas, a tarefa exige investigação administrativa. Um erro de hidratação observado no Edge foi rastreado ao ícone do tema escuro, corrigido e revalidado. O callback PKCE específico permanece pendente não bloqueante conforme decisão anterior do proprietário. A Fase 02B não foi iniciada. Base Git anterior: `0c73b51`; alterações desta etapa registradas em commit próprio, sem push.

Repetições posteriores foram interrompidas por uma pausa prolongada e falha de resolução DNS: houve HTTP 401 por expiração de sessão e `ENOTFOUND` para o Supabase. Uma assinatura de tenant exclusivo de teste que permanecia no plano temporário foi restaurada ao plano original por consulta administrativa; verificou-se que não restaram planos temporários. Os scripts passaram a repetir a restauração em caso de falha transitória. Não há evidência de que a interrupção represente falha funcional permanente.

## Fase 02A — em implementação (05/11/2026)

**Estado: parcial; critérios de aceite ainda não atendidos.** No projeto de desenvolvimento autorizado foram aplicadas, após dry-run, `20261105061526_catalog_foundation` e `20261105152619_catalog_images`. O histórico remoto contém nove migrations; as sete tabelas novas têm RLS habilitada. As tabelas não têm policies para clientes comuns e seus privilégios foram revogados: o acesso administrativo passa pela API com autenticação, tenant, loja, RBAC e entitlement `catalog`. O Advisor informa sete tabelas com RLS sem policy, escolha deliberada de negar acesso direto, além dos avisos anteriores sobre `complete_onboarding` e proteção de senhas vazadas.

Implementados: categorias, produtos, variações, grupos e opções, associação de grupos, configuração de disponibilidade/preço por loja, cálculo no servidor em centavos, bucket privado e envio/consulta temporária/remoção de imagem. A página `/catalog` oferece cadastros em modal e edição básica de categorias e produtos. A matriz RBAC continua em `@saas/permissions`; as tabelas de permissões do banco continuam vazias.

Validação real: build completo aprovado; 24 testes automatizados aprovados, incluindo rejeição de módulo ausente em teste unitário; regressão conectada passou em 12 grupos, com contas comuns em dois tenants, incluindo acesso cruzado pela API e Data API, papel sem permissão de criação, preço, limites, upload privado e remoção. No Edge, passou o fluxo com criação de categoria, produto, variação, disponibilidade, grupo e complemento em modais, edição de produto, alternância de tema e viewport móvel. Contas foram criadas administrativamente apenas para testes, sem envio de e-mail; isso não valida confirmação nem PKCE. O teste específico do callback PKCE segue pendente não bloqueante conforme decisão do proprietário.

Pendências: ampliar gestão e visualização de variações, opções e imagens na listagem, filtros/paginação e validações de formulário; comprovar módulo desabilitado em ambiente conectado, preços e disponibilidade em duas lojas do mesmo tenant e os demais fluxos e estados de interface. A validação de imagem verifica extensão, MIME e assinatura inicial, sem decodificação completa. Avaliar limpeza de objetos quando o Storage informa `cleanupPending`, e evolução para servir imagens no cardápio público sem expor operações administrativas. A Fase 02B não foi iniciada.

## Estado atual — atualização do proprietário (05/11/2026)

**Fase 01: fluxo geral validado manualmente; apta para iniciar o planejamento e a execução da Fase 02 quando autorizada.** O proprietário informou que realizou cadastro, recebeu o e-mail de confirmação, fez login e concluiu o onboarding. A recuperação de senha também foi aprovada manualmente em etapa anterior. Essas validações são relatos do proprietário e não uma nova execução automatizada nesta sessão.

O teste específico da troca do código PKCE por sessão no mesmo contexto do navegador permanece **não comprovado e não bloqueante para a evolução**, conforme orientação do proprietário. O erro `email rate limit exceeded` permanece registrado como limitação conhecida do serviço de e-mail do Supabase Free em desenvolvimento. Não foram realizados novos cadastros nesta atualização.

Na confirmação de segurança em 05/11/2026, o histórico remoto apresentou sete migrations e as 13 tabelas públicas estavam com RLS habilitada. A última regressão conectada documentada passou em oito grupos com sessões comuns, incluindo isolamento entre tenants, alteração de papel, concorrência no onboarding e entitlements; ela não foi reexecutada nesta atualização. A última validação local registrou build aprovado, 21 testes unitários e cinco testes no Edge.

O Security Advisor ainda sinaliza a RPC pública `complete_onboarding` como `SECURITY DEFINER` executável por usuários autenticados, e a proteção contra senhas vazadas está desativada no plano Free. Permanecem recomendações de validar o PKCE especificamente, avaliar rate limiting para a RPC e tratar senhas vazadas antes de produção. As tabelas `permissions` e `role_permissions` estão vazias no banco; a matriz RBAC atual do backend usa o pacote de código, e a integração dessas tabelas permanece a verificar.

As seções abaixo são registros históricos de cada etapa; suas marcações refletem o conhecimento disponível na ocasião e não substituem este estado atual.

## Fase 01.5 — confirmação PKCE (05/11/2026)

### Tentativa após autorização do proprietário

O proprietário autorizou a remoção da conta criada exclusivamente para este teste. Antes da exclusão, foram confirmados ausência de perfil, sessões de login, vínculos de tenant e vínculos de loja. A conta de teste foi removida pela API administrativa; a consulta posterior confirmou que não há conta para esse endereço. A operação não é reversível, mas a conta pode ser recriada pelo cadastro.

Uma única tentativa de recriação no Edge, às 03h05 de 05/11/2026 (São Paulo), recebeu HTTP 429 (`over_email_send_rate_limit`). Não houve nova tentativa após esse resultado. O teste de callback e sessão na mesma instância do navegador permanece bloqueado; a fase continua parcial. Nenhum link, código, senha ou segredo foi registrado.

**Estado: parcialmente validada.** O frontend local respondeu em `localhost:3000`. A configuração hospedada tinha Site URL local, template de confirmação com `ConfirmationURL` e lista de Redirect URLs vazia. Foram adicionados apenas `http://localhost:3000/auth/callback` e `http://localhost:3000/reset-password`; a Site URL e o template não foram alterados.

O cliente e o servidor `@supabase/ssr` utilizam PKCE. O cadastro de uma nova conta de teste no Edge foi aceito, o cookie do verificador estava presente e o e-mail foi entregue. A automação de teste encerrou seu canal de entrada antes de abrir o link no mesmo contexto, e a conta passou a constar como confirmada sem sessão no navegador de teste. Assim, o processamento do callback e o estabelecimento da sessão **não foram comprovados**. Uma tentativa de reenvio para essa conta já confirmada retornou resposta genérica, sem um novo e-mail; não se considerou a resposta como prova de envio.

A conta em questão não possuía vínculos de tenant ou loja. Sua remoção posterior foi explicitamente autorizada pelo proprietário, conforme atualização acima. Outros dados de teste não foram removidos.

## Fase 01.4 — revisão Git e callback (05/11/2026)

Primeiro commit criado: `3d289eba65e96f5bb7f8b68afadc8d509ee702d7` — `chore: establish multi-tenant SaaS foundation and authentication`. Este registro foi adicionado depois do commit e permanece como alteração local até ser versionado em um próximo commit.

**Estado: parcial.** O usuário autorizou a identidade local do Git e a criação do primeiro commit. Foram corrigidos avisos de formatação nos arquivos não publicados. `git diff --cached --check` mantém apenas três avisos de linha em branco final nas migrations já aplicadas `00001`, `00002` e `00003`, preservadas sem alteração conforme solicitado.

- O endereço de teste informado anteriormente recebeu um e-mail deste projeto, comprovando que era aceito pelo serviço naquele envio. O último novo cadastro atingiu o limite de e-mail; não foram feitas novas tentativas nesta etapa. A configuração de SMTP customizado não foi alterada.
- Docker CLI não foi encontrado no PATH; não foi possível iniciar Supabase local com Mailpit. A máquina informa aproximadamente 7,4 GiB de RAM e espaço em disco disponível, mas isso não comprova disponibilidade dos recursos necessários para o stack local.
- A implementação usa `createBrowserClient` para PKCE e a rota `/auth/callback` usa `exchangeCodeForSession()`, grava cookies na resposta e restringe o destino. Middleware verifica claims e protege onboarding/dashboard. O fluxo completo de e-mail com o mesmo navegador ainda precisa ser comprovado; confirmação por administrador não é evidência desse fluxo.
- Após a normalização de formatação, o build completo e os 21 testes unitários passaram novamente. Na etapa anterior, passaram 8 grupos de regressão conectada e 5 testes de navegador. A recuperação foi aprovada manualmente pelo proprietário. A Fase 01 não está concluída.

## Fase 01.3 — callback de confirmação (05/11/2026)

**Estado: parcial.** O fluxo existente usa PKCE: o navegador inicia o cadastro e a rota `/auth/callback` troca o código por sessão. O link deve ser aberto no mesmo navegador e dispositivo para preservar o verificador PKCE. A entrega e a confirmação de e-mail foram observadas na etapa anterior, mas o retorno completo na mesma sessão ainda não foi comprovado.

- No novo teste real, o proprietário informou `email rate limit exceeded`; o limite de envio impediu receber outro link. Não se deve confundir a confirmação administrativa dos usuários de teste com a validação desse fluxo.
- O callback agora restringe `next` aos caminhos internos `/dashboard` e `/onboarding`. Para link inválido ou expirado, o login apresenta erro e permite solicitar outro e-mail de confirmação; o cadastro também explica o limite de envio.
- A regressão conectada executada nesta etapa passou em 8 grupos, incluindo onboarding, concorrência, leitura e escrita cruzadas, papéis, lojas e entitlements. O build completo, 21 testes unitários e 5 testes no Edge passaram após as alterações. O E2E usa confirmação administrativa para a conta de navegação e, portanto, não comprova o callback real.
- O Security Advisor mantém o alerta intencional da RPC `public.complete_onboarding`, que exige usuário autenticado e usa trava transacional. A organização está no plano Free; segundo a documentação oficial, a proteção contra senhas vazadas está disponível apenas no Pro ou superior e permanece desativada.
- O proprietário informou que revogou e substituiu a chave anteriormente exposta. O autor Git foi configurado localmente com os dados fornecidos pelo proprietário. O primeiro commit ainda não foi criado: o teste real do callback está bloqueado pelo limite de envio e `git diff --cached --check` identificou espaços e linhas em branco de arquivos já existentes, inclusive migrations aplicadas, que foram preservadas. A inspeção automatizada dos 132 arquivos preparados não encontrou chaves secretas conhecidas.

## Fase 01.2 — trabalho em andamento (05/11/2026)

### Atualização após rotação e testes conectados

- O proprietário informou que a secret key exposta foi revogada e substituída; a nova chave autenticou a API administrativa com o cliente oficial. Os valores não foram registrados.
- Após novo dry-run, a migration `20261105043933_private_rls_helpers` foi aplicada e confirmada no histórico. O Security Advisor deixou de apontar as três funções auxiliares: resta o alerta intencional da RPC pública `complete_onboarding` e o alerta de proteção contra senhas vazadas desativada.
- A regressão conectada após a migration passou nos 8 grupos do script de isolamento, concorrência, login, renovação, logout e consulta de entitlements starter restrita ao tenant; foram criados usuários e tenants exclusivos de teste, com confirmação administrativa. Não existe ainda endpoint comercial protegido por módulo para testar sua execução ponta a ponta.
- No Edge headless passaram 5 testes: rota protegida, recuperação acessível a usuário deslogado, callback inválido, formulário móvel, Light/Dark, e login/onboarding/dashboard, recarga de sessão, cadastro de segunda loja em modal, troca de loja e logout. A conta para o teste completo de navegador foi confirmada administrativamente; isto não substitui a confirmação por e-mail.
- Um cadastro separado, solicitado pelo formulário e com o endereço de teste informado pelo proprietário, enviou um e-mail recebido e confirmado pelo proprietário. O banco confirmou `email_confirmed_at` e o login com a conta funcionou; o proprietário relatou que a página de retorno não pôde ser acessada. A confirmação de entrega foi validada, mas o callback completo permanece não validado. O proprietário informou posteriormente que testou e aprovou a recuperação por e-mail no navegador; o detalhamento das etapas e o login após a troca não foram observados pela automação.
- Uma senha aleatória para esse teste foi gerada em `.env.test.local` ignorado pelo Git; não foi impressa em logs.

**Parcial — não declarar a Fase 01 concluída.** O banco de desenvolvimento possui sete migrations e 13 tabelas com RLS. A migration `20261105043933_private_rls_helpers.sql` moveu as três funções auxiliares de RLS para o schema `private`, preservando os vínculos das policies e a permissão de execução por `authenticated`; a regressão conectada passou após sua aplicação.

- Uma secret key foi exposta no contexto enviado pelo editor; o proprietário informou que a revogou e substituiu. Não reproduzir chaves em logs ou documentação.
- A RPC pública `complete_onboarding` permanece `SECURITY DEFINER` e executável por `authenticated`, intencionalmente: confere `auth.uid()`, valida slug e serializa reenvios antes de chamar a função interna sem permissão direta para usuários comuns. Seu alerta no Security Advisor deve continuar acompanhado; RLS não protege diretamente a RPC.
- As funções auxiliares checam a identidade a partir de `auth.uid()` e existem para evitar recursão nas policies de memberships. O movimento para `private` não altera o modelo de autorização e requer regressão real após aplicação.
- O Security Advisor também apontou proteção contra senhas vazadas desativada. Habilitar no Supabase Auth se disponível no plano do projeto; não foi alterada nesta sessão.
- Foram corrigidos: acesso deslogado à recuperação de senha; erro explícito para callback inválido; preservação de cookies em redirecionamentos; falha de consulta de tenants deixando de ser tratada como ausência de tenant; e o botão Light/Dark usando o contexto local, conforme ADR 007.
- O build do monorepo passou. Os resultados de navegador e confirmação por e-mail estão detalhados acima; a recuperação foi aprovada pelo proprietário, e o retorno completo do link de confirmação continua pendente.
- O `.gitignore` protege variantes de `.env`, resultados de testes e artefatos; a inspeção dos arquivos candidatos não encontrou valores reais conhecidos de credenciais. O commit inicial está em preparação; `main` ainda não tem commits e nenhum histórico foi reescrito.
- O planejamento sem implementação do catálogo está em `docs/PLANEJAMENTO_FASE_02.md`.

## Fase 01.1 — diagnóstico em 05/11/2026

### Atualização após conexão real

O proprietário confirmou o projeto `Sistema-SaaS-PRO` como desenvolvimento. Em 05/11/2026 a CLI autenticada executou o `db push --dry-run` pelo Session Pooler IPv4 e aplicou `00001`, `00002`, `00003`, `00004`, `20261105040129` e `20261105042903`. O histórico remoto confirmou as primeiras cinco; a última corrige o `search_path` da função `handle_updated_at`. Foram encontradas 13 tabelas públicas, todas com RLS ativada; isso não comprova isolamento. A configuração pública do frontend foi criada localmente em `.env.local` ignorado pelo Git.

O Supabase Security Advisor apontou quatro funções `SECURITY DEFINER` executáveis por `authenticated` (RPC de onboarding e três funções auxiliares de RLS) e proteção contra senhas vazadas desativada. A execução das funções é prevista pelo desenho atual, mas sua exposição deve ser acompanhada. A secret key foi validada com o cliente oficial (`auth.admin.listUsers`, HTTP 200); o diagnóstico anterior de HTTP 401 foi um falso negativo da forma de teste.

O teste conectado `apps/api/scripts/validate-supabase-dev.cjs` passou em sete grupos: duas contas exclusivas criadas administrativamente e login com sessão comum; login inválido; API sem autenticação; onboarding de duas empresas com quatro requisições simultâneas e reenvio; bloqueio de leitura/escrita cruzada, de loja externa e de alteração de papel; renovação de sessão; e logout local. Uma consulta ao banco confirmou dois tenants, duas lojas e dois vínculos de cada tipo. As contas foram marcadas como confirmadas pela API administrativa: confirmação por e-mail, recuperação por e-mail e E2E do navegador permanecem não validados.

**Estado: parcialmente validada; e-mails e E2E do navegador ainda pendentes.** O proprietário confirmou `Sistema-SaaS-PRO` (`zuysaglsyixtxszmrlex`) como ambiente de desenvolvimento. Antes da aplicação, o conector confirmou schema `public` sem tabelas e histórico de migrations vazio.

- Git 2.56.0 foi localizado em `C:\Program Files\Git\cmd` e adicionado ao PATH do usuário. A branch `main` não possui commits e os arquivos existentes estão não rastreados; nenhum commit foi criado.
- As migrations históricas foram movidas, sem alterar seu conteúdo, de `packages/database/migrations` para a fonte única `supabase/migrations`. A migration adicional `20261105040129_harden_onboarding_and_rls.sql` prepara correções de concorrência e autorização, ainda não testadas em PostgreSQL.
- A análise identificou que a RPC anterior pode retornar `owner` a um membro não proprietário e que retries concorrentes não são serializados. Também foi identificada exposição de lojas para membros sem vínculo. A migration adicional e as mudanças na API procuram corrigir esses casos; não são evidência de isolamento até serem testadas com usuários comuns.
- O dry-run e a aplicação foram executados pelo Session Pooler IPv4 depois da autenticação da CLI. Nenhum `db reset` foi executado.
- As chaves e URL foram validadas; `apps/merchant-web/.env.local` foi criado localmente e está ignorado pelo Git.
- `pnpm.cmd -r run build` passou e `pnpm.cmd -r run test` passou com 21/21 testes unitários, incluindo a rejeição de acesso a loja sem vínculo. A validação conectada é detalhada acima.

Para continuar: validar confirmação e recuperação usando uma caixa de e-mail de teste acessível, executar o fluxo no navegador e avaliar os alertas remanescentes do Security Advisor.

> **Última atualização:** 2026-11-04
> **Fase atual:** Fase 00 — Fundação
> **Status geral:** ✅ FASE 00 CONCLUÍDA E VALIDADA

---

## Resumo Executivo

A Fase 00 da plataforma foi concluída com validação completa de build e testes automatizados. O monorepo está estruturado, todas as aplicações compilam sem erros, 18 testes automatizados passam e a documentação de arquitetura está publicada.

A integração com Supabase está **implementada mas aguarda credenciais reais** para ser testada em ambiente conectado.

---

## Resultados de Validação — 2026-11-04

### Build do Monorepo

```
pnpm -r run build → EXIT 0 ✅
```

| Pacote/App          | Ferramenta    | Status         |
|---------------------|---------------|----------------|
| `packages/config`   | `tsc`         | ✅ OK          |
| `packages/utils`    | `tsc`         | ✅ OK          |
| `packages/contracts`| `tsc`         | ✅ OK          |
| `packages/permissions`| `tsc`       | ✅ OK          |
| `packages/tenant`   | `tsc`         | ✅ OK          |
| `packages/auth`     | `tsc`         | ✅ OK          |
| `packages/database` | `tsc`         | ✅ OK          |
| `packages/ui`       | `tsc`         | ✅ OK          |
| `apps/api`          | `nest build`  | ✅ OK          |
| `apps/merchant-web` | `next build`  | ✅ OK (8 rotas)|

### Testes Automatizados

```
pnpm -r run test → EXIT 0 ✅ — 18/18 testes passando
```

| Pacote              | Testes | Passou | Falhou |
|---------------------|--------|--------|--------|
| `packages/utils`    | 4      | ✅ 4   | 0      |
| `packages/contracts`| 4      | ✅ 4   | 0      |
| `packages/permissions`| 4    | ✅ 4   | 0      |
| `apps/api`          | 6      | ✅ 6   | 0      |
| **Total**           | **18** | **18** | **0**  |

**Cobertura dos testes da API:**
- `AuthGuard` — rejeita header Authorization ausente (401)
- `AuthGuard` — rejeita token Bearer inválido (401)
- `TenantGuard` — rejeita requisição sem `x-tenant-id` (400)
- `TenantGuard` — rejeita usuário não-membro do tenant (403)
- `RequirePermissions` — define metadata corretamente no handler
- `RequireModule` — define metadata de módulo corretamente no handler

---

## Checklist Fase 00

### Infraestrutura e Monorepo

- [x] **Monorepo estruturado** — Turborepo + pnpm workspaces, `pnpm-workspace.yaml`, `turbo.json`
- [x] **Estrutura de diretórios** — `apps/`, `packages/`, `docs/` conforme especificação
- [x] **TypeScript configurado** — `tsconfig.base.json` compartilhado, configs específicos por pacote
- [x] **Scripts padronizados** — `build`, `test`, `dev`, `clean` em todos os pacotes
- [x] **`.env.example`** — disponível na raiz e em cada app

### Banco de Dados

- [x] **Modelagem completa** — 13 tabelas (users, tenants, stores, roles, memberships, plans, subscriptions, modules, entitlements, invites, audit_logs, feature_flags, store_settings)
- [x] **Migration 00001** — Schema inicial com todos os tipos, tabelas, índices e foreign keys
- [x] **Migration 00002** — RLS policies com funções `SECURITY DEFINER` para evitar recursão
- [x] **Migration 00003** — Seed inicial: roles, módulos, planos e entitlements de plano
- [x] **Funções auxiliares RLS** — `is_tenant_member`, `is_tenant_owner_or_admin`, `is_store_member`
- [ ] **Migrations executadas no Supabase** — ⚠️ **BLOQUEADO** (aguarda credenciais reais)

### Autenticação e Segurança

- [x] **Supabase Auth integrado** — cliente browser e admin client no pacote `@saas/auth`
- [x] **`AuthGuard`** — valida token JWT Bearer via Supabase, popula `request.user`
- [x] **`TenantGuard`** — valida `x-tenant-id`, verifica membership via admin client
- [x] **`StoreGuard`** — valida `x-store-id`, verifica vínculo usuário ↔ loja
- [x] **`PermissionsGuard`** + `@RequirePermissions()` — RBAC granular via decorator
- [x] **`EntitlementsGuard`** + `@RequireModule()` — controle de módulos por tenant
- [x] **RLS implementada** — policies definidas, nunca confia em `tenant_id` do frontend
- [x] **Service role isolado** — apenas no backend, nunca exposto ao frontend
- [ ] **Autenticação real validada** — ⚠️ **BLOQUEADO** (aguarda credenciais Supabase)

### Multi-Tenant

- [x] **Isolamento por tenant** — `tenant_id` em todas as tabelas comerciais
- [x] **Isolamento por loja** — `store_id` onde aplicável
- [x] **Contexto de tenant** — `@saas/tenant` com tipos `ActiveTenantContext`, `UserTenantsSummary`
- [x] **Headers padronizados** — `X-Tenant-ID`, `X-Store-ID` como constantes compartilhadas
- [x] **Verificação server-side** — nunca confia em dados do cliente para definir tenant

### Permissões e RBAC

- [x] **Papéis definidos** — `super_admin`, `owner`, `admin`, `manager`, `cashier`, `attendant`, `kitchen`, `driver`
- [x] **Matriz de permissões** — 20+ permissões granulares mapeadas por papel
- [x] **`hasPermission()`** — função utilitária testada e validada
- [x] **Decorators NestJS** — `@RequirePermissions()` e `@RequireModule()` funcionais

### Sistema de Módulos

- [x] **Módulos catalogados** no banco — `digital_menu`, `orders`, `pdv`, `kds`, `cash_management`, `inventory`, `finance`, `drivers`, `loyalty`, `crm`, `reports`
- [x] **EntitlementsService** — verifica módulos habilitados por tenant/plano
- [x] **EntitlementsGuard** — bloqueia endpoints no backend se módulo desabilitado
- [x] **Planos seed** — `starter`, `professional`, `enterprise` com entitlements

### Design System e Frontend

- [x] **`@saas/ui`** — pacote de componentes compilado
- [x] **Componentes base** — `Button`, `Input`, `Label`, `Badge`, `Card`
- [x] **Componentes compostos** — `ModalForm`, `EmptyState`, `LoadingState`, `ErrorState`
- [x] **`ThemeProvider`** — suporte a Light/Dark mode via `next-themes`
- [x] **Tokens CSS** — HSL custom properties para Light e Dark mode
- [x] **Tailwind CSS** — configurado com tema customizado
- [x] **Ícones Lucide** — disponíveis via dependência

### Aplicação merchant-web

- [x] **Next.js 15 App Router** — configurado com `transpilePackages`
- [x] **Rotas implementadas** — `/`, `/login`, `/signup`, `/onboarding`, `/dashboard`
- [x] **8 páginas estáticas** geradas no build (incluindo `/_not-found`)
- [x] **`ThemeProvider` local** — wrapper que evita SSR issues com CJS bundling
- [x] **`api-client.ts`** — cliente HTTP configurado para consumir a API
- [x] **`supabase.ts`** — cliente Supabase browser configurado
- [ ] **`middleware.ts`** — redirecionamento auth (não implementado na Fase 00)
- [ ] **Fluxo real de onboarding testado** — ⚠️ **BLOQUEADO** (aguarda Supabase)

### API (NestJS)

- [x] **Bootstrap completo** — `AppModule`, `main.ts` com CORS e validation pipe
- [x] **`SupabaseModule`** — serviço com `validateUserToken()` e `getAdminClient()`
- [x] **`OnboardingModule`** — endpoint `POST /onboarding` com guards encadeados
- [x] **`TenantsModule`** — CRUD básico de tenants com guards
- [x] **`StoresModule`** — CRUD básico de lojas com guards
- [x] **`EntitlementsModule`** — verificação de módulos por tenant
- [x] **`esModuleInterop: true`** — configurado para compatibilidade com imports de módulos Node

### Documentação

- [x] **`README.md`** — visão geral, quick start, estrutura
- [x] **`STATUS_DO_PROJETO.md`** — este arquivo, refletindo estado real
- [x] **`docs/ARQUITETURA.md`** — decisões arquiteturais, monorepo, monólito modular
- [x] **`docs/VISAO_PRODUTO.md`** — visão de produto, personas, proposta de valor
- [x] **`docs/REQUISITOS.md`** — requisitos funcionais e não-funcionais
- [x] **`docs/MODULOS.md`** — catálogo de módulos com identificadores e dependências
- [x] **`docs/REGRAS_DE_NEGOCIO.md`** — regras de negócio por domínio
- [x] **`docs/DESIGN_SYSTEM.md`** — tokens, componentes, padrões visuais
- [x] **`docs/MODELO_DE_DADOS.md`** — ERD, tabelas, relacionamentos, RLS
- [x] **`docs/SEGURANCA.md`** — threat model, políticas RLS, autenticação
- [x] **`docs/ROADMAP.md`** — fases e entregas planejadas
- [x] **`docs/DECISOES_ARQUITETURAIS.md`** — ADRs documentados

---

## Itens Bloqueados (aguardam credenciais Supabase)

| Item | Motivo | Desbloqueio |
|------|--------|-------------|
| Migrations no banco | Sem URL e service key do Supabase | Configurar `.env` com credenciais reais |
| Autenticação end-to-end | Sem Supabase Auth configurado | Idem |
| Fluxo de onboarding real | Depende de auth + banco | Idem |
| Envio de e-mail de convite | Depende do Supabase Auth SMTP | Idem |

**Instrução para desbloqueio:**
1. Criar projeto no [supabase.com](https://supabase.com)
2. Copiar `Project URL` e `service_role key`
3. Preencher `apps/api/.env` e `apps/merchant-web/.env.local`
4. Executar as migrations via Supabase SQL editor ou `supabase db push`

---

## Decisões Técnicas Registradas

| Decisão | Justificativa |
|---------|---------------|
| `pnpm -r run build` ao invés de `turbo run build` | Binário Turbo Win32 crasha com exit code `-1073741515` nesta máquina |
| `ThemeProvider` local no merchant-web | CJS bundling de `next-themes` via `@saas/ui` resulta em `undefined` default export no SSR do Next.js |
| `"lib": ["ES2022"]` na API | Excluir `dom` lib evita colisão com `Permissions` interface global do browser |
| `"esModuleInterop": true` na API | Necessário para `import assert from 'node:assert/strict'` funcionar com `module: commonjs` |
| Funções `SECURITY DEFINER` no RLS | Evita recursão nas policies ao verificar membership de usuários |
| Backend usa admin client para verificar tenant | Service role bypassa RLS; verificação explícita de membership é feita pelo `TenantGuard` |

---

## Próxima Fase

**Fase 01 — Autenticação e Onboarding Real**

Pré-requisito: credenciais Supabase configuradas.

Entregas planejadas:
- Executar migrations no banco Supabase
- Testar fluxo completo: signup → verificação de e-mail → login → onboarding → dashboard
- Implementar `middleware.ts` no merchant-web para redirecionamentos auth
- Adicionar páginas `not-found.tsx` e `error.tsx`
- Implementar convite de membros
- Testes E2E do fluxo de autenticação

---

*Este arquivo é atualizado ao final de cada fase ou etapa significativa. Nunca declara funcionalidades como concluídas sem validação real.*

---

## Fase 01 — implementação parcial (2026-11-04)

### Implementado e validado localmente

- `merchant-web` usa `@supabase/ssr`, com cliente de navegador, atualização de sessão em `middleware.ts` e callback seguro de confirmação de e-mail.
- Cadastro, login, logout e recuperação de senha foram conectados aos fluxos do Supabase Auth. Tokens de acesso não são mais gravados no `localStorage`.
- Onboarding passou a usar a migration `00004_secure_onboarding.sql`: uma única RPC transacional cria perfil, tenant, papel `owner`, loja, vínculo de loja, assinatura e auditoria.
- A RPC é idempotente para reenvio do mesmo onboarding e é executada no contexto do JWT do usuário. As policies novas bloqueiam criação direta de tenant, loja, memberships e auditoria por clientes comuns.
- As variáveis novas `*_PUBLISHABLE_KEY` e `SUPABASE_SECRET_KEY` são preferidas; os nomes legados seguem como fallback documentado.
- O dashboard não mostra mais métricas comerciais fictícias.
- Build local: API e pacotes compilaram; `merchant-web` compilou e gerou 10 rotas. Testes locais: 20/20 passaram (incluindo dois testes novos da RPC de onboarding). Integração conectada e RLS continuam bloqueados pela ausência de ambiente Supabase.

### Bloqueios de validação externa

- A URL e a publishable key em `apps/api/.env` alcançam o Supabase Auth (HTTP 200), mas `public.roles` ainda não existe no Data API (HTTP 404): migrations 00001–00004 ainda não foram aplicadas.
- `SUPABASE_SECRET_KEY` atualmente é rejeitada pelo Data API (HTTP 401). Ela deve ser substituída pela secret key correta do projeto antes de iniciar a API ou executar validações administrativas.
- Falta `apps/merchant-web/.env.local` com `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` e `NEXT_PUBLIC_API_URL`; a aplicação web não pode autenticar sem esse arquivo.
- Não há credencial de banco ou token de acesso Supabase CLI configurado. Por isso, não foi possível executar `supabase db push --dry-run`, listar o histórico remoto ou aplicar as migrations.
- Git não está disponível no `PATH`; o estado do repositório não pôde ser inspecionado por `git status`.

### Para concluir a Fase 01

1. Configure `apps/api/.env` com `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` e `SUPABASE_SECRET_KEY`, e `apps/merchant-web/.env.local` com a URL, a publishable key e `NEXT_PUBLIC_API_URL`.
2. No Supabase, cadastre `http://localhost:3000/auth/callback` e `http://localhost:3000/reset-password` nas Redirect URLs e configure o provedor de e-mail.
3. Revise `supabase db push --dry-run` e aplique as migrations em ambiente de desenvolvimento autorizado.
4. Execute os testes de isolamento descritos em `docs/SEGURANCA.md` com duas contas normais e dois tenants, sem usar a secret key.

## Fase 02B — cardápio público e carrinho (06/11/2026)

**Estado: concluída e validada no ambiente de desenvolvimento.** A aplicação `apps/storefront` apresenta catálogo por `/menu/[tenantSlug]/[storeSlug]`. A API resolve empresa e loja ativas, verifica o módulo `catalog`, seleciona campos públicos e calcula preços novamente no servidor. O carrinho é local e separado por endereço de loja; não há checkout ou criação de pedido. Imagens de produtos ativos e disponíveis usam URLs temporárias do bucket privado. Não houve migrations nesta etapa.

Validações reais: build completo aprovado; 29 testes automatizados aprovados; regressão conectada aprovada em 19 grupos, incluindo projeção anônima, loja inexistente, isolamento entre tenants e lojas, disponibilidade, preços por loja e rejeição de seleções inválidas. O Edge validou a vitrine em celular, tablet e desktop, imagem privada assinada, complemento obrigatório, mudança de preço com revalidação ao abrir o carrinho, remoção, limpeza e separação do carrinho por loja. As cinco verificações E2E existentes do painel também passaram após a entrada de acesso ao cardápio.

Pendências não bloqueantes: o rate limit atual é local ao processo; uma proteção distribuída na borda e configuração de proxy confiável são necessárias antes de múltiplas instâncias. A identidade usa nome comercial e unidade existentes; logotipo, capa e cores configuráveis ainda não foram implementados. Checkout, pedidos e pagamentos continuam fora do escopo. O callback PKCE específico segue pendente não bloqueante conforme decisão anterior.

## Fase 03A — checkout e pedidos (06/11/2026)

**Estado: API e banco validados; interface administrativa e fluxo visual de checkout ainda em conclusão.** As migrations `20261106034405_checkout_orders_foundation` e `20261106043000_provision_store_order_settings` passaram por `db push --dry-run` e foram aplicadas no projeto autorizado, sem reset. Elas criam pedido, cliente, itens, complementos, histórico, pagamento pendente, zonas e configuração por loja. Todas as nove tabelas têm RLS habilitada e permissões diretas de `anon`/`authenticated` revogadas.

A criação pública usa somente a API NestJS: preços, disponibilidade e complementos são recalculados no servidor; a RPC transacional `create_public_order` só pode ser executada pelo `service_role`, usa `SECURITY DEFINER` com `search_path` vazio e tem chave idempotente por loja. O token de acompanhamento não expõe dados pessoais. Foi identificada e corrigida uma lacuna de provisionamento para lojas criadas depois da primeira migration: o trigger novo cria automaticamente `store_order_settings`.

Validação conectada real aprovada: 20 grupos, incluindo dois usuários e tenants temporários com sessões normais, isolamento via API e Data API, recálculo de preço, criação de pedido, repetição idempotente, acompanhamento público e acesso cruzado negado. Build de `@saas/contracts`, API e storefront aprovado. Avisos aceitos do advisor: RLS sem policies nas tabelas acessíveis exclusivamente pelo backend e `complete_onboarding` pública para usuários autenticados; proteção contra senhas vazadas segue desabilitada no painel Supabase.
# Atualização final — Fase 03A (06/11/2026)

**Estado: concluída e validada no ambiente de desenvolvimento.** O E2E no Edge aprovou cardápio, complemento obrigatório, revalidação de preço, isolamento por loja, carrinho, checkout (HTTP 201), confirmação, rastreio público com recarga e consulta do mesmo pedido no painel `/orders` em sessão administrativa separada. O modal confirmou produto, variação, complemento, total de R$ 23,00, retirada e pagamento pendente. Configurações comerciais e criação/edição de zona por modal também foram aprovadas.

Os cenários de preço e isolamento ocorreram antes da compra; o carrinho foi limpo apenas após a confirmação bem-sucedida. A instabilidade anterior decorreu de artefatos `.next` de desenvolvimento e de processo API desatualizado. A execução final usou builds e processos de produção separados. Pendências não bloqueantes: proteção contra senhas vazadas permanece desabilitada no painel Supabase; limitação de e-mail Free já documentada na Fase 01.
# Fase 03B — transições operacionais (06/11/2026)

Em andamento. A migration `20261106133738_order_status_transitions` foi revisada, passou em dry-run como única pendência e foi aplicada exclusivamente ao projeto autorizado `zuysaglsyixtxszmrlex`. Ela é aditiva e cria somente a RPC transacional `transition_order_status`; não houve reset, exclusão ou alteração de migrations anteriores. Consulta remota confirmou `SECURITY DEFINER`, `search_path` vazio, execução negada a `anon` e `authenticated` e concedida somente a `service_role`.

Os endpoints administrativos separados para transição e cancelamento foram implementados localmente com RBAC distinto, validação de estado persistido e conflito para concorrência. Build de contratos/API e 16 testes unitários passaram. A regressão conectada foi ampliada para transição, corrida, histórico, cancelamento e bloqueio direto; sua execução integral deve ser registrada com saída completa antes de marcar esta etapa como validada. A Central Kanban agora possui modos Operação e Histórico, polling autenticado limitado à loja ativa, alerta visual e som habilitado por interação; E2E e validação conectada final continuam pendentes. Nenhum commit, push ou merge da Fase 03B foi criado nesta etapa.

Atualização desta revisão: a paginação do Histórico, a navegação por etapa em tela pequena e o detalhe de pagamento/complementos foram corrigidos. O acompanhamento público recebeu rótulos comerciais, incluindo “Pronto para retirada”, preservando token, `no-referrer` e `noindex`. O build de merchant-web terminou sem erro de tipo após a correção. O E2E anterior identificou apenas uma divergência de roteiro (deve selecionar Histórico e usar Detalhes); o roteiro foi ajustado. A repetição está pendente: nesta sessão os processos locais necessários não permaneceram em escuta nas portas 3000/3001 após o build. Não há aprovação de E2E ou regressão conectada final a declarar.

Atualização do ambiente de testes: foi criado `GET /api/health` na API e `GET /api/health` no storefront, e o `playwright.config.cjs` passou a supervisionar API, merchant-web e storefront com readiness HTTP, em vez de depender de processos destacados. Builds foram executados em ordem após encerrar apenas os PIDs identificados dessas três aplicações. API respondeu `200` em `/api/health` e merchant-web respondeu `200` em `/orders`; os 16 testes unitários da API passaram (exit code 0, 3,03 s). A raiz do storefront responde 404 por não ser uma rota pública, portanto seu readiness agora usa a rota de health. O cenário E2E alcançou a criação real de dados no Supabase e a vitrine, mas não concluiu: este executor encerra a árvore do Playwright por volta de 30 s, derrubando o servidor supervisionado e produzindo `ERR_CONNECTION_REFUSED` em `localhost:3002`. Não é evidência de falha funcional do storefront; a execução integral deve ser feita em terminal local/CI sem esse limite. A regressão conectada integral permanece pendente e não foi declarada aprovada.

Execução persistente no Windows: `scripts/test-e2e-03b.ps1` valida Node/pnpm, as variáveis locais sem imprimi-las, o hostname autorizado do Supabase e as portas 3000–3002. Se uma dessas portas estiver ocupada, ele mostra somente os PIDs e interrompe sem encerrar processos de terceiros. Em um PowerShell integrado do VS Code, na raiz do repositório, executar `powershell -ExecutionPolicy Bypass -File .\scripts\test-e2e-03b.ps1`. O script constrói API, merchant-web e storefront sequencialmente, deixa o Playwright supervisionar os serviços e devolve o código de saída real. Console, JSON e relatório HTML ficam em `test-results/phase-03b/`, diretório ignorado pelo Git; traces e screenshots de falha continuam nos artefatos do Playwright. A sintaxe do script foi validada; a execução longa não foi feita pelo agente para não sofrer novamente o timeout externo.

Resultado da primeira execução persistente: builds aprovados, um teste executado por 101,78 s e `PLAYWRIGHT_EXIT_CODE=1`. O pedido de teste foi criado e chegou ao detalhe administrativo; a falha foi ao exigir Banana no modal. A causa foi identificada no contrato de detalhe: `order_item_modifiers` persiste `option_name`, enquanto o modal aceitava apenas `modifier_name`/`name`. O endpoint administrativo agora inclui o alias compatível `modifier_name:option_name`, sem remover `option_name`; o E2E também valida diretamente que o detalhe administrativo contém `{ option_name: "Banana", quantity: 1, total_cents: 200 }` antes de verificar o texto semântico do modal. O JSON/HTML reporter foi movido para `test-results/phase-03b/reports/`, fora de `apps/storefront/test-results`, eliminando o conflito com o diretório de artefatos limpo pelo Playwright. O script passou a usar `Tee-Object` para registrar a saída nativa do Playwright. A reexecução persistente ainda é necessária para confirmar exit code 0.

Segunda execução persistente: os builds voltaram a passar e a asserção de Banana deixou de falhar, comprovando que o detalhe administrativo retornou e apresentou o complemento. A nova falha era um locator obsoleto, não um defeito de pedido: esperava `Retirada` e `pending` em uma só linha, mas a interface os mostra em linhas separadas (modalidade/cliente e método/status financeiro). O E2E agora verifica ambas as informações no diálogo. O wrapper de logs também passou a executar `pnpm.cmd` por `cmd.exe`, evitando que mensagens normais de script do pnpm apareçam como `NativeCommandError` no PowerShell. A execução integral ainda precisa ser repetida para registrar exit code final.

Execução persistente aprovada em 06/11/2026: `PLAYWRIGHT_EXIT_CODE=0`; relatório JSON registrou 1 teste esperado, 1 aprovado, 0 falhas, 0 retries e 113,145 s para a jornada (123,895 s totais). A jornada comprovou build dos três serviços, criação de tenant/lojas/catálogo/complemento, cálculo e persistência do checkout, complemento Banana com quantidade 1 e valor histórico de R$ 2,00 no detalhe administrativo, modal, pagamento/status financeiro, rastreio público, isolamento do carrinho por loja, tema e larguras 390/768/1280, além de zona de entrega criada/editada no painel. Relatórios ficam em `test-results/phase-03b/reports/`. Isto valida a jornada comercial integrada; não substitui os cenários operacionais específicos da 03B (polling, transições completas, cancelamento, concorrência, reconexão e multi-loja) nem a regressão conectada integral, que continuam pendentes.

Correção autorizada de concorrência: a corrida conectada demonstrou uma operação vencedora persistida (`pending` para `accepted`) e uma única entrada de histórico, mas o perdedor retornava HTTP 400 por causa do SQLSTATE manual `40001`. Após dry-run contendo exclusivamente `20261106184213_order_status_stale_conflict_pt409.sql`, essa migration foi aplicada ao ref autorizado `zuysaglsyixtxszmrlex`. Ela preserva assinatura, trava `FOR UPDATE`, estados, atomicidade e permissões; apenas usa `RAISE SQLSTATE 'PT409' USING MESSAGE = 'stale_order_status'`. A inspeção remota confirmou `SECURITY DEFINER`, `search_path` vazio, EXECUTE negado a `anon`/`authenticated` e concedido somente a `service_role`. O NestJS agora converte `PT409` em HTTP 409. A regressão completa ainda deve ser reexecutada para registrar o resultado efetivo.

Regressão conectada aprovada em 06/11/2026: `CONNECTED_EXIT_CODE=0`, 21 grupos aprovados e nenhuma falha. A corrida concorrente retornou HTTP 200 e HTTP 409, deixou o pedido em `accepted` e registrou exatamente uma transição para esse status. A suíte também aprovou checkout/idempotência, preço/complementos, isolamento entre tenants e lojas, RBAC, entitlement `catalog`, Data API direta bloqueada, transições válidas e inválidas, cancelamento com justificativa, histórico, refresh de sessão e logout. O log sanitizado está em `test-results/phase-03b/connected-console.log`. Os E2E operacionais independentes da Central (polling, etapas visuais completas, cancelamento visual, reconexão e multiloja) continuam pendentes; a Fase 03B permanece em andamento.

Atualização dos E2E operacionais: foi criada a suíte independente `apps/storefront/e2e/order-operations.spec.cjs`, descoberta pelo Playwright junto ao E2E comercial, totalizando nove testes em dois arquivos. Ela cria tenant, operador, lojas, catálogo, complemento, zona e pedidos próprios por cenário no projeto de desenvolvimento autorizado; não reutiliza dados comerciais existentes nem modifica migrations. Os oito cenários cobrem chegada via polling e acionamento verificável de `AudioContext`; retirada; entrega; cancelamento com justificativa; concorrência visual com 200/409; reconexão do contexto do operador; troca multiloja; e histórico/detalhe, complemento, tema e larguras 390/768/1280. O script `scripts/test-e2e-03b.ps1` preserva a execução completa e agora aceita `-OperationalOnly` para rodar apenas esta suíte. A descoberta foi validada e o build do storefront terminou com sucesso. A execução operacional longa ainda precisa ocorrer no PowerShell persistente; portanto nenhum cenário A–H é declarado aprovado nesta atualização. Relatórios e logs permanecem ignorados pelo Git.

Primeira execução operacional real (06/11/2026): `PLAYWRIGHT_EXIT_CODE=1`, com 8 cenários operacionais interrompidos durante o preparo e a jornada comercial independente aprovada. A causa foi um payload incorreto somente na suíte nova: `POST /orders/delivery-zones` recebeu `fee_cents`, enquanto o contrato HTTP exige `feeCents`, retornando HTTP 400 antes de qualquer fluxo visual. O payload foi corrigido pontualmente; não houve alteração de aplicação, migration, RPC ou configuração remota. A–H continuam pendentes de reexecução integral.

Segunda execução operacional real (06/11/2026): `PLAYWRIGHT_EXIT_CODE=1`, novamente sem resultado funcional para A–H. O preparo foi concluído e o pedido público foi aceito, mas a asserção da suíte chamou `Response.status()` após `fetch` no Node; nessa API o status é a propriedade numérica `Response.status`. A asserção foi corrigida para `response.status === 201`. Os dados criados usam tenants, lojas, usuários e chaves de idempotência exclusivos do ambiente de desenvolvimento; não foram alterados dados existentes. Não houve mudança de produto, migration, RPC ou configuração remota.

Terceira execução operacional real (06/11/2026): `PLAYWRIGHT_EXIT_CODE=1`, com os oito pedidos públicos criados com sucesso, mas sem validar etapas visuais. A RPC de checkout retorna o contrato público em camelCase (`orderNumber`), enquanto a suíte ainda consultava `order_number`, formando locators `#undefined`. Todas as referências foram corrigidas para `orderNumber`; não houve indício de defeito na criação de pedido, Central, banco ou isolamento.

Quarta execução operacional real (07/11/2026): `PLAYWRIGHT_EXIT_CODE=1`; o cenário H (histórico, detalhe, complemento, tema e larguras) foi aprovado. Os demais sete chegaram à Central, mas falharam por um locator ambíguo: as estruturas responsivas mobile e desktop mantêm o mesmo número de pedido no DOM, embora uma esteja oculta por CSS. Os locators foram restringidos a cartões e números visíveis. O cenário de reconexão também passou a aguardar uma resposta após o botão explícito `Atualizar`, sem reiniciar servidores. Não há evidência de cartão ou pedido duplicado no produto.

Quinta execução operacional real (07/11/2026): 6 de 8 cenários foram aprovados (A: polling/aviso/áudio; B: retirada; C: entrega; D: cancelamento; E: concorrência visual; H: histórico, tema e responsividade). F falhou apenas porque o observador de resposta usava uma URL mais específica do que a requisição efetiva, embora o contexto tenha sido desconectado e reconectado; a verificação passou a se basear no cartão recuperado após `Atualizar`. G falhou porque a sequência de pedido é por loja, portanto ambas as lojas exibem legitimamente `#1`; a asserção agora usa os nomes exclusivos dos clientes `Cliente A` e `Cliente B` ao trocar o seletor. Nenhuma falha funcional, duplicação ou vazamento entre lojas foi demonstrado; F e G aguardam reexecução.

Sexta execução operacional real (07/11/2026): 6 de 8 cenários continuam aprovados. A evidência de F mostrou uma lacuna de recuperação real: uma falha de rede durante o carregamento inicial do contexto deixava a loja ativa desabilitada, sem nova tentativa automática. O shell administrativo agora reexecuta `reload()` no evento de navegador `online`; o cenário simula o evento após restaurar a conexão e exige o cartão recuperado. G chegou à Central com o pedido correto, mas o card mostra apenas o primeiro termo do nome do cliente; os dados exclusivos do roteiro passaram a usar primeiros termos distintos (`LojaACliente`/`LojaBCliente`) para comprovar a troca visual sem depender do contador por loja. F e G aguardam reexecução após a correção.

Execução operacional final (07/11/2026): `PLAYWRIGHT_EXIT_CODE=0`; 8 de 8 cenários aprovados em 4,3 minutos, sem retries. A execução persistente recompilou API, merchant-web e storefront com sucesso antes dos testes. Foram validados visualmente no Edge: chegada por polling com aviso e acionamento verificável de áudio sem repetição; retirada e entrega pelas transições completas; cancelamento com justificativa e rastreio público; concorrência de dois operadores com uma resposta 200 e outra 409; recuperação de contexto após reconexão; isolamento visual entre duas lojas; histórico, filtros, modal, complemento, tema Light/Dark e larguras 390/768/1280. A correção de reconexão adiciona nova tentativa do contexto administrativo no evento `online`. Esta suíte complementa a regressão conectada anteriormente aprovada (`CONNECTED_EXIT_CODE=0`, 21 grupos). Relatórios JSON/HTML e logs sanitizados permanecem em `test-results/phase-03b/` e ignorados pelo Git.

**Fase 03B — concluída e validada no ambiente de desenvolvimento.** A Central Operacional foi validada com RLS, RBAC, entitlement `catalog`, isolamento por tenant/loja, checkout idempotente, transições atômicas, histórico sem duplicidade e testes visuais completos. Não foram adicionadas migrations além das duas já aplicadas e documentadas nesta fase; nenhum módulo da Fase 03C foi iniciado.

## Revisão da PR #1 — paginação operacional (07/11/2026)

Em validação. Foi identificado que o modo Operação carregava os 100 pedidos mais recentes sem excluir os terminais, permitindo que ativos mais antigos ficassem fora da janela. A API passou a aceitar o filtro compatível `active=true`, aplicando no servidor apenas os estados operacionais (`pending`, `accepted`, `preparing`, `ready`, `dispatched`); Histórico conserva seu contrato e paginação. A referência de pedidos conhecidos não é mais reinicializada pela alternância de som. A concorrência E2E passou a criar dois usuários distintos autorizados na mesma loja.

A regressão conectada inicial desta revisão chegou aos testes de pedido e manteve 19 grupos anteriores aprovados, mas o novo cenário tinha uma asserção excessivamente estrita (`total === 1`) apesar de existir outro pedido pendente legítimo no mesmo roteiro. Ela foi corrigida para exigir a presença do pedido ativo antigo, a exclusão de terminais e o isolamento da loja. O runner conectado agora também falha explicitamente se a porta 3001 estiver ocupada, impedindo validação contra processo antigo.

Validação final da revisão (07/11/2026): build da API e 16 testes unitários aprovados. A regressão conectada limpa aprovou 22 grupos com `CONNECTED_EXIT_CODE=0`, incluindo o cenário controlado com mais de 100 pedidos terminalizados, no qual o pedido operacional antigo permaneceu visível, sem terminais, e isolado da outra loja. O E2E comercial independente já estava aprovado; a reexecução operacional final aprovou 8/8 cenários com `PLAYWRIGHT_EXIT_CODE=0` (4,5 min). A concorrência visual usa agora dois usuários distintos, ambos vinculados ao mesmo tenant e à Loja A, e confirmou HTTP 200/409 e histórico único. O fixture fixa explicitamente a Loja A na entrada; a troca para Loja B continua coberta pelo cenário multiloja. Nenhuma migration foi criada ou aplicada nesta revisão. A Fase 03B permanece concluída e validada; esta correção está pronta para o commit corretivo na PR #1, sem merge.

## Fase 03C.0 — planejamento UX/UI (07/11/2026)

Planejamento documental preparado em `docs/03c/` e roadmap consolidado em `docs/ROADMAP.md`. Nenhuma implementação da 03C foi iniciada; não houve mudança de código comercial, migration, dados, configuração remota ou merge. As subfases 03C.1–03C.6 aguardam revisão e aprovação explícita do plano.

## Fase 03C.1 — design system, navegação e experiência administrativa (07/11/2026)

**Estado: concluída e validada no ambiente de desenvolvimento.** A navegação administrativa foi organizada por intenção de uso: Visão geral, Operação, Cardápio, Configurações e Ferramentas avançadas. Os links continuam condicionados aos entitlements e às permissões já existentes; nenhuma regra de RBAC, contrato de API, migration, RLS ou fluxo comercial foi alterado. A nova entrada `/settings` expõe somente Atendimento e entrega, uma capacidade já implementada, e não cria formulários ou configurações fictícias.

Foi criada a composição reutilizável `PageHeader` e aplicada ao dashboard e às configurações de pedidos, preservando os componentes de `@saas/ui`, modais existentes e os temas Light/Dark. O shell conserva sidebar expansível no desktop, rail no tablet e drawer acessível no mobile; os testes exercitam abertura, Escape, colapso/expansão, navegação para Configurações e retorno à rota de atendimento. Foco visível e seleção de texto passaram a usar os tokens do design system.

Validação efetiva: build completo aprovado; regressão conectada aprovada em 22 grupos com `CONNECTED_EXIT_CODE=0`; suíte E2E comercial/operacional aprovada após a espera explícita do modal assíncrono; e E2E autenticado do merchant-web aprovado usando servidores supervisionados pelo Playwright. As jornadas cobriram login, onboarding, navegação, troca de loja, catálogo, modais, tema, larguras 390/768/1280, logout e ausência de erros de navegador/servidor. A falha anterior no detalhe do histórico era uma corrida do teste: o clique iniciava a busca assíncrona e a asserção ocorria antes da montagem do diálogo. O teste agora espera o modal visível por até 30 segundos, sem reduzir as asserções de conteúdo.

Não houve migration, alteração remota, mudança de dados comerciais ou início da Fase 03C.2. O runner raiz do Playwright agora sobe API e merchant-web a partir dos artefatos de build, permitindo repetir a jornada administrativa de forma isolada. A revisão de `git diff --check` e a varredura de segredos não encontraram conteúdo sensível versionável; arquivos de ambiente continuam ignorados.

## Revisão técnica e visual final da PR #3 — Fase 03C.1 (07/11/2026)

**Estado: concluída e validada no ambiente de desenvolvimento.** Atendendo à revisão técnica da PR #3 (`0c0d7ca`), foram realizadas correções pontuais de navegação, cabeçalhos e consistência visual, sem modificação de contratos, migrations ou regras de negócio:

1. **Navegação determinística e resolução canônica de rotas:**
   - Remoção do link redundante `/settings/orders` da barra lateral do `MerchantAdminShell`, preservando `/settings` ("Configurações") como único ponto de entrada para configurações.
   - Algoritmo de resolução ativa (`activeNav`) determinístico: correspondência exata prioritária e prefixo mais específico (`b.href.length - a.href.length`) em subrotas.
   - Rigorosamente **uma única opção** recebe `aria-current="page"` em qualquer rota (validado em testes automatizados).
   - Breadcrumb no cabeçalho do shell sincronizado via mapa canônico (`PAGE_BREADCRUMBS` e `getBreadcrumbLabel`), identificando com precisão a página atual (ex.: `/settings/orders` reflete "Atendimento e entrega", `/orders` reflete "Central de pedidos").
   - Comportamento de grupo colapsável: a seção "Cardápio" agora destaca a si mesma como seção ativa quando recolhida e a rota atual é interna ao grupo (com `text-primary font-bold`, marcador ativo, `data-active-section="true"` e rótulo acessível `aria-label="Cardápio (seção ativa recolhida)"`).
   - Acessibilidade da navegação compacta aprimorada com `aria-label` e suporte a fechamento por tecla Escape no `<dialog>` mobile via evento `onCancel`.

2. **Padronização dos cabeçalhos administrativos (`PageHeader`):**
   - Aplicação consistente do componente de cabeçalho administrativo `PageHeader` (localizado em `apps/merchant-web/src/components/page-header.tsx`, estruturado com tokens de `@saas/ui`) em todas as telas administrativas (Dashboard, Produtos, Categorias, Complementos, Central de Pedidos, Configurações, Atendimento e entrega, Manutenção).
   - Unificação de títulos, subtítulos (eyebrows), descrições operacionais e botões de ação contextuais, eliminando marcações duplicadas e cabeçalhos customizados legados.

3. **Matriz de evidências visuais DEV e pranchas de comparação:**
   - 42 capturas de tela em alta definição geradas em `test-results/03c-1/evidence/` cobrindo 7 telas administrativas x 3 viewports (Mobile 390px, Tablet 768px, Desktop 1280px) x 2 temas (Light e Dark).
   - Pranchas de comparação visual consolidadas por tela geradas em `test-results/03c-1/evidence/boards/` (Desktop Light/Dark e Mobile Light/Dark lado a lado), preservando o conteúdo original sem expor credenciais ou dados sensíveis.
   - Validação automatizada confirmou `scrollWidth <= innerWidth` (zero overflow horizontal) e ausência de sobreposição visual entre `<aside>` e `<main>` em todas as resoluções.
   - Acessibilidade e foco visível validados nos fluxos de teclado e Escape, sem alegações generalizadas de certificação irrestrita WCAG AA.

4. **Validações e testes executados:**
   - `pnpm -r run build`: 11 projetos no workspace compilados com sucesso (Exit Code 0).
   - `pnpm -r run test`: 29 testes unitários aprovados (Exit Code 0).
   - E2E autenticado (`apps/merchant-web/e2e/authenticated-flow.spec.cjs`): 1/1 aprovado com asserções estritas de `aria-current="page"`, Cardápio colapsado/ativo, navegação canônica, breadcrumb e geração das evidências.
   - E2E público (`apps/merchant-web/e2e/public-auth.spec.cjs`): 4/4 aprovados.
   - E2E operacional (`apps/storefront/e2e/order-operations.spec.cjs`): 8/8 aprovados em ~4.5 min.
   - E2E comercial storefront (`apps/storefront/e2e/storefront.spec.cjs`): validado.
   - Ausência de novas migrations, dados mockados ou alterações no backend. Zero regressões.
# H6 — implementação e validação técnica (28/11/2026)

**Atualização operacional posterior:** migration #49 aplicada exclusivamente no Cloud DEV com autorização do proprietário, após backup lógico restaurado em PostgreSQL 17.11 isolado e testes na cópia. Gate final exit 0: **49/49**, zero pendentes/drift. As 183 tabelas de dados anteriores e os pedidos #94/#171 foram preservados; tabelas H6 vazias, RLS/grants e RPCs conferidos. Sem deploy, merge, ativação financeira, alteração de variáveis ou limpeza de fixtures. [Registro integral da operação](docs/H6_MIGRATION49_DEV_20261128.md). O parágrafo abaixo registra a entrega técnica anterior à aplicação.

Preservadas as nove alterações locais sobre `e5843c0c`. Implementados fila durável de Release Report, recuperação com lease/fencing e backoff, busca de resultados desconhecidos sem repetir POST, isolamento de lojas com conta compartilhada, CSV limitado/sanitizado, conciliação por tarifa suportada pelo vendedor, distinção de comissão destinada/liquidada e deltas econômicos serializados na outbox canônica. Consulta individual persiste evidências e reembolsos oficiais; RPC legada bloqueia estorno manual de cobranças online. Painel com solicitação, progresso e linhas do demonstrativo. Migration #49 preparada; PostgreSQL 17.11 com 49 migrations e seis claims concorrentes validado; 481 testes offline aprovados (359 API). Build completo aprovado. E2E integral aprovado com ledger desligado/ativado em fixture, replay e interface em três larguras. Publicação e CI conferidas na PR #53 e no relatório final. DEV permanece com 48 migrations, sem deploy, ativação ou alteração dos pedidos #94/#171. Homologação financeira real permanece aberta. Operação e rollback: [H6_CONCILIACAO_OPERACAO.md](docs/H6_CONCILIACAO_OPERACAO.md).

# H6 — estabilidade visual e atualização silenciosa (29/11/2026)

Overview e jobs preservam dados válidos durante revalidação, com deduplicação, rejeição de respostas antigas e aviso discreto em falhas. Demonstrativos/Histórico fazem polling somente com tarefas ativas e página visível; foco, reconexão e ações retomam as consultas. Tenant/loja têm escopo isolado que limpa dados e formulários imediatamente ao mudar. Rótulo corrigido para **Recebível antes das tarifas**, sem alterar valores ou backend. Oito testes de navegador aprovados, incluindo identidade dos indicadores no DOM durante resposta atrasada, e 481 testes offline aprovados. Build completo e E2E transacional H1–H6 aprovados; CI da revisão acompanhada na PR #53. Documentação local da aplicação da #49 preservada para publicação neste incremento. Detalhes e evidências finais: [H6_ATUALIZACAO_SILENCIOSA.md](docs/H6_ATUALIZACAO_SILENCIOSA.md). Nenhuma migration, alteração remota de banco ou deploy faz parte desta correção.

# MVP-17.1.2 — Performance, cache e navegação

> **06/12/2026 — MVP-17.1.2 publicado e homologado tecnicamente no DEV:** PR #64 squash integrada em `d2e0471245ce3da419c9faa142dd01c661252a64`, árvore equivalente ao HEAD aprovado `484051a` e [CI pós-merge 47674304444](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47674304444) aprovada. API e três frontends publicados no mesmo commit; todas as variáveis preservadas. Coleta real publicada, 36 revisitas por versão: p50 1.244→34 ms, p95 3.250→55 ms, 389→17 requisições. Login/logout/refresh, catálogo/combos, pedidos/PDV/KDS, MFA, trocas tenant/loja e atualização após edição aprovados. Dashboard inicial ainda em 1.825 ms (meta 1.500 ms não atingida); revalidação com TTL expirado apresentou conteúdo em 403 ms e concluiu refetch em 703 ms. Sem novas otimizações/migrations/flags financeiras. Self-Hosted oficial DEV; Cloud preservado para recuperação. **Aguardar homologação humana da navegação; MVP-17.2 não iniciado.** [Relatório consolidado e limites](MVP17D1_2_PUBLICACAO_HOMOLOGACAO.md). Este estado substitui as pendências históricas de merge/publicação da #64 abaixo.


> **06/12/2026 — INFRA-DEV-01 concluída e Self-Hosted oficial DEV:** PR #63 squash integrada em `56eb61d`, árvore equivalente ao HEAD aprovado e CI pós-merge [47669103241](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47669103241) aprovada. API e três frontends publicados nesse commit; nova sessão/refresh/logout, MFA, catálogo/imagens/cardápio, pedidos/PDV/KDS/admin aprovados. 984 pedidos preservados; backup R2 verificado e monitor saudável. Cloud preservado para recuperação, sem uso operacional pelos serviços oficiais. Runtime production/dev, pins/guard estritos, Pix sandbox e checkout/workers desligados. Sem ativar manutenção/inbox/fence. Main incorporada à mesma Draft PR #64; performance ainda não integrada nem publicada, CI do resultado vinculada à PR para revisão. [Relatório efetivo](INFRA_DEV_01_FECHAMENTO_DEV.md). Este estado substitui as pendências históricas de publicação/fence/integração da #63 abaixo.


## Correção da regressão de CI da PR #64

A execução corretiva [47586149378](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47586149378) aprovou conciliação **16/16** e 99Food **2/2**, mas expôs uma dependência de ordem: o `next dev` da nova suite 99Food substituiu `.next` antes do PWA, cujo `next start` informou ausência de build de produção. A suite 99Food foi movida para o fim, após todos os consumidores do build. Nenhuma verificação PWA, assertion ou timeout foi removido/relaxado.

Após ajustar a ordem: instalação frozen, build monorepo, testes gerais, env docs e diff check novamente aprovados. A sequência local **PWA → 99Food** passou integralmente (SW/cache/logout e **2/2** financeiro), confirmando o consumo do build antes de iniciar `next dev`.

A [CI 47580584994](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47580584994), HEAD `4924ef6207945e07506a4ca67be75399a9441339`, falhou no job `145863874717`, etapa `Verify reconciliation background refresh in browser`. Build, testes anteriores e benchmark sintético passaram; os dez E2E de conciliação falharam antes de montar os indicadores. A fixture interceptava `/api/assistance/context` e `/edit-context`, mas devolvia o fallback **200 `{}`** ao novo `/api/assistance/session`. O contrato normal do BFF é **204 sem corpo**; o cliente rejeitou corretamente `{}` como contexto assistido inválido e o shell não abriu. A hipótese foi confirmada pelo contrato, pelos logs dos dez timeouts de indicadores e pela recuperação dos dez testes originais após corrigir o mock, sem remover assertions ou aumentar seus timeouts.

Correção equivalente aplicada ao mock financeiro da 99Food. Esse E2E também passa a entrar no painel dedicado pelo link do hub atual; suas assertions financeiras foram preservadas. Os warmups dos E2E de API real passam a aquecer também `/session`, preservando os endpoints legados. O teste PWA verifica adicionalmente que o endpoint consolidado não entra no cache do service worker. A suite 99Food foi incluída na CI, usando Chromium instalado no runner e mantendo Edge local. Suites financeiras com respostas HTTP inteiramente mockadas bloqueiam service workers, para manter `page.route` como proprietário das respostas e evitar reload de controller enquanto o teste segura uma requisição. A validação PWA/SW real continua em sua suite própria; segue a [orientação do Playwright para network mocks e service workers](https://playwright.dev/docs/network#missing-network-events-and-service-workers).

O tratamento de negativa agora distingue:

- **401** e **403 em `/onboarding/user-tenants`, `/entitlements` ou `/assisted/store`**: invalidam o contexto e removem o conteúdo privado. Revalidações iniciadas antes da negativa não podem reabrir o shell.
- **403 de um recurso/operação**: preserva o painel válido, renova a dica de sessão e revalida memberships/entitlements/identidade em segundo plano. Se a autoridade confirmar revogação de acesso ou mudança de role/módulos/loja, o contexto correspondente é removido/trocado. Não há bypass de autorização no frontend.
- Consultas cacheadas negadas deixam de fornecer dados; o estado de erro é mantido para evitar ciclo de refetch. Outros recursos válidos não são removidos por uma negativa específica.
- O sinal entre abas contém somente motivo (`changed`/`denied`) e nonce. Uma aba que recebe `denied` limpa seu cache e bloqueia a apresentação sem reenviar a negativa nem iniciar ping-pong de revalidações. Login, logout e mudanças de contexto continuam renovando a sessão normalmente; cookies/marcadores antigos permanecem compatíveis.

Foram adicionados casos de navegador para o contrato 204, 403 específico sem desmontar o painel, perda de permissão financeira, revogação 401/403 entre abas e entrada/leitura/edição/revogação/saída de assistência entre abas, sem reutilizar o formulário financeiro anterior nem fazer fallback de assistência revogada para o usuário normal. Os testes originais continuam verificando polling single flight, recuperação, preservação de dados financeiros durante erro transitório, pausa em aba oculta e descarte de respostas tardias em filtros/tenant/loja. A suite unitária de sessão/cache passa de 12 para **15 testes**, cobrindo também 403 local, negativas autoritativas e descarte de cache negado sem loop.

**Integração futura:** a PR #63 continua aberta e `main` permanece na referência `198391f` nesta verificação. Nenhuma incorporação da infraestrutura foi realizada. Após a integração autorizada da PR #63 pelo proprietário, será necessário incorporar a `main` atualizada nesta mesma branch, preservar integralmente código/configuração/documentação da infraestrutura e executar a CI completa novamente. Esta correção não autoriza merge, migration, deploy, alteração remota de ambiente ou ativação financeira.

Os resultados finais dos roteiros e o HEAD/CI desta correção constam na entrega e na [Draft PR #64](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/64). Os números e limitações abaixo preservam o histórico do incremento de performance original.

Validação local desta correção: instalação frozen, build monorepo, `pnpm test` (463 API e 15 sessão/cache), env docs e diff check aprovados; conciliação **16/16**, 99Food **2/2**, PWA com SW ativo/cache privado excluído/logout wipe e viewports 390/768/1280 aprovados. Nenhuma assertion original foi retirada e nenhum timeout foi ampliado.

O [benchmark de revalidação](evidence/mvp17.1.2/ci-fix.json) mantém dez contextos por viewport e as mesmas latências sintéticas: produtos frio desktop p50/p95 **432/472 ms**, mobile **440/542 ms**, **42 chamadas**; revisitas desktop **68/85 ms**, mobile **66/303 ms**, mediana **zero chamadas** e nenhuma verificação redundante de assistência. As medianas e a redução de chamadas foram preservadas. A cauda móvel variou: na última amostra, categorias levou 303 ms com zero chamadas e produtos 1770 ms com uma consulta auxiliar; ambas foram preservadas no artefato, sem excluir outliers nem trocar os critérios do roteiro. O p95 móvel ficou 3 ms acima da meta proposta de 300 ms; não atribuir causalidade a banco/guards (ausentes nessa fixture), nem certificar a meta publicada com essa rodada. A distinção entre render/navegação/harness exige medição adicional no ambiente comparável e continua separada da homologação Self-Hosted. O benchmark original e suas evidências não foram sobrescritos.

Estado em 05/12/2026: implementação e validação local concluídas na branch `feat/mvp17.1.2-performance`, worktree `C:\Projetos\Sistema-SaaS-MVP17D1_2`, derivada de `198391fd2aece76414db76ae80904356bc263ae1` (PR #62). Draft PR/CI serão vinculadas na descrição da entrega. Não houve migration, mudança de ambiente remoto, merge, deploy, ativação financeira ou cutover. INFRA-DEV-01/PR #63 permanece independente. MVP-17.2 não iniciado.

## Diagnóstico e método

O shell administrativo já vive no layout raiz e permanece montado nas transições Next. A revisão encontrou duas chamadas sequenciais (`/api/assistance/context` e `/edit-context`) **antes de cada requisição**, inclusive de imagens e contadores por produto. Uma página de 20 produtos gera 40 consultas secundárias. Middleware também tentava verificar a identidade Supabase do lojista nas rotas BFF assistidas, cuja autorização é independente.

Referência arquitetural consultada, somente leitura: [main.tsx](https://github.com/emersoonlopes93/Gestor-Delivery-SaaS-PRO/blob/main-copy/apps/web-tenant/src/main.tsx), [query-client.ts](https://github.com/emersoonlopes93/Gestor-Delivery-SaaS-PRO/blob/main-copy/apps/web-tenant/src/lib/query-client.ts), [api-client.ts](https://github.com/emersoonlopes93/Gestor-Delivery-SaaS-PRO/blob/main-copy/apps/web-tenant/src/lib/api-client.ts) e [useDashboardOverview.ts](https://github.com/emersoonlopes93/Gestor-Delivery-SaaS-PRO/blob/main-copy/apps/web-tenant/src/features/dashboard/useDashboardOverview.ts). Aproveitados provider persistente, deduplicação e consultas independentes. Autenticação e armazenamento de tokens do legado não foram transplantados.

`node scripts/performance-navigation.cjs before|after` inicia `next start` em loopback sobre build de produção. Chromium com 1440×1000 e 390×844, dez contextos independentes por viewport; cada um visita categorias, produtos e revisita ambas. Fixture HTTP de 20 produtos, 150 ms por verificação de contexto e 250 ms por chamada de dados, iguais nos dois builds. Não há Supabase/PostgreSQL nesse ensaio. A fixture não representa RTT de Cloud nem Self-Hosted. Sessões, identidade e cabeçalhos de dados reais não são capturados.

O tempo registrado mede clique Next Link até a primeira linha utilizável, com nome/preço e controles da listagem. Contadores e imagens são secundários e podem terminar depois. **Não mede apenas skeleton; também não equivale à conclusão de todos os recursos.** A contagem inclui 650 ms adicionais para capturar as chamadas secundárias. `before.json` preserva a baseline e a sequência de endpoints, sem inventar TTFB ou tempo de guards anteriores. Recursos/TTFB/payloads do build novo são capturados separadamente. Amostras pequenas, sem throttling de CPU/rede móvel, não substituem homologação em aparelho físico ou carga real.

## Implementação e política

O BFF `/api/assistance/session` consolida a seleção de modo. Ausência de cookies retorna 204 sem chamada ao backend; presença continua usando o gateway autoritativo existente. Cookies conflitantes e marcador de assistência sem cookie válido falham fechados. O frontend compartilha uma inicialização em voo e mantém somente a dica de roteamento em memória. Tokens continuam nos mecanismos anteriores.

Handoff e saída atualizam um cookie público com modo e nonce, sem identidade ou credencial. Ele invalida caches entre abas, **não concede autorização**. Auth events, storage, retorno à aba, retomada de conectividade e respostas 401/403 renovam ou descartam contexto. O modo normal não repete verificações de assistência por consulta. Modos assistidos têm dica de roteamento por até 15 s, limitada pela expiração; cada operação continua validada no gateway. Não existe fallback para a sessão normal após rejeição assistida. A expiração também remove a apresentação no próprio deadline. Revogações/permissões remotas são detectadas nas chamadas autoritativas e revalidação periódica: até 15 s para assistência e 60 s para o shell normal visível, além de foco/retorno à aba. O cache não implementa uma notificação instantânea de revogação do servidor.

TanStack Query **5.108.5**, provider persistente em contexto administrativo, sem persistência em localStorage/IndexedDB/SW. Chaves contêm API/Supabase (ambiente), identidade, tenant, loja, modo, sessão assistida, permissões/módulos e URL com parâmetros ordenados. Mudança de contexto usa outro QueryClient; cliente anterior é cancelado e limpo. Troca de loja preserva o formulário com seu guard de mismatch A→B→A; troca de identidade/tenant/modo desmonta o contexto anterior. Respostas HTTP de geração antiga são rejeitadas antes de alcançar o consumidor. Mutations bem-sucedidas invalidam consultas; BroadcastChannel difunde somente um sinal de invalidação, sem dados. Não há mutation otimista financeira.

| Dados | staleTime normal | Atualização |
| --- | ---: | --- |
| Categorias, grupos de complementos, vitrines | 5 min | CRUD invalida; foco/reconexão quando stale |
| Produtos, combos, imagens/contadores do catálogo | 60 s | CRUD invalida; prefetch da listagem por intenção |
| Branding | 5 min | Mutations mantêm resposta autoritativa e invalidam; rascunhos locais preservados |
| Dashboard comercial | 30 s | Período compõe a chave; atualização manual; mutations invalidam |
| Pedidos, KDS, PDV, estoque, caixa, pagamentos, finanças | 0 | Polling/eventos/reconciliação existentes; backend valida operações |
| Qualquer dado assistido | 0; gcTime 0 | Gateway em cada leitura; sem revisita longa pelo cache |

Consultas React de dashboard, produtos, categorias, grupos, combos, vitrines, imagens e contadores usam hooks compartilhados. Pedidos/KDS/PDV e branding usam a ponte `useMerchantFetch` para manter os loops de polling, alertas, formulários, CAS e idempotência existentes. Consultas podem ser canceladas com AbortSignal, inclusive no descarte do contexto. Os estados locais de edição continuam locais.

A ponte confere a geração também depois de `fetchQuery`, porque um cancelamento com revert pode resolver o valor previamente cacheado. Erros 401/403 atrasados de outra geração viram AbortError antes de invalidar o contexto novo. O snapshot do catálogo do PDV só fica visível na combinação tenant/loja que o carregou. Três testes específicos cobrem essas corridas, incluindo a invalidação após uma mutation concluída na geração anterior.

Next Link fornece feedback imediato. Prefetch de rota e da primeira listagem ocorre apenas em hover/foco de um destino permitido na navegação, sem carregar todos os dados ao abrir o painel. Editores de produto/combo/vitrine carregam sob demanda; mapa já tinha importação dinâmica e foi preservado. O conteúdo principal não aguarda imagens/contagens ou status operacional secundário.

O matcher mantém as páginas privadas e os fluxos Auth; exclui recursos públicos PWA e `/api/assistance/*`. Prova de proteção independente: contextos validam cookies via gateway, reads e mutations revalidam a sessão no backend; handoff valida Origin da plataforma e código de uso único; exit/edit-exit e operações de escrita mantêm validação de Origin e os controles próprios existentes. A exclusão elimina a verificação redundante da identidade do lojista, sem tornar gateways públicos.

## Mapa dos módulos restantes

| Módulos | Tratamento neste incremento |
| --- | --- |
| Catálogo principal e dashboard | Consultas declarativas migradas; filtros/paginação nas chaves |
| Editor de produto/combo, manutenção e seletores auxiliares | Formulários/idempotência preservados; cliente HTTP compartilhado; leituras internas ainda podem usar padrão imperativo |
| Pedidos/KDS/PDV | Listagens/catalogo pela ponte; polling, filtros, alertas e operações críticas preservados |
| Configurações | Hub sem consulta própria; branding pela ponte; horas, equipe, empresa, loja, entregas e impressão mantêm serviços/guards atuais |
| Entregas, clientes, estoque, caixa, pagamentos, financeiro | Cliente HTTP otimizado; sem introdução de staleTime elevado ou persistência |
| Marketing/CRM, integrações, suporte e assinatura | Cliente HTTP otimizado; migração declarativa futura segue a mesma infraestrutura e permissões |
| Login, cadastro, onboarding, convite e recuperação | Sem provider administrativo; arquitetura de cookies/Auth preservada |

## Backend, runtime e coordenação com INFRA-DEV-01

`Server-Timing` e logs sanitizados distinguem `guard.auth`, `auth.get_user`, `auth.eligibility`, `guard.tenant`, `guard.store`, `guard.permissions`, `guard.entitlements`, chamadas `supabase.auth/rest/storage/other` e tempo até emissão dos headers (`app`). São durações sobrepostas, não devem ser somadas indiscriminadamente. Transporte REST mede HTTP até headers, não tempo interno do executor PostgreSQL. Não há EXPLAIN ANALYZE ou alegação de medição de execução SQL interna. CPU, RSS/heap, utilização do event loop e p95 de atraso desde o boot ficam no endpoint de métricas protegido existente. Nenhum token, cookie, querystring ou payload é incluído.

Auth continua com `getUser`, elegibilidade operacional, membership e estado do tenant/loja, RBAC e entitlements em cada operação. A leitura da loja e do vínculo do funcionário foi paralelizada; ambas precisam ser aprovadas. Não foi criado cache de autorização entre requisições, JWT por claims, Redis, Prisma ou índice sem evidência. Clientes Supabase usam o fetch nativo do Node, com reutilização HTTP do runtime; o wrapper de métricas preserva seus parâmetros e respostas.

Inspeção somente leitura do conector Dokploy: aplicação API `76gZMzgNE91jL716Qo9hk`, Dockerfile `apps/api/Dockerfile`, contexto `/`, sem override de command/args, reserva 2 GiB, limite 4 GiB, CPU sem limite configurado. Dockerfile define `NODE_ENV=production` e `node dist/main.js`. O conector **não expõe env efetivo, processo/container, uso corrente, logs de runtime ou conexões**; portanto não confirma o NODE_ENV/APP_ENV efetivo informado pelo proprietário.

Configuração preparada para o gate futuro de publicação:

```dotenv
NODE_ENV=production
APP_ENV=dev
```

`production/dev` mantém segregação DEV, mas exige allowlist `CORS_ORIGINS`; ativa HSTS, trust proxy de um hop e logs JSON por padrão, e desabilita os fallbacks locais/de teste. Revalidar mailers, geocoding, permissões da plataforma e guard ambiental com o conjunto completo de variáveis antes de publicar. Não trocar flags financeiras, segredos ou keys. A mudança de NODE_ENV **não transforma** o comando existente `node dist/main.js` em outro build e não comprova que ela sozinha resolve a latência.

Após integração autorizada da INFRA-DEV-01, medir Cloud e Self-Hosted separadamente com o mesmo commit, dados, cliente, concorrência e viewport. Registrar URL/identidade pública da instância e versão, sem credenciais. A comunicação Docker privada requer endpoint de transporte separado das URLs públicas Auth/Storage/Realtime: **não trocar SUPABASE_URL por localhost ou hostname interno**, pois URLs assinadas e públicas podem ser entregues ao navegador. Sem exposição de portas PostgreSQL. Este incremento não altera configurações remotas nem importa código da PR #63.

## Evidências, critérios e validação

Metas: feedback ≤100 ms, revisita válida ≤300 ms, primeiro conteúdo comum ≤1,5 s. As duas metas de conteúdo foram atingidas **neste ensaio sintético**. Feedback inicial não tem medição instrumental separada nesta rodada. A comprovação das três metas no ambiente publicado continua pendente, incluindo TTFB, payload, guards e banco real; os cinco segundos relatados pelo proprietário são observação humana, não uma baseline instrumental deste ensaio.

| Viewport e acesso | Antes p50/p95 | Depois p50/p95 | Chamadas p50 antes → depois |
| --- | --- | --- | --- |
| Desktop, produtos frio | 873 / 1184 ms | 432 / 867 ms | 126 → 42 |
| Desktop, revisitas | 866 / 922 ms | 66 / 81 ms | 3 → 0 |
| Mobile, produtos frio | 847 / 877 ms | 426 / 446 ms | 126 → 42 |
| Mobile, revisitas | 861 / 890 ms | 63 / 83 ms | 3 → 0 |

Redução de 66,7% das chamadas no primeiro acesso a produtos; aproximadamente 92% no tempo mediano das revisitas. A mediana agregada anterior de revisitas é 3 porque metade das amostras é de categorias; para produtos isolados, a revisita era de 126 chamadas. Depois, há zero verificações redundantes de assistência em todas as revisitas medidas e mediana zero de chamadas de dados. Existe uma consulta auxiliar a categorias em algumas revisitas (seletor imperativo ainda não migrado); não afirmar zero absoluto em todos os acessos.

O gargalo restante de primeiro acesso ainda inclui 40 consultas de imagens/contadores, agora cacheadas e paralelas. Resolver N+1 no payload da listagem exigiria um incremento próprio do endpoint/contrato e prova SQL; não se atribui ao cache a eliminação dessas leituras frias. Arquivos de recursos registram TTFB HTTP e tamanhos do build novo; no primeiro contexto desktop/mobile, 37 requisições JS somaram 494.921 bytes de corpo transferido. Não há comparativo instrumental anterior de JS/TTFB nem benchmark autenticado Cloud neste incremento.

Evidências: [after.json](evidence/mvp17.1.2/after.json), [recursos desktop](evidence/mvp17.1.2/resources-desktop.json), [recursos mobile](evidence/mvp17.1.2/resources-mobile.json), [desktop](evidence/mvp17.1.2/desktop.png), [mobile](evidence/mvp17.1.2/mobile.png). Screenshots sintéticas inspecionadas e navegação pelo drawer mobile verificada, sem overflow horizontal. O mesmo roteiro também mantém um refresh do PDV A pendente, troca para B e libera a resposta antiga; somente o catálogo B permanece visível (`MERCHANT_POS_CONTEXT_BROWSER_PASS cached_refresh_A_to_B`), sem efetuar venda ou operação financeira.

Validação local final: instalação frozen, build de todos os pacotes/apps, `pnpm test`, env docs e diff check aprovados. Suite API com **463 testes**, incluindo quatro novos de timing/isolamento por requisição/StoreGuard/runtime; **12 novos testes de sessão e cache** dentro da suite raiz. E2E PostgreSQL 17.11: `MVP17D1_E2E_PRODUCTS_PASS`, `MVP17D1_E2E_COMBO_EDITOR_PASS`, `MVP17D1_BROWSER_CASES_PASS price_parity=5 image_shapes=6 themes=2`, `MVP17D1_E2E_COMPONENTS_PASS`, `MVP17_PLAYWRIGHT_E2E_PASS orders=2 attributed_items=2`. O teste A→B→A identificou e orientou a correção do remount do formulário. Auth/Storage desse E2E são simulados; revogação real, eventos Realtime remotos, comportamento com dados reais e dispositivo físico continuam na homologação posterior. A suíte de CI existente foi preservada e ganhou benchmark de produção sintético com artefato próprio.

Baseline sintética: desktop frio p50/p95 873/1184 ms; revisita 866/922 ms. Mobile frio 847/877 ms; revisita 861/890 ms. Primeiro acesso a produtos: 126 chamadas em p50; revisita varia por rota (categorias 3 e produtos 126, antes de otimizar). Artefato: [before.json](evidence/mvp17.1.2/before.json).

Roteiros reproduzíveis:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd -r run build
pnpm.cmd test
node scripts/check-env-docs.cjs
git diff --check
node scripts/performance-navigation.cjs after
node scripts/mvp17-e2e.cjs
```

O benchmark exige `.next` de produção. O E2E de regressão usa PostgreSQL **17.11 descartável**, PostgREST e Auth/Storage simulados; seu `next dev` serve somente à validação funcional. Executar o benchmark antes do E2E ou reconstruir produção depois. Não usar os tempos do E2E como prova de performance publicada. Alterações no código enquanto o navegador E2E está em execução podem invalidar seus chunks; executar uma revisão estável.

Gates restantes independentes: revisão/CI/merge; publicação com env validado; homologação no destino Self-Hosted após INFRA-DEV-01. Nenhuma otimização autoriza ativação financeira.

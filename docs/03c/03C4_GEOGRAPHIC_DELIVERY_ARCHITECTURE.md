# ADR 013 — Áreas geográficas de entrega (03C.4)

## Gate pré-aplicação da idempotência — 10/11/2026

A proposta `20261109234459_delivery_area_creation_idempotency.sql` foi promovida ao diretório ativo sem alteração de conteúdo: blob Git `a9cc5c323e87e489019ffa2634dce2863fbf1518` e SHA-256 `c070a3fabedaede2cb825caf4b08d64355f20db546ad1cd153f7d92cc89172bb`. A auditoria confirmou tabela com PK `(tenant_id, store_id, request_key)`, FK composta para a área, hash SHA-256, RLS, `SECURITY INVOKER`, `search_path=''`, revogação de `PUBLIC`/`anon`/`authenticated` e execução exclusiva por `service_role`. A criação da solicitação, área e auditoria é transacional; replay usa a mesma área e corpo divergente retorna `PT409`. A autorização de tenant, loja, RBAC e entitlement continua no NestJS, antes da RPC.

O DEV foi consultado apenas em leitura: PostgreSQL 17.11/PostGIS 3.3.7, 18 migrations, sem tabela/RPC de idempotência e sem aplicação parcial. Backup atualizado foi restaurado e comparado em PostgreSQL isolado; o dry-run remoto listou somente esta migration. Esses gates aprovam a preparação, não a aplicação: `AUTORIZACAO_APLICACAO_DEV=PENDENTE`.

## Proteção contra execução remota involuntária — 10/11/2026

Os testes padrão são offline, com bloqueio de conexões externas. Suítes de escrita no DEV exigem comando específico, confirmação explícita do project ID e validação do destino antes de criar fixtures. Os testes espaciais, HTTP e concorrentes continuam usando infraestrutura descartável. O [inventário do incidente](03C4_INCIDENTE_FIXTURES_DEV.md) descreve as fixtures remanescentes; nenhuma limpeza ou migration no DEV está autorizada por esta decisão.

O roteiro remoto que ainda existir por necessidade de homologação possui ledger privado por execução e cleanup de escopo exato, com verificação residual. Interrupções preservam o ledger para recuperação explícita e nunca são apresentadas como cleanup concluído. Essa proteção não é um substituto para autorização específica, backup atual e revisão de dependências antes de cada execução conectada.

## Decisão complementar: idempotência da criação

A criação passa a exigir uma chave UUID v4 por intenção. Uma tabela de solicitações com chave única por tenant e loja e hash do corpo original resolve concorrência entre clientes; a RPC `SECURITY INVOKER` grava solicitação, área e auditoria atomicamente. O backend continua responsável pela autorização e a função só pode ser executada por `service_role`. A repetição com corpo divergente retorna conflito; a repetição após edição retorna a versão corrente da mesma área. Detalhes de retenção, recuperação e rollout constam em [03C4_HTTP_POSTGIS_INTEGRATION.md](03C4_HTTP_POSTGIS_INTEGRATION.md).

O SQL correspondente é uma proposta separada e não foi aplicado no DEV. As observações históricas abaixo sobre o marcador único descrevem a implementação anterior a esta decisão. O checkout nominal permanece fora da alteração.

## Integração administrativa — 09/11/2026

O gate posterior adicionou confirmação de gravação por revisão, recuperação de resultado incerto por usuário/unidade, exibição paginada no mapa e seleção de ponto que suspende o desenho. O marcador de navegador não garante idempotência entre clientes independentes. Um roteiro descartável agora executa os serviços e a regressão comercial LEGACY/SHADOW; detalhes, resultados e limites estão no documento de integração. Nenhuma decisão altera a migration aplicada ou o checkout nominal.

O módulo NestJS e o editor agora implementam consulta, criação e alteração versionada de áreas e configuração LEGACY/SHADOW. A autorização utiliza os guards existentes de autenticação, tenant, loja, permissão `STORE_SETTINGS_MANAGE` e entitlement `catalog`; o navegador não recebe `service_role`. A validação integrada e suas limitações estão descritas em [03C4_HTTP_POSTGIS_INTEGRATION.md](03C4_HTTP_POSTGIS_INTEGRATION.md). Os registros abaixo são históricos: afirmações de que a integração HTTP está pendente descrevem o estado anterior desta implantação.

## Implantação DEV — 09/11/2026

A migration `20261109055653_geographic_delivery_areas.sql`, SHA256 `1455b160dea08c96853a3f488ad07ceeb3d525e515171c01c5465f5ed0b09a0d`, foi copiada sem alteração da proposta homologada e aplicada exclusivamente ao projeto `zuysaglsyixtxszmrlex`. Backup lógico previamente restaurado duas vezes; migration list e dry-run mostraram exclusivamente essa pendência. `db push --remote --skip-vault --yes` EXIT0, sem seeds/roles ou alteração do Vault. A CLI descreve a branch principal como `production`; este é o projeto de desenvolvimento confirmado.

Pós-checks de leitura: PostGIS3.3.7 em `extensions`; versão registrada uma vez entre 18 migrations. Três tabelas geográficas com RLS ativa, nenhuma policy, zero registros; anon/authenticated bloqueados para DML, grants service_role restritos e RPC executável somente por service_role. Funções SECURITY INVOKER/search_path vazio, triggers de auditoria e versão habilitados. Sem USAGE do service_role em private e sem EXECUTE direto dos triggers. Tenants319/lojas568/zonas154/pedidos597/usuários312 antes e depois; `create_public_order` manteve MD5 `5a12021e7fab820ef8a42c59d11f73e2`. Sem linhas de modo, o default continua LEGACY. Nenhum teste com dados reais ou fixtures foi executado após a aplicação; comportamento de checkout foi conferido por código/definição e estado, não por E2E.

Uma senha de banco apareceu em um registro operacional de diagnóstico; rotação e atualização da credencial local são pendentes. Nenhum valor sensível consta neste documento. Endpoints/guards, RBAC/entitlements e testes HTTP espaciais continuam pendentes. Abaixo permanecem registros históricos de planejamento e homologação anteriores à implantação.

**Gate 3.3.7 aprovado em ambiente isolado:** [run 42581366381](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42581366381) executou PostgreSQL17.11 com PostGIS3.3.7 e 3.7.0. Cada job conferiu 18 assinaturas, 11 assertivas de cobertura, 30 de geometria/segurança, 36 mutações negativas e concorrência de duas sessões; ambos `POSTGIS_ISOLATED_EXIT_CODE=0`. A mesma migration original foi utilizada. O [manual upstream 3.3.7](https://postgis.net/stuff/postgis-3.3.7.pdf) documenta suporte de compilação para PostgreSQL 11–17; o [índice de referência 3.3](https://postgis.net/docs/manual-3.3/reference.html) documenta as funções. As assinaturas concretas estão em `scripts/postgis/signatures.sql` e foram verificadas no banco real.

Assinaturas: `ST_IsEmpty(geometry)`, `ST_SRID(geometry)`, `ST_NDims(geometry)`, `ST_IsValid(geometry,integer)`, `ST_NPoints(geometry)`, `ST_NumGeometries(geometry)`, `ST_NRings(geometry)`, `ST_CoveredBy(geometry,geometry)`, `ST_MakeEnvelope(double,double,double,double,integer)`, `ST_Area(geography,boolean)`, `ST_GeometryType(geometry)`, `ST_Y(geometry)`, `ST_X(geometry)`, `ST_Covers(geometry,geometry)`, `ST_DWithin(geography,geography,double,boolean)`, `ST_Distance(geography,geography,boolean)`, `ST_SetSRID(geometry,integer)` e `ST_MakePoint(double,double)`. As chamadas com argumentos omitidos usam os defaults testados da versão. Os tipos geometry/geography, casts e índices também foram usados pela DDL e matriz.

3.3.7 foi compilado de fonte oficial SHA256 `50724a0dde49adc253e59e024d8b18fef6be4e85341943c6d5e1e1b974e43fce` sobre `postgres:17.11-bookworm`, sem raster/topology/protobuf; 3.7.0 usou imagem oficial. Ambos registraram GEOS3.15.0/PROJ9.9.0, mas libjson0.16 vs 0.18 e distribuições Debian distintas. Não foram observadas diferenças no comportamento testado; não se afirma identidade de bibliotecas/configuração com o DEV. Os logs mostram RLS, roles, gatilhos, auditoria, rollback e concorrência; `service_role` continua BYPASSRLS e a autorização HTTP é gate futuro.

O primeiro run `42581246954` falhou na checagem textual de versão por sufixo Debian; a correção usa `server_version_num=170011`, preservando asserções e DDL. O container usa rede interna sem portas/secrets DEV e monta somente harness e migration; não há conexão DEV. Proposta **pronta para solicitar revisão e autorização**, não aplicada, sujeita a backup/dry-run e autorização explícita. Plano em carga real e endpoints/guards espaciais permanecem pendentes.

Estado: componentes independentes em implementação; persistência e resolução espacial dependem de autorização. Base: main `2f46747a29ab35934d8d55ea5d247582dd46c74a`. Auditoria somente leitura em 09/11/2026, projeto `zuysaglsyixtxszmrlex`.

## Diagnóstico anterior ao schema

PostgreSQL 17.11; extensões plpgsql, pg_stat_statements, uuid-ossp, pgcrypto e supabase_vault. PostGIS ausente. Schema `extensions` existente. Histórico remoto contém 17 migrations, terminando em `20261108151230`. `delivery_zones` tem UUID, tenant/store, nome, taxa inteira, ativo, posição e timestamps; FK composta para stores com RESTRICT, unicidade por nome/loja e `(tenant_id,id)`. RLS habilitada sem policies; grants de aplicação somente service_role. Sem triggers na tabela. Índices existentes: PK, tenant/id e tenant/store/name. Contagens observadas: 319 tenants, 154 zonas, 597 pedidos. Não se deve interpretar a contagem de 11 tenants históricos como total atual nem remover qualquer entidade existente.

`OrdersService.zones/checkoutConfig` expõe zonas ativas no checkout. Storefront seleciona ID de zona nominal; o carrinho não decide cobertura. `create_public_order` consulta a zona ativa com tenant/store, copia fee_cents para delivery_fee_cents e delivery_zone_name, calcula total e grava itens/pagamento/histórico na mesma transação. Detalhes e rastreio usam esses snapshots. Nenhuma alteração nesta RPC ou no storefront está incluída na 03C.4.

| Componente | Situação atual | Mudança necessária | Migration? | Risco comercial |
| --- | --- | --- | --- | --- |
| Zonas nominais | Existentes e ativas no checkout | Manter integralmente | Não | Alto |
| Geometria | Ausente | Novo agregado isolado | Sim, gate | Alto |
| Editor | Ausente | MapLibre/Terra Draw e formulário acessível | Não | Médio |
| Resolvedor | Ausente | PostGIS, decisão determinística | Sim, gate | Alto |
| Teste de ponto | Ausente | Endpoint administrativo | Sim, gate | Médio |
| Checkout geográfico | Futuro | 03C.5 com snapshot transacional | Outro gate | Crítico |

## Modelo e decisões

Tabela única `delivery_areas` com `effect=allow|exclude`: exclusões são regras globais da loja, sem vínculo opcional ambíguo. Uma mesma estrutura impõe limites/versão idênticos; o contrato `effect` distingue o recurso. `shape` discriminada: polygon, multipolygon, radius ou distance_band. WGS84, GeoJSON `[longitude,latitude]`. Círculo persiste centro+raio; representação poligonal do círculo é apenas ilustrativa. Faixa usa origem explícita confirmada pelo operador e intervalo fechado [mínimo,máximo], até 100 km. Sobreposição de fronteiras usa o mesmo desempate.

PostGIS valida geometria não vazia, 2D, SRID 4326, topologia válida, até 500 vértices/20 anéis/10 polígonos, área mínima 1 m² e coordenadas dentro dos limites. API/Zod valida estrutura antecipadamente e rejeita cruzamentos simples, sem alegar equivalência com ST_IsValid. Não há correção automática com ST_MakeValid.

FK composta `(tenant_id,store_id)` RESTRICT. Sem alteração em stores, orders ou delivery_zones. Versionamento otimista exige `expectedVersion`, UPDATE condicional e incremento pelo banco; audit trigger registra anterior/novo atomicamente e falha aborta a gravação. Backend deve manter identidade do ator na mesma transação, nunca em chamadas independentes. A proposta SQL deve ser validada em banco isolado antes de aplicação.

Resolvedor: coordenadas válidas → escopo autorizado → exclusão ativa (ST_Covers/ST_DWithin) → permitidas ativas → priority DESC, fee_cents ASC, created_at ASC, id ASC. Fronteiras incluídas. SQL SECURITY INVOKER com search_path vazio, EXECUTE somente service_role; guards antes da chamada. Sem falso resultado positivo em ausência de PostGIS. Nenhum endpoint público de cotação nesta fase.

LEGACY é o único modo comercial nesta entrega. SHADOW futuro permite teste administrativo sem mudar preço; GEOGRAPHIC fica fora do contrato habilitável. Não converter bairros em polígonos. Migração assistida futura copia nome/taxa/ID de origem para rascunho inativo sem inferir limites. Rollback operacional retorna LEGACY, preservando regras e snapshots.

## Editor e gates

Rascunhos em memória isolados por usuário/tenant/store; mudança de contexto desmonta editor e descarta respostas antigas. Sem localStorage de geografia nesta etapa. Exportação explícita permite recuperar trabalho. Formulário aceita centro/metros ou lista de vértices GeoJSON; validação local informa que homologação espacial depende de PostGIS. Save remoto/teste de cobertura indisponíveis até o gate. Tiles sem fornecedor aprovado: canvas vetorial sem mapa base, sem requisições externas e sem localização atribuída à loja. Centro inicial [0,0] é visão do mundo, jamais endereço comercial. Alternativa por formulário sempre utilizável.

MapLibre GL JS 5.24.0 BSD-3-Clause, Terra Draw 1.39.0 MIT e adaptador MapLibre 1.5.0 MIT, versões exatas consultadas no registry. A tentativa inicial com MapLibre 6.17.0 compilou, mas a captura revelou erro de renderização em runtime; a versão 5 foi selecionada para compatibilidade com Next15/adaptador e exige regressão de mapa sem erro. APIs verificadas nos tipos instalados e no [exemplo oficial](https://maplibre.org/maplibre-gl-js/docs/examples/draw-geometries-with-terra-draw/). `NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED=false` mantém estilo vazio local; somente após aprovação configurar true e `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL` HTTPS com credencial pública restrita por domínio. Nenhuma chave privada é aceita no browser.

| Opção | Preço verificado em 09/11/2026 | Limites e riscos |
| --- | --- | --- |
| Geoapify | Free 3.000 créditos/dia; API10 US$59/mês, 10.000 créditos/dia | 5/12 req/s respectivamente; atribuição obrigatória; free permite uso comercial. SLA/DPA/cache exigem revisão contratual. |
| MapTiler | Flex US$30/mês; 25 mil sessões ou 500 mil requests/mês; excedentes US$2,50/mil sessões ou US$0,15/mil requests | Free é indicado para testes/uso não comercial. Atribuição e restrições do provedor aplicam-se. Confirmar forma de contabilização da integração MapLibre antes de contratar. |
| Infra própria | Licenças de software abertas; infraestrutura, atualização e operação têm custo variável | Orçamento de hospedagem ainda não aprovado. Dados OSM exigem atribuição e obrigações ODbL. |

Hipótese de dimensionamento: 10 lojas × 10 sessões administrativas/dia × 100 créditos/sessão = 10.000 créditos/dia, que excede Free e consome toda a quota API10 sem folga. É estimativa conservadora de uso, não conversão garantida de tiles para créditos; medir sessões reais antes de contratar. Recomendação: avaliar Geoapify em ambiente isolado após autorização, com limites de domínio e quota; manter provedor intercambiável. Nenhum serviço contratado/ativado. Sem geocoding, Nominatim, tiles públicos OSM ou demo tiles. Sem SLA aceito implicitamente.

Na mesma hipótese, 3.000 sessões/mês ou 300.000 requests/mês caberiam na franquia Flex do MapTiler (US$30 antes de impostos), assumindo 30 dias e 100 requests/sessão. Geoapify publica SLA padrão de 99,5% nos planos pagos; Free tem atendimento best effort. Cache/offline e DPA/transferência internacional ainda precisam de análise contratual específica para ambos. Licença das bibliotecas não concede automaticamente licença para tiles.

Fontes: [Geoapify](https://www.geoapify.com/pricing/), [MapTiler](https://www.maptiler.com/cloud/pricing/), [política OSM](https://operations.osmfoundation.org/policies/tiles/), [Nominatim](https://operations.osmfoundation.org/policies/nominatim/), [ST_Covers](https://postgis.net/docs/ST_Covers.html), [ST_DWithin](https://postgis.net/docs/ST_DWithin.html), [ST_IsValid](https://postgis.net/docs/ST_IsValid.html). ST_Covers inclui fronteira; geography mede metros com esferoide. Índices GiST auxiliam cobertura; filtro tenant/store permanece obrigatório.

## Homologação e rollback

### Contrato de integração após o gate

Endpoints planejados, **ainda não implementados**: GET `/delivery-areas?limit=20&offset=0`, GET `/:id`, POST `/delivery-areas`, PATCH `/:id` com `{expectedVersion,area}` completo, POST `/delivery-areas/test-point`. Ativação/desativação usam a mesma atualização versionada; evita uma segunda lógica concorrente. Exclusões globais são o mesmo agregado com `effect=exclude`. Guards exigidos: Auth, Tenant, Store, Permissions (`store:settings_manage`) e Entitlements (`catalog`). Paginação máxima 100; todas as operações devem usar tenant/store explícitos. Test-point limitado por usuário/loja, sem registrar coordenadas. Módulo NestJS dedicado só será integrado após schema autorizado; enquanto isso não existe um endpoint que retorne cobertura fictícia.

MapLibre: desenho e edição de vértices de Polygon, prévias de raio/faixa e dos rascunhos da sessão. MultiPolygon possui entrada GeoJSON no formulário; edição gráfica multipartes e undo/redo ainda não implementados. A alternativa sem mapa é funcional. Nenhuma área do banco é listada porque o schema inexiste. Não afirmar persistência ou cobertura homologada com base nos testes de formulário.

O roteiro `scripts/validate-geographic-postgis.sql` rejeita qualquer banco que não se chame `saas_delivery_geo_test`; assume baseline Supabase e proposta aplicadas **nesse banco isolado**, testa pontos e integridade dentro de BEGIN/ROLLBACK. Não executado nesta etapa. Concorrência em duas sessões, empate de data/UUID, faixas, auditoria forçada a falhar, autorização HTTP e EXPLAIN ainda exigem a matriz conectada completa; o roteiro parcial não substitui esses testes.

Banco local descartável Postgres17/PostGIS, com tabelas/roles compatíveis, deve testar validade, fronteira, raio, faixas, exclusões, desempate, UPDATE concorrente, auditoria com falha, grants e EXPLAIN. Fixtures por UUID exato e rollback de transação; não usar teardown por LIKE. Docker/psql não disponíveis no PATH na auditoria inicial: testes espaciais não executados. Depois: revisar SQL integral, backup explícito de schema/dados afetados, dry-run contendo somente esta migration, autorização do proprietário, aplicação DEV e repetição dos testes. Não supor backup automático.

Reversão preferida é desabilitar uso e manter dados. Remoção de tabelas/funções/extensão exige autorização separada e exportação prévia; não gerar DROP CASCADE nem remover extensão compartilhada automaticamente.

Coordenadas de consumidores não são coletadas nesta etapa. Não logar pontos/GeoJSON em logs gerais. Auditoria de regras é configuração comercial segregada, não endereço de cliente; retenção e acesso serão revisados antes da 03C.5. Testes locais de contratos não comprovam isolamento remoto ou semântica espacial.

## Auditoria corretiva de 09/11/2026

### Execução alternativa no GitHub Actions

Workflow `.github/workflows/postgis-isolated-03c4.yml`: push apenas na branch 03C.4, `ubuntu-24.04`, `contents:read`, checkout/upload-artifact fixados por SHA estável verificado, checagem Docker Compose/pwsh, image digest e logs preservados por 14 dias. Cleanup `always()` remove containers/volumes; timeout15min, 2CPUs/1GiB, tmpfs512MiB. Sem secrets, Supabase CLI, `.env` ou conexão DEV. Ambiente local inalterado.

**Homologação SQL isolada APROVADA**, [run42577778011](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42577778011), commit `b54120101a17e81418a0f3dcc38cfaf559500999`, `POSTGIS_ISOLATED_EXIT_CODE=0`. PostgreSQL17.11/PostGIS3.7.0 real, extensão em `extensions`, imagem digest `sha256:e11c40a6b74adfcdc703ab92094a0d36254eb3e4e2e3e0981b39dbfbff8cca56`. Sem falhas: 11 assertivas de cobertura +30 de geometria/segurança/integridade, 36 mutações negativas rejeitadas e concorrência em dois processos. Rejeições SQLSTATE também exercitadas, sem contagem adicional publicada.

Comprovados: INVOKER/search_path vazio; RLS/grants restritos; service_role sem private.USAGE ou EXECUTE direto nos triggers executando INSERT/UPDATE com auditoria; ator/versionamento corretos; falha de auditoria revertendo UPDATE; um vencedor/um conflito zero linhas na mesma versão, versão final2 e dois audits (INSERT+UPDATE); isolamento de escopo por predicados/FK, geometria/fronteiras, exclusões/desempates e LEGACY/SHADOW. Fixtures legados intactos, zero resíduos. EXPLAIN exibiu ambos os GiST com seqscan desligado: prova de elegibilidade, não benchmark ou plano de produção.

[Artifact13655612732](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42577778011/artifacts/13655612732) baixado e ZIP aberto: 8 logs, hash `693c5166422cd6c559413ca2d03fca5fb56fa27961610c771ab44f6935b4a20e`. Cleanup aprovado. Proposta DDL permanece funcionalmente idêntica à auditada em `856f4ce`; somente notices/roteiro de evidências adicionados. Não houve correção para mascarar falha de banco nem redução de asserções.

**Novo gate: PRONTA PARA NOVA REVISÃO SQL E AUTORIZAÇÃO EXPLÍCITA DEV**, ainda não autorizada/aplicada remotamente. A prova é restrita ao baseline isolado; HTTP/RBAC/JWT/PostgREST e endpoint espacial não implementado não foram homologados. Plano completo em volume representativo permanece pendente. Sem conexão Supabase nesta execução; contagens DEV da auditoria anterior são referência, não nova leitura. As seções abaixo mantêm o registro histórico do bloqueio local anterior, superado para testes SQL por esse runner hospedado.

**Registro histórico da auditoria local anterior: BLOQUEADA POR AMBIENTE.** Estado atual e execução PostgreSQL real constam acima; a indisponibilidade local não impede mais a homologação SQL hospedada.

- Asserções: comparações de payload, versão, contagens e privilégios usam `IS DISTINCT FROM` ou helper que rejeita booleano NULL. `assert_coverage` exige os campos obrigatórios de cada decisão, inclusive covered/decision/areaId/ruleVersion/feeCents/priority/exclusionId, sem aceitar ausência ou JSON null. Quatro controles positivos e 36 mutações negativas foram preparados, ainda não executados em PostgreSQL.
- Importação: o bundle inteiro é validado; todas as exclusões entram inativas e sem confirmação, preservando nome/geometria/taxa zero/prioridade e demais rascunhos válidos. `exclusionConfirmed:true` importado não representa consentimento do operador atual. Nova ativação local exige confirmação explícita. Sem persistência remota.
- Limites: havia divergência no MultiPolygon: Zod admitia 20 anéis por polígono, enquanto SQL limita 20 no agregado. Agora Zod também limita 20 anéis **totais**, incluindo exteriores e buracos como [ST_NRings](https://postgis.net/docs/ST_NRings.html). Preserva-se o requisito desta ADR, além dos 500 vértices e 10 polígonos.
- Triggers: proposta mantém INVOKER/search_path vazio e revoga EXECUTE direto dos triggers também para service_role, sem novo USAGE em private. PostgreSQL17 verifica EXECUTE na criação e vincula a função por OID ([CREATE TRIGGER](https://www.postgresql.org/docs/17/sql-createtrigger.html), [implementação REL_17_STABLE](https://github.com/postgres/postgres/blob/REL_17_STABLE/src/backend/commands/trigger.c)). A execução real como service_role sem private.USAGE **não foi comprovada neste computador**. O harness testa especificamente esse runtime e a falha de INSERT no audit revertendo o UPDATE original. Não confundir análise de código com homologação.
- Índices: raio/faixa receberam prefilter `ST_DWithin(...,100000)` constante, coerente com a distância máxima contratual, antes do limite variável por linha. O GiST pode atender esse prefilter; EXPLAIN do resolvedor completo com volume representativo permanece obrigatório. Sem alegação de desempenho validado.

[Harness e matriz reproduzível](../../scripts/postgis/README.md): Compose PostgreSQL17/PostGIS3.7, baseline mínimo, checks de destino/GUC/versão, SQL transacional e concorrência em duas sessões. Sem portas publicadas, rede interna, tmpfs, sem leitura de `.env`. Docker/Podman/PostgreSQL/psql indisponíveis e WSL não instalado: runner recusou execução antes de qualquer SQL (process exit 1). Nenhum software instalado. Versões reais do banco isolado indisponíveis; **zero testes espaciais executados**, sem resultado de aprovação/reprovação do banco.

Regressão: build dos 11 pacotes/apps EXIT 0; 96 testes offline aprovados (72 API, 15 contratos, 5 permissões, 4 utilitários). Suítes conectadas que criam fixtures DEV não foram repetidas. Edge isolado 1/1 EXIT 0: round trip import/export, exclusão com nova confirmação, raio/faixa, desenho real no canvas, Light/Dark, 390/768/1280, troca de unidade, nenhum pageerror/console.error e botões remotos desabilitados. O teste fornece contexto administrativo local e bloqueia requests externos: **não comprova Auth, API ou PostGIS**. Um seletor de label incorreto na ampliação do teste foi corrigido antes da execução final aprovada.

Reconsulta somente leitura DEV: PostgreSQL17.11, 17 migrations (última `20261108151230`), 319 tenants/154 zonas/597 pedidos, PostGIS e delivery_areas ausentes, service_role sem USAGE em private. Nenhuma mutação DEV; create_public_order e migrations aplicadas intactas. Checkout continua LEGACY.

Pendências: executar/corrigir harness real, registrar versões/planos/logs, homologar privilégios/triggers/matriz e validar autorização HTTP/409 quando a integração espacial for autorizada. Só depois avaliar autorização separada de migration DEV. Não iniciar 03C.5.
## Adendo — gate de recuperação de fixtures remotas

Nenhuma suíte conectada legada pode criar fixtures no DEV: as suítes de catálogo e configurações estão desativadas até migração para ambiente descartável. O roteiro excepcional remanescente cria ledger assinado antes de qualquer cliente e só limpa UUIDs contidos no manifesto verificado, no projeto autorizado. Antes de operações cujo UUID é atribuído pelo servidor, o ledger registra a intenção; se a resposta não chegar para vincular o UUID, a recuperação falha de modo seguro e preserva a evidência, sem alegar cleanup completo. A recuperação usa API de Storage e só registra sucesso após verificar todas as relações criadas, Storage e usuários Auth. Isso não constitui autorização para execução no DEV nem para limpar as fixtures históricas.

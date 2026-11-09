# ADR 013 — Áreas geográficas de entrega (03C.4)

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

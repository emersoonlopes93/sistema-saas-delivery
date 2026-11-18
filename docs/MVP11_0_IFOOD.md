# MVP-11.0 — auditoria do Hub e fundação local iFood

> Continuação em [MVP11_1_IFOOD.md](MVP11_1_IFOOD.md): persistência/lifecycle via #34 validados posteriormente em PostgreSQL descartável sob autorização específica, sem aplicação remota, ativação ou avanço para eventos. Este documento preserva o checkpoint MVP-11.0 (33 migrations, 227 testes); números e limites atuais estão no relatório MVP-11.1.

Data da análise: 17/11/2026. Escopo executado: encerramento documental do MVP-10.4, auditoria arquitetural, consulta de contratos oficiais e código/testes locais de autenticação centralizada e verificação prévia de merchant. **Não há integração iFood concluída, autorização produtiva, vínculo persistido, recebimento de pedidos ou homologação oficial iFood.**

## 1. Base e estratégia de integração

Repositório `emersoonlopes93/sistema-saas-delivery`. Consulta real do GitHub: PR #19 aberto, Draft, `merged=false`, HEAD `8e6f90661cc50bd22e1fe1f586384ce9aa002295`. `git ls-remote` confirmou esse SHA na branch MVP-10 e `4762fa4f5b92e8faf3e70ddb04beee006e66eb19` na main. `origin/main` coincide com esse remoto; a main local estava atrás. `git rev-list --left-right --count origin/main...8e6f906` retornou `0 30`; merge-base é `4762fa4...`.

Foi criada apenas a branch local `feat/mvp11-ifood-foundation`, a partir de `8e6f906`. A dependência dos 30 commits do PR #19 é deliberada e explícita: Hub, pedidos externos, alertas e financeiro ainda não estão integrados na main. A branch homologada permaneceu em `8e6f906`. Não houve rebase, cherry-pick, merge ou perda de histórico.

Estratégia para uma futura publicação: primeiro resolver a integração administrativa autorizada do PR #19; depois revisar o delta MVP-11 contra a main atualizada. Se for necessário revisar antes, usar PR empilhado com base explícita na branch MVP-10 e informar a dependência; não abrir um PR contra main apresentando os 30 commits como exclusivos do iFood. Nenhum PR novo ou push foi executado.

## 2. Encerramento MVP-10.4

Atualizados STATUS_DO_PROJETO, ROADMAP e documentos da Fase 2C.4/#33. O [registro de encerramento](MVP10_4_ENCERRAMENTO.md) identifica homologação manual do proprietário, publicação de backend/frontend em `8e6f906`, 33 migrations no DEV, histórico financeiro preservado e PR #19 ainda Draft. A Financial API 99Food permanece evolução dependente de autorização própria. O aceite manual não foi descrito como teste automatizado aprovado.

## 3. Auditoria dos componentes existentes

Leitura do runtime vigente, contratos, migrations e consumidores. Classificação abaixo considera a finalidade de cada componente; não declara os caminhos 99Food automaticamente compatíveis com iFood.

| Área e evidência no repositório | Reutilização / adaptação necessária |
| --- | --- |
| Hub: `integrations.controller.ts`, `integrations.service.ts`, página `/integrations` | Mesmo Hub, tenant/store e permissionamento. iFood já está no catálogo de providers, mas o overview o mantém `planned_roadmap`/`not_configured`. Não tornar connected com flags simuladas. |
| Adapters: `nine9food.adapter.ts`, `integrations.module.ts` | Implementar adapter iFood separado. A composição Nest atual injeta Nine9FoodAdapter diretamente; não criar uma hierarquia genérica antecipada. Extrair somente pontos usados por dois providers quando houver implementação real de ambos. |
| Autenticação: `integration-secrets.crypto.ts` e fluxo 99Food no service | Reutilizar princípios de AES-256-GCM, AAD e auditoria sem segredos. Não reutilizar credenciais, callback ou semântica de shop/token V1 da 99Food. Token central iFood tem escopo de aplicação; não gravar cópias por loja como se cada uma fosse uma autorização independente. |
| Conexões: migration `20261115120000_integrations_hub_99food.sql`, `integration_connections` | Provider ifood e unicidade `(tenant_id,store_id,provider)` já existem. Índice `(provider,external_store_id)` é **não único**: não garante titular único entre tenants. Persistência futura precisa de claim global e vínculo por loja transacionais, com prova de titularidade, antes de expor bind. |
| Eventos: `integration_events`, `integrations-webhook.controller.ts` | Inbox scoped e chave de evento são reutilizáveis. Webhook atual é 99Food e não valida assinatura iFood. Consumidores, normalizadores e ACKs precisam de contratos iFood próprios. Não registrar duas entradas concorrentes polling/webhook no primeiro incremento. |
| Importação: `import_external_marketplace_order`, atualizada pela migration `20261115180000_mvp10_2_external_order_reconciliation.sql` | RPC já aceita ifood, usa lock e unicidade por tenant/store/provider/ID externo, insere pedido/itens/pagamento/histórico e consumo de estoque transacionalmente. A versão antiga da #28 não é o contrato vigente. Caller atual no service fixa `p_provider='99food'`, além de tipos financeiros específicos; adaptar o caller, não duplicar SQL inteiro. |
| Idempotência e retries: `integration_sync_jobs`, worker e `runBackgroundTick` | Tabelas aceitam ifood, mas dispatcher filtra 99food e o lock do tick é em memória. Planejar lease/claim durável por aplicação/merchant para múltiplas réplicas; reutilizar fila, sem assumir que o timer atual resolve concorrência distribuída. |
| Central/Kanban: `packages/contracts/src/orders.ts`, `apps/merchant-web/src/app/orders/order-card.tsx`, `order-kanban.ts` | Source ifood, label, provider e apresentação de pagamento já existem. Lista/detalhes e guards são comuns. Não equivale a um normalizador de pedido iFood; testar filtros e eventos reais após o adapter. |
| PDV: contratos POS, `orders.service.ts`, `payments.service.ts`, RPC externa | Manter pedido externo na Central usada pelo PDV; não criar venda POS paralela, cobrar novamente pagamento online ou marcar banco confirmado. Status, cobrança e lançamento comercial continuam separados. |
| KDS: `packages/contracts/src/kds.ts`, `kds.service.ts:mapOrderRowToKdsCard`, `/kds/page.tsx` | **Lacuna concreta:** tipo source só admite storefront/pos/99food; mapper transforma ifood em storefront e badge só prevê 99food. Corrigir no incremento operacional com testes de canal, sem alterar esta entrega de autenticação. |
| Alertas: `notifications.service.ts`, migration #30, contratos notifications | Origin ifood já previsto, feed/regras/sons e deduplicação comuns. Chegada de entregador deve exigir evento iFood verificado e delivery_ownership=marketplace; nunca fabricar evento 99Food equivalente. Deep-link de integração iFood ainda será específico. |
| Entrega: `deliveries.service.ts`, status reconciliation, delivery_ownership | Canal ifood já reconhecido. Plataforma x entrega própria é por pedido; mapear contrato oficial e restringir ações ao responsável. Não atribuir motorista próprio a entrega iFood por fallback. |
| Catálogo: `IntegrationCatalogResolver`, product mappings, `upsertMapping` | Resolver já recebe provider e preserva itens sem vínculo. **Lacuna:** criação de mappings bloqueia providers diferentes de 99food. Liberar ifood apenas com vínculo validado e testes; IDs de produto, opções e externalCode não são intercambiáveis. |
| Estoque: RPC externa e funções apply/reverse inventory consumption | Reutilizar transação e reversão existentes; reentrega não pode consumir duas vezes. Item sem mapeamento segue visível sem inventar vínculo. iFood schedule e reversão parcial demandam testes próprios. |
| Financeiro: #31/#32/#33, `marketplace-statements.service.ts`, `finance.service.ts` | Provider ifood já previsto em tabelas e RPCs. Proveniência, hierarquia, revisões e evidência bancária são reutilizáveis. Parser XLSX/CSV 99Food, payload financeiro do adapter e planejador `financial-sync-policy.ts` são específicos; não ativá-los para ifood por trocar uma string. |
| RLS/RBAC/Entitlements: migrations do Hub, guards e `@RequireModule('integrations')` | Reutilizar AuthGuard, TenantGuard, StoreGuard, PermissionsGuard e EntitlementsGuard. Novos endpoints exigem INTEGRATIONS_VIEW/MANAGE/SYNC conforme ação. Service_role não substitui checagem de titularidade; token central acessa várias lojas externas. |

Não foram necessárias mudanças no runtime 99Food, UI, SQL ou na estrutura das 33 migrations para a fundação isolada desta entrega.

## 4. Contratos oficiais consultados e grau de confirmação

Somente fontes do domínio oficial foram usadas. A abertura direta das cinco URLs fornecidas retornou 403 na ferramenta de navegação; o conteúdo oficial indexado foi consultado pela busca, inclusive seções API Reference de autenticação e referência de endpoints Merchant/Order. Não houve chamada de teste ao host de API produtiva. O inventário separa contratos suficientes para código local dos pontos que ainda exigem referência consolidada/collection oficial e homologação.

| Contrato | Confirmação e decisão |
| --- | --- |
| Tipo de aplicação | Centralizada SaaS para aplicação na nuvem; distribuída para instalação por loja. Aplicação própria e módulos aprovados. [Create an application](https://developer.ifood.com.br/en-US/docs/getting-started/first-steps/create-app). |
| Autenticação centralizada | `POST https://merchant-api.ifood.com.br/authentication/v1.0/oauth/token`; form-urlencoded com `grantType=client_credentials`, `clientId`, `clientSecret`; resposta accessToken/type/expiresIn, Bearer. Sem refresh token centralizado. Contrato implementado localmente. [Centralized / API Reference](https://developer.ifood.com.br/en-US/docs/food/guides/modules/authentication/centralized). |
| Autorização de estabelecimentos | Solicitação pela aba Permissions do Developer Portal, confirmação pelo responsável no Partner Portal e novo token após nova permissão. Acesso do token não comprova titularidade do tenant PedeHub. [Request access](https://developer.ifood.com.br/en-US/docs/getting-started/first-steps/request-access). |
| Fluxo distribuído | userCode, authorizationCodeVerifier, authorization_code e refresh_token existem para aplicação distribuída. Não usar esse fluxo por conveniência em uma aplicação cadastrada como centralizada. [Distributed / API Reference](https://developer.ifood.com.br/en-US/docs/food/guides/modules/authentication/distributed). |
| Verificação de merchant | `GET https://merchant-api.ifood.com.br/merchant/v1.0/merchants/{merchantId}` com Bearer, 200 com id/name, 401/403 previstos. A lista é descoberta, não autorização de vínculo local. Implementado somente o detalhe da seleção explícita. [Merchant endpoints](https://developer.ifood.com.br/en-US/docs/food/guides/modules/merchant/endpoints). |
| Eventos e frequência | Polling e webhook suportados; polling a cada 30s com filtro x-polling-merchants é critério de homologação. Escolha arquitetural inicial: **polling único**, ainda desativado e não implementado nesta fundação. [Events intro](https://developer.ifood.com.br/en-US/docs/food/guides/modules/events/intro), [Events homologation](https://developer.ifood.com.br/en-US/docs/food/guides/modules/events/homologation). |
| Durabilidade antes de ACK | Persistir evento antes de confirmar recebimento; se persistência falhar, deixar reentrega. ACK do transporte não é confirmação comercial do pedido. [Best practices](https://developer.ifood.com.br/en-US/docs/getting-started/documentation/best-practices). |
| Identidades do evento/pedido | Preservar id do evento, merchantId, orderId, code/fullCode, createdAt e categoria; consulta de detalhes por `GET /order/v1.0/orders/{id}`. Envelope/status desconhecido não vira pedido confirmado. [Event catalog](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/events), [Order details](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/details). |
| Operações assíncronas | Guia documenta confirmação/preparo/pronto/despacho e resultado assíncrono por evento. 202 não comprova mudança final. CancellationReasons/requestCancellation e disputas têm fluxo próprio. **Verbos divergentes nos guias; ações ainda não habilitadas.** [Workflow](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/workflow), [Order endpoints](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/endpoints), [Order homologation](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/homologation). |
| Agendamento | orderTiming SCHEDULED, janela e preparationStartDateTime precisam ser preservados. Há divergências de localização dos campos e base do SLA entre guias; não implementar cron/preparo automático a partir de um exemplo isolado. [Scheduled orders](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/scheduled-orders). |
| Limites | 429 requer backoff e controle; referência informa autenticação 100 req/min e detalhe merchant 300 req/min. Fundação devolve retryAfterMs e bloqueia nova tentativa durante cooldown, sem loop oculto. Limite global entre réplicas fica para composição operacional. [Rate limit](https://developer.ifood.com.br/en-US/docs/getting-started/documentation/rate-limit). |
| Homologação | Conta profissional/CNPJ, aplicativo funcional e teste de ponta a ponta; Food Order/Events com homologação automática; Financial em ticket separado. Não declarar conclusão com mocks. [Policy](https://developer.ifood.com.br/en-US/docs/getting-started/homologation/categories), [Order homologation](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/homologation). |

### Divergências documentais que bloqueiam o transporte operacional

1. Events intro aponta base `/events/v1.0`, `GET /events:polling` e `POST /events/acknowledgment`; workflow/Order endpoints mostram `/order/v1.0/orders:polling` e `/orders:acknowledgment`, com envelope e corpo de ACK próprios. Não escolher uma variante por memória ou usar endpoint antigo para fazer o teste passar.
2. Homologação cita PUT para readyToPickup/dispatch; workflow/endpoints citam POST. Não enviar ambos nem criar fallback automático de verbo.
3. Documentação de webhook descreve evento individual e ausência de ACK desse canal, enquanto exemplos genéricos de Order agrupam eventos e falam em ACK. Como a decisão inicial é polling, webhook fica fora da implementação.
4. Guia de agendamento e guia de homologação têm formulações diferentes de SLA; detalhes mostram preparationStartDateTime no topo, outros exemplos usam objeto scheduled. Obter schema/collection vigente por módulo e confirmar precedência antes de habilitar aceitação/preparo automáticos.

Próxima evidência externa necessária: export oficial das [collections por módulo](https://developer.ifood.com.br/en-US/docs/getting-started/documentation/collections/) ou especificação da API vinculada ao app e esclarecimento oficial das divergências. A auditoria MVP-11.0 está entregue; a confirmação desses contratos operacionais permanece um gate explícito, sem alegação de transporte de eventos concluído.

## 5. Fundação efetivamente implementada — MVP-11.1

Arquivos novos:

- `apps/api/src/modules/integrations/ifood-auth.client.ts`: client server-side específico da aplicação centralizada; origem fixa; transporte e credenciais iFood obrigatoriamente explícitos; nenhum fetch padrão, env read, worker ou composição Nest ativa. Cache em memória por instância/aplicação, validade por expiresIn, compartilhamento de grant concorrente, invalidação de geração inclusive durante chamadas em voo. Token nunca é retornado pela API pública da classe ou serializado em propriedades enumeráveis.
- `apps/api/src/modules/integrations/ifood-binding-preflight.ts`: cópia imutável de tenant/store/actor, merchant UUID escolhido explicitamente, autorização local antes de consultar registros/acesso externo, rejeição de claim conflitante e consulta de detalhe oficial. Retorna **access_verified_not_bound**; não grava conexão ou declara autorização produtiva. Authorize/findMerchantOwner/findStoreMerchant são portas do host, sem implementação remota nesta entrega.
- `apps/api/src/ifood-foundation.test.ts`: fixtures sintéticas com nomes/segredos fictícios, respostas do contrato confirmado e um teste HTTP real em servidor loopback descartável, sem credenciais reais.

401 do merchant pode invalidar token e repetir somente uma leitura; 403 não vira sucesso nem força refresh. 429/5xx respeitam cooldown e informam falha recuperável; o agendador futuro decide a retentativa. Credenciais rejeitadas e segundo 401 recebem cooldown local de 60s, uma política conservadora do PedeHub, não um prazo exigido pelo provedor. Timeout limitado e erros sanitizados não carregam body, headers, token ou exceção do transporte. Resposta só projeta merchantId/name; não propaga endereço/CNPJ.

O preflight **não resolve concorrência de bind nem é comprovante durável**. Mesmo passando, o commit futuro deve repetir a verificação de titularidade e impor unicidade de merchant e loja atomicamente, registrar auditoria e só então ativar. Uma permissão local de admin + acesso do token central não permite tomar a loja de outro restaurante. O host deve fornecer evidência de claim/titularidade aprovada no onboarding, além dos guards. Nenhuma porta foi ligada ao Supabase ou a um endpoint neste incremento.

### Estado, desconexão e revogação planejados

Persistência futura usa not_configured → awaiting_authorization → connected somente após permissão externa e claim local verificados; falha temporária → error sem apagar identidade/histórico. Desconectar localmente deve desativar conexão/consumo com fencing durável por versão. Invalidar cache é somente invalidação local; não revoga acesso do app no iFood. A revogação no Partner Portal e sua detecção (por exemplo, 403) são distintas. Não foi confirmado endpoint de revogação para chamar automaticamente, portanto nenhum foi inventado.

Credenciais da aplicação devem ser próprias do iFood, armazenadas no servidor/secret manager fora de NEXT_PUBLIC e fora de logs; se persistidas, exigir criptografia e escopo próprio de aplicação. Não usar o contexto AES tenant/store da 99Food como chave de um token central compartilhado. Nenhuma configuração de credencial real foi criada ou alterada.

## 6. Arquitetura proposta para MVP-11.2 / MVP-11.3

Uma sequência reutiliza a Central existente e mantém os limites financeiros:

1. Resolver conexão iFood ativa por merchant validado, com claim único e contexto tenant/store. Nunca usar o primeiro merchant retornado nem fallback para a única loja local.
2. Consumir polling sob lease durável, com filtro explícito de merchants permitidos e intervalos/limites oficiais confirmados. Persistir inbox idempotente e trabalho recuperável antes de ACK; ACK perdido após commit pode repetir, sem reimportar nem perder o evento. Evento desconhecido fica auditado/classificado, não aciona transição por aproximação.
3. Buscar detalhes no endpoint oficial e validar merchant/order contra inbox e vínculo. 404 temporário de detalhes deve gerar retry limitado conforme contrato, sem confirmar pedido vazio. Preservar IDs e timestamps externos.
4. Normalizar para o contrato interno com origem/provider ifood, janela agendada, delivery_ownership por pedido, pagamentos e itens. Usar resolver de catálogo e import_external_marketplace_order; estoque, pagamento e pedido em uma transação, sem cadastro/venda duplicados no PDV.
5. Projetar eventos fora de ordem por estado/versionamento durável por pedido; CANCELLED terminal não pode voltar a pending com PLC atrasado. Cancelamento, reembolso e dispute são fatos diferentes. Não reutilizar ranking de eventos 99Food sem tabela iFood confirmada.
6. Exibir na mesma Central/Kanban e KDS, alertas comuns com label iFood e itens não associados visíveis. Scheduled não dispara preparo antes da janela. DINE_IN exige contrato interno adicional: não converter silenciosamente para pickup.
7. Operação local produz comando/outbox idempotente próprio; exibir pendente de confirmação remota. Resposta 202 só aceita solicitação; evento/consulta oficial confirma resultado. Retentativa de escrita exige contrato de idempotência da operação, sem retries genéricos cegos.
8. Entrega própria libera somente comandos permitidos; logística iFood segue eventos da plataforma. Exibir divergência entre estado local/remoto e falhas recuperáveis; auditoria mantém autoria e proveniência.

Não foram instalados timers novos, polling, webhook, normalizador de pedidos ou dispatcher iFood. O desenho não usa dois consumidores concorrentes nem a Financial API como fonte de pedidos.

## 7. Preparação de catálogo e financeiro — MVP-11.4

Modelo de adaptação a confirmar contra fixtures oficiais completas antes de persistir:

| Dado oficial | Projeção interna e regra |
| --- | --- |
| IDs de item/opção e externalCode | Mapear por provider/tenant/store, separando produto, variante e complemento; sem igualdade por nome. Falha mantém item não associado para operação e revisão. |
| Quantidade/medida, preços e observações | Preservar precisão/unidade do contrato. Resolver atual usa quantidades inteiras; produto fracionado não pode ser truncado para caber no esquema. |
| Disponibilidade/estoque | Consumo local idempotente e reversão no cancelamento; sincronizar disponibilidade remota apenas com módulo Catalog e autorização correspondentes. |
| Pagamentos e responsabilidade | Marketplace já pago não gera cobrança na entrega. Suportar métodos mistos/pendentes sem default pix/paid; dinheiro e troco precisam de campo/evidência próprios. |
| Benefícios/descontos | Separar financiador restaurante e iFood. Não descontar duas vezes o que já compõe total; guardar proveniência por componente. |
| Bruto, taxas, logística e recebível | Nulos quando indisponíveis; não aplicar taxa percentual da 99Food. Repasse estimado ou demonstrado não preenche confirmed_payout_cents nem settled_at. |
| Reembolso/cancelamento financeiro | Evento auditável separado, com idempotência e precedência; cancelamento operacional não prova estorno bancário. |

Referência de estrutura: [Order details](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/details). Evolução de catálogo: [Catalog endpoints](https://developer.ifood.com.br/en-US/docs/food/guides/modules/catalog/endpoints), sem implementar endpoints Pizza v1 depreciados. O financeiro iFood exige [homologação própria](https://developer.ifood.com.br/en-US/docs/food/guides/modules/financial/homologation); nenhum acesso financeiro produtivo foi solicitado ou simulado.

## 8. Testes executados e limites

| Verificação nesta execução | Resultado |
| --- | --- |
| `pnpm.cmd -r run build` | Exit 0, monorepo completo, incluindo painel e storefront |
| `pnpm.cmd test` | Exit 0: API 227/227 (24 novos testes iFood + 203 existentes), contracts 38/38, permissions 11/11, utils 5/5, migration gate unitário 7/7 |
| Contrato HTTP da fundação | Servidor loopback real, credenciais sintéticas e transporte explícito; nenhuma chamada ao host produtivo |
| `node --test scripts/marketplace-statement-ui.test.cjs` | 2/2, regressão de contadores XLSX |
| `node scripts/postgis/verify-mvp10-4-e2e-runtime.cjs` | PostgreSQL 17.11 descartável; todos os checks passaram, incluindo #33, recuperação tardia, falhas, idempotência, reembolso, concorrência, A → B → A e proteção bancária |
| `node scripts/migration-gate.cjs --target=dev --json` | Exit 0; consulta READ ONLY, 33 locais/33 aplicadas, 0 pendentes, 0 não rastreadas |

Os testes iFood cobrem form-urlencoded, token concorrente/expirado/invalidação em voo, isolamento de aplicação, limite de 8000 caracteres, configuração fechada, 401 limitado, 403/404, 429/5xx/cooldown, timeout, erros sem segredos, path injection, merchant divergente, rejeição de conflitos e portas de autorização negadas antes do acesso externo. Os testes dessas portas não equivalem a RLS/RBAC de endpoints iFood conectados: eles ainda não existem.

Matriz a implementar junto dos próximos incrementos: eventos duplicados/fora de ordem, queda entre inbox e ACK, retry do detalhe, comando assíncrono, pagamento já realizado/misto, cancelamento/reembolso parcial, logística própria/iFood, agendamento, itens sem mapeamento, fracionamento, concorrência de vínculo entre tenants/stores e queda/revogação durante consumo. **Não declarar esses cenários iFood aprovados com base nos testes 99Food.**

Logs locais: `C:/Users/emers/.codex/tmp/mvp11-build.log`, `mvp11-tests-verified.log`, `mvp11-statement-ui.log`, `mvp11-99food-runtime-e2e.log`, `mvp11-migration-gate.json`. A primeira captura de `pnpm test` pelo PowerShell reportou erro de stream nativo apesar de todas as suítes passarem; execução posterior com captura direta do processo confirmou exitCode=0. Nenhum log contém credenciais reais iFood; nenhuma credencial real foi carregada pela fundação.

## 9. Dependências externas e próxima etapa executável

1. Concluir administrativamente o PR #19 sob autorização, preservando o aceite MVP-10.4. Revisar o delta desta branch e autorizar eventual push separadamente.
2. Obter registro legítimo do app centralizado PDV/Food, credenciais próprias de teste, merchant de teste e módulos Merchant/Events/Order habilitados; não usar dados de outra aplicação.
3. Confirmar referências operacionais/collections e divergências indicadas; definir fixtures sanitizadas e resultados esperados antes de escrever o transporte de eventos.
4. **Próximo trabalho local executável:** implementar persistência atômica do claim merchant/loja e estados/auditoria, com prova de titularidade; testes PostgreSQL descartável para corrida entre tenants/lojas, idempotência e revogação. Só depois compor endpoints com os guards existentes e client do host. Uma migration eventualmente necessária será apenas local até autorização específica.
5. Compor UI de conexão no Hub e então adapter de pedidos, polling único e operação unificada. Executar homologação oficial e testes funcionais completos antes de declarar o conector pronto.

Resultado: encerramento documental MVP-10.4 registrado; auditoria MVP-11.0 entregue com gates contratuais operacionais explícitos; fundação MVP-11.1 implementada e testada localmente. Sem push, deploy, merge, migration aplicada, backfill, importação real, uso de credenciais produtivas ou alteração de pedido/valor financeiro.

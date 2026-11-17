# MVP-11.1 — vinculação pendente, lifecycle e segurança iFood

> PR #20 Draft publicado para auditoria: `feat/mvp11-ifood-foundation` em `4ece5f378c08ba5227cccb0164294f06da1c3155`, com base em `feat/mvp10-99food-selfservice-ux` (PR #19). A publicação autorizou somente previews automáticos; não houve promoção Production, migration DEV, ativação iFood ou merge. Referências históricas a “sem commit/push” abaixo preservam os checkpoints anteriores.

## Correções da auditoria independente do PR #20 — 17/11/2026

Esta rodada permanece **local e sem commit/push** para avaliação. Ela corrige três condições de corrida/isolamento sem alterar o bloqueio de titularidade:

- `deny` agora só muda a conexão quando o merchant e a geração ainda são exatamente os da seleção pendente. Negação para merchant B, enquanto A está pendente, gera receipt/auditoria idempotente de B e devolve o estado atual de A sem criar, revogar ou colocar A em erro. O mesmo vale para uma conclusão tardia cuja geração já foi substituída.
- Toda verificação bem-sucedida, inclusive uma rechecagem do mesmo merchant, consome uma nova `ifood_authorization_version` ao atualizar `accessVerifiedAt`/`verificationExpiresAt`. `disconnect` e `revoke` com nova chave também consomem geração mesmo quando o estado visível já é desconectado. Assim uma conclusão antiga não pode sobrescrever a geração posterior.
- `merchant_forbidden` e `merchant_not_found` permanecem negações específicas do merchant e podem gerar receipt local isolado. `authentication_failed` de `client_credentials` é falha global da aplicação: não chama `deny`, não cria receipt de merchant e não altera/revoga seleção local.

Evidência executada em PostgreSQL 17.11 descartável: 33 predecessoras + #34, 27 assertions do roteiro de binding, 22 de segurança/RLS/atomicidade e seis cenários concorrentes. Estes incluem A pendente/B negado com replay, duas rechecagens simultâneas do mesmo merchant com chaves distintas, timestamps de verificação sob nova geração, e request atrasado após disconnect repetido. O runner preservou os fingerprints de oito tabelas financeiro/pedidos e a conexão sintética 99Food; containers e rede foram removidos. Nenhum banco remoto foi acessado ou modificado.

SHA-256 revisado da migration #34: **2AB9235A4B46D0A9CDFDE0E7BB3030F3FC91B6F802F0B4DD3D71E71C819C4095**.

**Situação para avaliação: #34 validada efetivamente em PostgreSQL 17.11 descartável; MVP-11.1 ainda não declarado funcionalmente concluído.** Persistência, permissões/RLS, idempotência e concorrência foram exercitadas em banco real criado exclusivamente para o teste, após autorização específica. Não foi identificada nas referências consultadas uma prova suficiente da associação tenant → merchant. Ativação continua bloqueada em contrato, serviço e SQL. Nenhuma migration foi aplicada no DEV/produção e não houve escrita remota.

## Auditoria inicial e preservação

Branch `feat/mvp11-ifood-foundation`, HEAD/base `8e6f90661cc50bd22e1fe1f586384ce9aa002295`. Foram preservados os arquivos locais MVP-11.0, sem reset/rebase/checkout destrutivo. Lidos STATUS_DO_PROJETO, `docs/ROADMAP.md` (localização real do roadmap), encerramento MVP-10.4, relatório MVP-11.0, arquitetura/ADRs/segurança, guards, entitlements, contratos, client iFood, migrations do Hub e RPCs relacionadas. PR #19 não foi alterado.

| Fundação encontrada | Resultado da auditoria |
| --- | --- |
| Autenticação centralizada | Client específico exige transporte/credenciais explícitos; POST form-urlencoded com client_credentials; token opaco em campo privado JS, cache por aplicação, expiresIn e single-flight. Sem refresh token centralizado. |
| Invalidação | Geração do client impede reaproveitar grant em voo após invalidação. 401 tem uma repetição limitada; 403 não é tratado como sucesso; 429/5xx/cooldown/timeout sanitizados. |
| Merchant selecionado | GET oficial confirma id/name e acesso do app. Não confirma vínculo com um tenant PedeHub. Preflight existente não persiste e não autoriza ativação. Foi preservado como fundação, sem tratá-lo como comprovante de ownership. |
| Autoridade local | AuthGuard valida sessão; TenantGuard valida membership/tenant ativos; StoreGuard valida unidade e membership do manager; PermissionsGuard exige INTEGRATIONS_VIEW/MANAGE; módulo integrations depende de orders. Não usar user_metadata como autoridade. |
| Persistência existente | Reutilizados integration_connections, FK tenant/store, unicidade por tenant/store/provider, integration_audit_logs, RLS e acesso administrativo após guards. Não criada tabela paralela de conexões, credenciais ou auditoria. |
| Ausências confirmadas | Sem claim persistente/atômico, geração durável, receipt idempotente transacional ou prova correlacionada de titularidade. Índice antigo do merchant não é único globalmente. Token central não pode ser convertido em credencial independente de cada loja. |

## Decisão de titularidade e alcance da entrega

O fluxo centralizado pede acesso pelo Developer Portal, aprovação no Partner Portal e um novo token após concessão. O contrato consultado não fornece, nesse GET, um comprovante correlacionado com tenant/store/usuário PedeHub. [Request access](https://developer.ifood.com.br/en-US/docs/getting-started/first-steps/request-access), [Merchant endpoints](https://developer.ifood.com.br/en-US/docs/food/guides/modules/merchant/endpoints).

Assim, **merchantId do frontend + GET 200 pelo token global não autorizam uma conexão ativa**. Não foram inventados comparação por nome/CNPJ, botão markAuthorized, callback ou validação manual apresentada como autorização oficial. O campo external_store_id da seleção pendente identifica o merchant consultado, mas `ownershipVerified=false`, `enabled=false` e o motivo IFOOD_OWNERSHIP_NOT_VERIFIED permanecem obrigatórios.

Seleções pendentes não reservam merchant globalmente: um tenant sem prova não pode bloquear o onboarding de outro por squatting. A proposta impõe unicidade global dos vínculos ativos como defesa para evolução futura, além da unicidade por loja já existente. **Nesta fase nenhum vínculo pode ficar ativo**; exclusividade operacional real dependerá de comprovação de titularidade e revisão explícita do bloqueio SQL. A corrida de dois tenants selecionando o mesmo merchant foi exercitada: duas seleções pendentes, zero ativações. O conflito com vínculo ativo e o índice único foram comprovados por fixture sintética em subtransação que remove temporariamente o bloqueio somente no teste, revertendo-o automaticamente. Isso não é evidência de autorização iFood real.

## Investigação de titularidade — fatos e decisão de arquitetura

As cinco páginas oficiais solicitadas foram consultadas novamente. A abertura direta retornou 403; a busca forneceu o conteúdo indexado do próprio domínio oficial. Não foram consultadas APIs produtivas com credenciais. A conclusão negativa é limitada às referências públicas verificadas, não uma afirmação de que o iFood não possa oferecer outro mecanismo mediante suporte.

| Camada de autoridade | O que efetivamente comprova |
| --- | --- |
| Concessão iFood → aplicação | Aprovação pelo responsável no Partner Portal libera módulos/merchants para o client do integrador; não identifica o tenant PedeHub. [Request access](https://developer.ifood.com.br/en-US/docs/getting-started/first-steps/request-access). |
| Token central e listagem | Novo token inclui permissões de todos os merchants autorizados; listagem verifica permissões do app. Concessão/revogação pode levar até 10 minutos para propagar. Isso não correlaciona o consentimento com uma solicitação tenant/store específica. [Authentication intro](https://developer.ifood.com.br/en-US/docs/food/guides/modules/authentication/intro). |
| Identidade do estabelecimento externo | Detalhe fornece id/nome e dados cadastrais documentados. Não fornece um comprovante de representação do usuário SaaS. Nome, corporateName, igualdade de CNPJ ou conhecer UUID não substituem prova de representação. [Merchant endpoints](https://developer.ifood.com.br/en-US/docs/food/guides/modules/merchant/endpoints). |
| Identidade e acesso SaaS | Sessão, memberships, RBAC, entitlements e loja ativa comprovam que o usuário pode gerir aquela unidade local. Não comprovam que a unidade corresponde ao merchant externo. |

Não foi encontrado nesses contratos um estado/nonce devolvido pela concessão centralizada que o PedeHub possa vincular de forma verificável ao tenant, nem uma assinatura de associação merchant → tenant SaaS. Não inferir essa associação de um único merchant na lista, de diferença entre listagens antes/depois ou de um eventual claim tenantId do token: não existe contrato consultado que o equipare ao tenant_id local. Concessões simultâneas e propagação tornam a heurística de listagem especialmente inadequada.

**Modelo recomendado:** manter a aplicação SaaS centralizada, com credencial por aplicação no servidor, e separar concessão externa de autorização local de associação. [Create an application](https://developer.ifood.com.br/en-US/docs/getting-started/first-steps/create-app) identifica SaaS centralizado; [Centralized / API Reference](https://developer.ifood.com.br/en-US/docs/food/guides/modules/authentication/centralized) confirma client_credentials sem refresh token. O fluxo distribuído não foi adotado como atalho. Os exemplos de expiração diferem entre guias; o client já utiliza expiresIn, sem prazo fixo.

### Procedimento administrativo proposto, ainda não implementado nem aprovado como prova oficial

1. Usuário SaaS autorizado registra solicitação pendente com tenant/store/actor/merchant e versão, sem reservar merchant globalmente ou receber token. Preservar trilha idempotente existente.
2. Um operador administrativo independente verifica identidade/representação legítima do restaurante por canal confiável, com critérios de evidência previamente definidos pelo proprietário e esclarecidos com o iFood. Não aceitar como evidência suficiente somente documento digitado, nome, contato fornecido pelo solicitante ou captura de tela sem validação de origem.
3. Solicitar/conferir o grant do app no fluxo oficial e confirmar com o responsável do estabelecimento que o merchant selecionado corresponde à unidade solicitante. A representação pode ser delegada; não presumir que toda operação legítima exige igualdade automática de documentos de pessoas jurídicas.
4. Guardar decisão, revisor distinto do solicitante, referência à evidência verificada, sua origem, hash de integridade, timestamp/validade e associação exata com versão/tenant/store/merchant/client da aplicação. O hash comprova integridade do artefato, não sua autenticidade. Minimizar dados pessoais e manter evidências privadas; nenhum segredo deve entrar no receipt ou frontend.
5. Só após os critérios externos serem aceitos e uma implementação própria ser revisada, confirmar permissão do app com token atualizado e associar o registro de evidência à ativação numa transação com CAS, exclusividade do merchant e auditoria. Não adicionar um booleano ownershipVerified vindo do navegador. A #34 atual deliberadamente não oferece esse caminho.
6. Desconexão/revogação local deve bloquear imediatamente capacidades pela geração, sem depender dos até 10 minutos de propagação externa. Revogação do grant no iFood é um fato separado e exige mecanismo/canal oficial confirmado.

Até existir evidência suficiente, a decisão administrativa permanece pendente: um botão de aprovação interna, sozinho, não transforma acesso global em titularidade. Nenhuma etapa desse procedimento foi executada com dados reais, nenhum ticket foi enviado e nenhuma ativação foi implementada.

Questões para esclarecimento oficial antes de concluir a associação: existe identificador/artefato de concessão verificável que possa ser correlacionado à solicitação SaaS? É possível identificar o responsável/delegado autorizador com finalidade e escopo documentados? Quais evidências/canal oficial são aceitáveis para vincular a unidade SaaS ao merchant? Há callback ou API de consentimento/revogação centralizada com esse contrato? O cadastro centralizado permite outro fluxo correlacionável ou uma aplicação separada seria necessária? Não foram inventados endpoints para responder a essas perguntas.

## Arquivos e composição

| Arquivo | Alteração desta etapa |
| --- | --- |
| `packages/contracts/src/ifood.ts`, `index.ts` | Schemas estritos de entrada, expectedVersion e resposta sanitizada. Body não aceita tenant/store/actor/segredos/markAuthorized. |
| `apps/api/src/modules/integrations/ifood-connections.service.ts` | Probe de autorização/versão/receipt antes de acessar credenciais; verificação server-side do merchant; chamada à RPC transacional; CAS; erros sanitizados; replay com estado atual. |
| `ifood-connections.controller.ts` | Rotas com Auth/Tenant/Store/Entitlements/Permissions guards e Idempotency-Key UUID obrigatório em mutações. |
| `integrations.module.ts` | Registra controller/serviço sem timer ou inicialização de client/consulta remota. |
| `supabase/migrations/20261117180000_mvp11_1_ifood_pending_bindings.sql` | #34: quatro colunas, constraint de bloqueio, índices, helpers privados, RPC, proteção de receipts e auditoria. Revisada nesta rodada para isolar `deny` por merchant/geração e consumir geração em rechecagens/lifecycle. Aplicada e validada somente no PostgreSQL descartável; não aplicada no DEV/produção. |
| `apps/api/src/ifood-connections.test.ts` | Testes do serviço e HTTP loopback com guards reais e banco/provedor simulados. |
| `apps/api/src/ifood-migration-contract.test.ts` | Invariantes estáticas do SQL e do bloqueio do runner; não é validação semântica PL/pgSQL. |
| `scripts/postgis/fixtures/mvp11-1-ifood.sql`, `mvp11-1-ifood-bindings.sql`, `mvp11-1-ifood-security.sql`, `verify-mvp11-1-ifood-bindings.cjs` | Testes executados em PostgreSQL real descartável; runner ampliado com upgrade 33→34, legado incompatível, RLS/papéis efetivos, atomicidade e quatro cenários concorrentes. Mantém bloqueio por padrão para qualquer execução futura. |
| STATUS, ROADMAP e relatório MVP-11.0 | Atualização do checkpoint sem apagar a documentação anterior. |

Os arquivos da fundação (ifood-auth.client.ts, ifood-binding-preflight.ts e seus 24 testes), encerramento MVP-10.4 e alterações anteriores não foram descartados. As 33 migrations anteriores não foram editadas. Não houve modificação de UI, pedidos, estoque, financeiro ou worker 99Food nesta etapa.

## Contratos HTTP e feature gate

Todas as rotas novas exigem `IFOOD_BINDINGS_ENABLED=true` no servidor; default desligado, sem editar qualquer configuração real. Quando desabilitadas, o serviço retorna 503 antes de ler credenciais ou consultar o banco. Guards são executados antes do serviço.

| Método/rota sob `/api/integrations/ifood/connection` | Contrato |
| --- | --- |
| GET `/` | INTEGRATIONS_VIEW; snapshot sanitizado somente do contexto validado |
| POST `/request` | INTEGRATIONS_MANAGE; body merchantId/expectedVersion e Idempotency-Key; persistência somente pendente após acesso oficial verificado |
| POST `/disconnect` | INTEGRATIONS_MANAGE; expectedVersion + chave; desabilitação local e fencing |
| POST `/revoke` | INTEGRATIONS_MANAGE; revogação **local**, sem alegar revogação do grant no iFood |
| POST `/expire` | INTEGRATIONS_MANAGE; expira verificação local vencida; não expira cedo nem fabrica refresh/revogação remota |

São endpoints internos do PedeHub, não endpoints inventados do iFood. Não existe bind/activate/markAuthorized. A resposta inclui `remoteRevocationConfirmed=false`. RPC ausente ou resposta que tente retornar connected/enabled/ownershipVerified=true produz erro fechado. DTO Zod remove campos extras e rejeita objetos aninhados onde há identificadores; não apenas renomeia SELECT *.

## Proposta SQL, idempotência e concorrência

Migration #34: `20261117180000_mvp11_1_ifood_pending_bindings.sql`.

SHA-256 do arquivo nesta revisão: **2AB9235A4B46D0A9CDFDE0E7BB3030F3FC91B6F802F0B4DD3D71E71C819C4095**. Não usar esse hash se o SQL receber novas revisões; recalcular antes de qualquer autorização futura.

- Quatro colunas em integration_connections: ifood_authorization_version, ifood_access_verified_at, ifood_verification_expires_at e ifood_revoked_at. A constraint se restringe a provider=ifood e exige disabled, ausência de token/credencial por loja e automações desligadas.
- Preflight SQL aborta genericamente se houver conexão iFood preexistente incompatível. Não desativa/converte conexões silenciosamente, nem gera detalhe de erro contendo linha com segredos. Sem DELETE/backfill de conexões ou dados comerciais.
- Autoridade revalidada na transação por membership, tenant/store, papel e módulos integrations/orders. Shared locks protegem as linhas de autoridade contra revogação durante o comando. Helpers privados com search_path vazio; RPC só service_role, sem grants a anon/authenticated. RLS e revokes do Hub preservados.
- Lock transacional por tenant/store serializa primeiro vínculo e lifecycle; lock por merchant e índice parcial protegem exclusividade de vínculos ativos. Chave já existente tenant/store/provider impede duplicar conexão.
- Versão esperada é comparada antes da escrita. Desconexão/revogação/mudança de seleção incrementa a geração; uma verificação atrasada não pode reativar ou sobrescrever uma geração posterior.
- Índice único do receipt reaproveita integration_audit_logs, por tenant/store/Idempotency-Key e schema mvp11.1. Hash de intenção inclui ator, ação, versão e merchant; nome/timestamp vindos do provedor não alteram a intenção idempotente. Reutilização da chave com conteúdo diferente é conflito.
- Alteração e receipt/auditoria estão na mesma função/transação; UPDATE exige linha retornada. Replay conserva outcome/appliedVersion duráveis e projeta o **estado atual**, impedindo resurrect de pending após disconnect/revoke.
- Receipt é imutável contra UPDATE/DELETE; TRUNCATE da auditoria é revogado de service_role para não contornar essa proteção. Esse é o único endurecimento compartilhado de auditoria: nenhuma operação válida do runtime 99Food usa TRUNCATE. Administrador dono do banco continua fora desse limite de privilégio.
- Verificação de acesso tem política local de frescor: máximo 60s até commit, tolerância de relógio futuro 5s; seleção expira em 15min. Esses prazos não são regras do iFood, nem equivalem ao expiresIn do token da aplicação.

**Evidência efetiva:** a autorização posterior permitiu migrations somente em PostgreSQL criado para validação, substituindo a restrição anterior para esse alvo. A #34 foi aplicada após as 33 predecessoras e seus caminhos foram executados, incluindo constraints, FKs, RLS e permissões com SET ROLE, CAS/replay, auditoria atômica e corridas entre sessões. Os testes não autorizam promoção ao DEV nem atestam titularidade real. O E2E operacional de pedidos não foi usado para avançar a integração iFood.

### Execuções PostgreSQL e correção comprovada

- Tentativa 1: passou aplicação das 34 migrations e roteiro original completo.
- Tentativa 2, com roteiro ampliado: a #34 e os testes originais passaram; o novo teste de falha de auditoria falhou por delimitadores dollar-quoting aninhados. O defeito era do script de teste, não da migration. Corrigido com bloco externo nomeado e delimitadores internos separados.
- Tentativa 3: passou a execução completa ampliada, PostgreSQL 17.11, exit 0. Sem alteração/enfraquecimento do SQL #34 ou de guards, RLS, auditoria e regras financeiras.
- Upgrade abortado com conexão iFood legada incompatível: mensagem genérica sem segredo, DDL revertida e linha anterior preservada. Upgrade normal preservou a projeção de todos os campos anteriores da conexão 99Food com ID externo numérico de 19 dígitos.
- Injeção de falha ao inserir auditoria: conexão/versão e receipts permaneceram idênticos ao estado anterior. O mesmo mecanismo transacional foi efetivamente exercitado, não apenas simulado.
- Papéis anon/authenticated foram impedidos de executar RPC/ler conexões/escrever auditoria; RLS também negou leitura após grant SELECT temporário no teste, com controle positivo de tabela não vazia. Service_role executou a RPC, mas não pôde ativar conexão, gravar token por loja ou truncar auditoria. Alterações de grants/fixtures são locais ao teste e revertidas.
- Concorrência: duas requisições para mesma loja/versão produziram um commit e um stale_version; mesma chave simultânea produziu um receipt; dois tenants selecionando o mesmo merchant produziram zero conexões ativas; revogação de membership esperou o lock compartilhado em voo, concluiu sem deadlock e bloqueou até replay de receipt anterior.
- Oito tabelas locais de pedidos/financeiro permaneceram com os mesmos fingerprints antes/depois da migration e dos testes; a conexão sintética 99Food foi preservada. Isso não é auditoria de dados remotos, que não foram acessados nesta validação.

Rollback proposto após eventual promoção autorizada: desligar gate, parar chamadas novas, preservar/exportar os registros de conexão/auditoria e revisar dependências; remover registro das rotas ou reverter o código. Não apagar colunas/receipts/histórico. A constraint de bloqueio pode permanecer como proteção. Não há rollback automático destrutivo nem alteração da #33. Qualquer rollback de schema exige autorização e plano próprios.

## Credenciais, token e revogação

Credenciais iFood são próprias do servidor, opcionais e lidas somente após gate e probe de autorização: IFOOD_CLIENT_ID/IFOOD_CLIENT_SECRET. Não foi carregada credencial real, alterado arquivo de env ou executada chamada produtiva. Tokens continuam em memória privada do client central, não em integration_connections ou no frontend. A rotação observada da configuração invalida o client anterior, inclusive grants em voo; remoção de credenciais limpa o cache. Nenhum segredo/fingerprint aparece na resposta, erro ou auditoria.

O escopo centralizado exige token por aplicação. Não se declara isolamento criptográfico de tokens independentes por loja, pois esse não é o contrato oficial. O isolamento verificável é de contexto, geração e acesso; não há capacidade operacional concedida a nenhuma conexão nesta fase. Desconectar uma loja não precisa apagar o token central que atende outras lojas. Uma requisição HTTPS já em voo não pode ser “desenviada”; seu resultado não consegue commit na geração revogada, e `requireOperationalConnection` recusa toda seleção sem titularidade. Nenhum worker iFood foi criado.

401/403/404 definitivos na verificação registram negação local sob a mesma geração/chave, sem afirmar revogação no iFood. Timeout, 429, 5xx ou erro de rede deixam a seleção recuperável sem revogação fictícia. Erros do banco/transporte são substituídos por códigos fixos, nunca logados crus. Auditoria não guarda corpo iFood, credenciais ou PII da loja. Validação de expiração/refresh do token permanece coberta pelos testes da fundação.

## Revisão oficial Events/Order em 17/11/2026

Reconsultadas referências oficiais Authentication v1.0, Merchant v1.0 e guias Events/Order (v1.0). As referências indexadas oficiais foram usadas quando a abertura direta retornou 403; não houve teste de rotas em produção nem confirmação por tentativa/erro com credenciais.

| Divergência | Evidência e decisão |
| --- | --- |
| Polling/ACK | [Events intro](https://developer.ifood.com.br/en-US/docs/food/guides/modules/events/intro) aponta base events/v1.0 + events:polling e events/acknowledgment; [Order workflow](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/workflow) e [Order endpoints](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/endpoints) apresentam orders:polling/orders:acknowledgment sob order/v1.0. Não implementar fallback entre variantes. |
| Verbos pronto/despacho | Referência de [Order endpoints](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/endpoints) informa POST; [homologação](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/homologation) cita PUT. Não habilitar ações até confirmação da collection/spec aplicável. |
| Webhook x ACK | [Webhook overview](https://developer.ifood.com.br/en-US/docs/food/guides/modules/events/webhook-overview) tem semântica própria e entrega pelo menos uma vez, divergente de exemplos agrupados genéricos. Sem webhook ou polling iFood nesta etapa. |
| Agendamento/SLA/schema | [Scheduled orders](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/scheduled-orders) e [Order details](https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/details) precisam ser consolidados com homologação quanto a campos/janelas e base do prazo. Sem ações operacionais ou inferência de status 99Food→iFood. |

Autenticação centralizada confirmada em [Centralized / API Reference](https://developer.ifood.com.br/en-US/docs/food/guides/modules/authentication/centralized). Não foi identificado contrato centralizado de revogação programática nem prova de titularidade local correlacionada; essas questões exigem esclarecimento oficial e evidência da aplicação autorizada. Solicitar collections/specs oficiais vigentes, incluindo método, path, envelope, campos obrigatórios e versão antes do MVP-11.2. A homepage oficial, sozinha, não resolve essas divergências.

## Testes e regressões

| Verificação | Estado |
| --- | --- |
| Fundação + serviço/HTTP direcionados | 49/49 aprovados: 24 anteriores e 25 novos; banco/iFood simulados, HTTP em loopback e guards reais |
| Invariantes estáticas #34 | 6/6 aprovadas na suíte API; não equivalem a parsing/execução PL/pgSQL |
| Build completo `pnpm.cmd -r run build` | Reexecutado após validação PostgreSQL: exit 0, incluindo API, painel e storefront |
| `pnpm.cmd test` | Reexecutado: exit 0, API 258/258 (227 anteriores + 25 serviço/HTTP + 6 estáticos); contracts 38/38, permissions 11/11, utils 5/5, migration gate unitário 7/7 |
| PostgreSQL #34, execução efetiva | **Aprovado, exit 0**: 34 arquivos aplicados, 27 assertion templates no roteiro principal e 22 no roteiro de segurança; três verificações de papéis repetidas para anon/authenticated; seis cenários concorrentes, incluindo deny isolado, rechecagens simultâneas e disconnect repetido contra request atrasado |
| Autenticação/conexão iFood real | **BLOQUEADA/NÃO EXECUTADA**; credenciais/autorização/titularidade oficiais pendentes |
| Migration gate DEV | Checkpoint da etapa anterior: 34 locais / 33 aplicadas, somente #34 pendente, 0 versões não rastreadas. Não foi consultado o banco DEV nesta validação local |
| Syntax check JS do runner e git diff --check | Aprovados; não executam SQL |

Cobertura local: falta de sessão, tenant/store incorretos, cashier sem permissão, manager sem membership, entitlement ausente, body adulterado, replay após restart/desconexão, chave reutilizada, CAS retornado pela persistência, respostas fora de contexto, rotação/remoção de credenciais, expiração, 401 limitado/403/404/429/5xx/timeout, ausência de vazamento e proibição de conexão ativa. Concorrência com mock prova o tratamento do contrato pelo serviço; não prova os locks/índices do PostgreSQL.

Fixtures são sintéticas e não simulam uma loja realmente autorizada. O runner só aceita aprovação explícita por MVP11_1_ALLOW_DISPOSABLE_MIGRATIONS=explicitly-authorized, contexto/socket Docker local, rede interna, nome aleatório e tmpfs descartável. A flag foi fornecida somente ao processo filho para a autorização atual, sem editar env do projeto. Não lê .env/DATABASE_URL/SUPABASE_DB_URL, não publica portas nem aceita alvo remoto. Containers/redes criados para os testes foram removidos; nenhum banco local preexistente foi alvo de SQL.

## Pendências e critério de conclusão

1. Avaliar código, evidências PostgreSQL e desenho de titularidade antes de qualquer commit, aplicação remota ou avanço.
2. Obter prova oficial adequada que vincule autorização do merchant ao tenant/store, sem inferência por lista, nome ou ID. Até lá, apenas seleção pendente e lifecycle local; nenhuma conexão ativa legítima pode ser declarada.
3. Validação SQL local concluída; qualquer aplicação no DEV exige revisão/autorização separada, backup e verificações próprias. A execução descartável não é promoção remota.
4. Obter app/merchant/credenciais de teste autorizados e validar os fluxos reais. Depois revisar a remoção do bloqueio de ativação com unicidade ativa preservada e sem sobrescrever histórico.
5. Resolver divergências Events/Order antes de MVP-11.2. Nesta entrega não foram consumidos eventos/pedidos nem alterados valores financeiros.

Git permanece na branch MVP-11, sem commit/push. PR #19 não integrado. Migrations foram executadas **somente nos PostgreSQL descartáveis desta validação**; nenhuma escrita/aplicação remota, deploy, merge ou conexão iFood real. **MVP-11.1 não funcionalmente concluído nem homologado**, pois a associação segura tenant/merchant ainda depende da prova/validação externa descrita acima. Não houve avanço ao MVP-11.2.

Verificação final do GitHub: PR #19 aberto, Draft, merged=false, HEAD remoto `8e6f90661cc50bd22e1fe1f586384ce9aa002295`. HEAD local continua nesse SHA; mudanças MVP-11.0 e MVP-11.1 permanecem juntas no working tree da branch MVP-11, sem descartar arquivos anteriores. Logs desta etapa em `C:/Users/emers/.codex/tmp/mvp11-1-build.log`, `mvp11-1-test.log` e `mvp11-1-migration-gate.json`.

Evidências da rodada PostgreSQL autorizada: `C:/Users/emers/.codex/tmp/mvp11-1-postgres-attempt-1.log`, `mvp11-1-postgres-attempt-2.log` (falha no teste novo) e `mvp11-1-postgres-attempt-3.log` (aprovação completa). Resumo estruturado: `mvp11-1-postgres-result.json`. Regressão atual: `mvp11-1-validation-build.log` e `mvp11-1-validation-test.log`, ambos exit 0. Confirmada ausência de containers/redes remanescentes com o prefixo reservado do teste.

Nesta rodada não foi necessário modificar migration, serviço, controller ou contratos de produção; as alterações foram a ampliação/correção do runner e scripts SQL de teste, comentário da fixture e documentação. SHA-256 da #34 permanece B762082E8C911800E00B1269EE5DEE076526AB22AA09FB5334320B345D2374C4. Histórico e código local da etapa anterior foram preservados integralmente.

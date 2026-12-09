# MVP-21A — PedeHub Gestor Android

Data: 08/12/2026. Branch: `feat/mvp21a-merchant-mobile-android`.
Baseline: `1edf84e253430878032a06184b6407d459ef72d9`, árvore `29cdca132f5fbe427a145e8d36baa478998e2495` (PR #70).
Worktree isolado: `C:\Projetos\Sistema-SaaS-MVP21A`; alterações paralelas no diretório de origem preservadas.

**Estado DEV atual:** migrations 61–63 promovidas; homologação física sem Firebase 25/25 e regressão Firebase 6/6 relatadas aprovadas. Registro e worker FCM ativos e entrega física parcial validada; isolamento entre unidades e recuperação por App Links permanecem pendentes, assim como ativação comercial. Os resultados técnicos históricos estão abaixo e no [registro de evidências](evidence/mvp21a/validation.json); estado atual em [Firebase DEV](MVP21A_FIREBASE_MOUNT_DAC_DEV.md).

## Resultado da entrega local

| Verificação | Resultado |
| --- | --- |
| Instalação frozen-lockfile e build de todo o monorepo | Aprovados, exit 0; build mobile final também aprovado |
| `pnpm.cmd test` | **684 aprovados**, zero falhas: utils 8, contracts 116, permissions 13, mobile 15, Print Agent 10, API 484 e scripts raiz 38 |
| PostgreSQL 17.11 descartável Docker | Evidência preservada de `79387fe`: **61 migrations locais e 79 verificações aprovadas**, incluindo isolamento, grants/RLS, CAS, capability, concorrência web/mobile de impressão, lease e sessão. SQL inalterado nesta rodada residual |
| Playwright mobile | Aprovado com HTTP sintético: owner/cozinha, comum/combo/pizza, refresh 401, resposta perdida, logout offline, impressão simulada, 5 viewports, 3 capturas |
| E2E MVP-17 e helpers MVP-17.2/MVP-17.3 | Evidência preservada de `79387fe`: **aprovado** com API/PostgreSQL reais locais, pedidos 2 e itens atribuídos 2; testes intactos, sem repetição nesta rodada residual |
| Vite, Capacitor sync, Gradle APK e pacote AndroidTest | Aprovados, exit 0; cinco testes de Keystore/backup/deduplicação compilados |
| JVM Android `testDevDebugUnitTest` | Quatro regressões executadas sem emulador: permissão negada, revogada durante notify, falha e deduplicação de exibição |
| Android lint | **0 erros, 17 avisos**; detectores mantidos, somente saída SARIF desativada pelo defeito do reporter |
| Inspeção de APK/manifesto/permissões/assets/assinatura | Aprovada: assets locais, HTTPS, allowlist exata, sem chaves privadas/service_role e sem permissões Bluetooth/localização |
| Android emulado/físico | **Não executado/aprovado**: AVD API 37 permaneceu offline em duas tentativas; sem aparelho disponível |
| Push FCM real, login/recuperação e impressão conectados no Android DEV | Pendentes dos gates externos e de homologação; testes HTTP sintéticos não substituem esses critérios |
| Env/docs e `git diff --check` | Aprovados |

APK: `C:\Projetos\Sistema-SaaS-MVP21A\apps\merchant-mobile\android\app\build\outputs\apk\dev\debug\app-dev-debug.apk`.

- Tamanho: **6.863.540 bytes**; versão **0.1.0-dev**, versionCode **1**; package **com.pedehub.gestor.dev**; minSdk **26**, target **37**.
- SHA-256: `afe3b905e224804ff05d5da9924f7237924f0a26f754452edf70d509d94bf5aa`.
- Assinatura: **Android Debug, RSA 2048, APK Signature Scheme v2**, somente homologação/desenvolvimento. Certificado SHA-256: `d2a8729c9c55b7c004f3912e2b3230b1744d3deb33a9cd48022b27e4ecc6fd8f`.
- Configuração pública DEV fornecida pelo proprietário incluída; **FCM não configurado** (sem google-services.json).
- Migration local SHA-256: `566de777003e33e716148fa2c7f2efed557e8031450eaea1f37add72c0469de7`; hash do arquivo igual ao blob canônico Git. **Não aplicada remotamente**.

Capturas sintéticas: [celular/início](evidence/mvp21a/phone-dashboard.png), [celular/detalhes](evidence/mvp21a/phone-order.png), [tablet/Kanban escuro](evidence/mvp21a/tablet-orders-dark.png). O registro JSON inclui arquivos alterados, dependências/versões, resultados e pendências. Commit/árvore finais, Draft PR e CI são informados no handoff; não há auto-merge.

## Arquitetura

`apps/merchant-mobile` é uma aplicação React/Vite/TypeScript própria, com assets locais empacotados pelo Capacitor Android. Não contém `server.url`, iframe do Merchant Web, SSR, cookies assistidos, Service Worker ou cache persistido de consultas. React Router usa hash routing dentro do pacote. TanStack Query mantém os dados operacionais exclusivamente em memória. Tailwind, Lucide e `Button` de `@saas/ui` preservam os tokens compartilhados. A navegação contém Início, Pedidos, Alertas e Conta; a central de impressão é acessada pela operação.

Reutiliza contratos e funções puras de `@saas/contracts` (transições, ownership, descrições históricas de pizzas e snapshots de combos) e RBAC de `@saas/permissions`. A API/PostgreSQL continuam autoritativos para estoque, preço, financeiro, cancelamento, logística e impressão. Não há catálogo administrativo, módulo financeiro, entregador, Bluetooth ou iOS.

Layout móvel com lista por situação; a partir de 1000 px o gestor apresenta colunas Kanban. Retrato/paisagem, áreas seguras, teclado, alvos de toque de 46 px, foco visível, preferência de movimento reduzido, tema claro/escuro/automático e textos em português. O resumo autorizado para operadores utiliza `GET /orders`; a contagem de ativos é o total do endpoint, enquanto as contagens por etapa identificam a janela consultada. O dashboard completo exige as permissões originais `ORDERS_VIEW` + `STORE_SETTINGS_MANAGE`.

## Contratos HTTP

Base DEV: `https://api2.kigula.dpdns.org/api`. `Authorization: Bearer`, `x-tenant-id`, `x-store-id` e `x-pedehub-client: merchant-mobile`. Sem cookies/credentials de navegador. O header exige sessão vinculada e não concede permissões. Sessões presentes no JWT validado também são verificadas quando o header é omitido: removê-lo não contorna revogação. O contrato legado sem session_id permanece preservado para os clientes anteriores; o mobile nunca o aceita.

Reutilizados:

- `GET /onboarding/user-tenants`, `GET /stores/:storeId` para contexto. A lista do onboarding já contém as lojas; a escolha é validada pela API antes de montar a operação. Papéis como cozinha, sem STORE_VIEW, validam contexto por `GET /orders?limit=1&active=true`, preservando os guards existentes. `GET /tenants/current` e `GET /stores` continuam disponíveis, sem chamadas redundantes obrigatórias.
- `GET /orders`, `GET /orders/:id`, `GET /orders/dashboard`, `PATCH /orders/:id/status`, `PATCH /orders/:id/cancel`, `PATCH /orders/:id/delivery-ownership`.
- `GET /deliveries/drivers`, `POST /deliveries/orders/:id/assign`, `PATCH /deliveries/orders/:id/status` para pedidos com entregador atribuído e permissões correspondentes.
- `GET/PUT /operating-hours/status`, com `expectedVersion` para abertura/fechamento.
- `GET /notifications`, `GET/PUT /notifications/preferences`, `POST /notifications/read-all`, `POST /notifications/:id/read`, `POST /notifications/:id/acknowledge`.
- `GET /printing/jobs`, `POST /printing/orders/:orderId/enqueue`, `POST /printing/jobs/:jobId/retry`, `POST /printing/jobs/:jobId/reprint`. `GET /printing/jobs/:jobId` permanece disponível no backend para expansão do detalhamento.

Novos:

| Rota | Autorização / resposta |
| --- | --- |
| `GET /notifications/native/config` | Auth, tenant, store, ORDERS_VIEW, catalog+orders; flags sem segredos |
| `GET /notifications/native/devices` | Mesmo contexto; apenas metadados dos próprios dispositivos, sem token/hash/capability |
| `POST /notifications/native/devices/reconcile` | Contexto operacional autorizado + capability da instalação; retorna somente geração, inclusive após resposta perdida em troca de conta |
| `POST /notifications/native/devices` | Zod estrito, consentimento literal true, sessão validada, contexto autoritativo e CAS de geração |
| `POST /notifications/native/devices/revoke-current` | JWT validado por getUser; próprio usuário + instalação + capability + geração; funciona mesmo após perda de membership/entitlements |
| `POST /notifications/native/devices/revoke-capability` | Sem JWT: capability de 256 bits + instalação + geração exata, validadas pela RPC; somente revoga e retorna booleano. Limite de 30/min/IP, sem acesso comercial |

Não foi criado PATCH nem DELETE genérico: novo registro com geração esperada altera token/preferências/contexto; a revogação explícita atende o dispositivo atual. A interface não oferece ações que exigem privilégios ausentes; respostas 403 específicas continuam sendo apresentadas como negação da ação, sem expulsar indiscriminadamente o operador.

## Sessão e sincronização

Cliente Supabase JS próprio com PKCE e adapter `PedeHubSecure`; armazenamento AES-256-GCM com chave não exportável do Android Keystore. SharedPreferences recebe somente envelopes cifrados e AAD por nome da entrada. Ausência/falha do Keystore falha fechada. Teste em navegador é habilitado apenas por variável de build e usa Map volátil; não existe fallback para localStorage, IndexedDB ou Preferences em texto simples. O único dado de produto persistido em localStorage é o tema, sem identidade ou PII.

Refresh é single-flight. Cada mudança de sessão/contexto incrementa uma geração, aborta requisições e limpa o QueryClient. Respostas antigas são descartadas mesmo em A→B→A. GET pode repetir uma única vez após 401 com refresh; mutações comerciais nunca são repetidas automaticamente. `expectedStatus`/`nextStatus` são enviados nas transições. Em falha, conflito ou resposta perdida, a interface consulta o estado autoritativo antes de oferecer nova tentativa.

`AuthGuard` verifica `is_web_push_session_active` em todas as requisições marcadas como mobile: sessão do JWT previamente validado, auth.sessions, not_after, banimento/exclusão e refresh tokens revogados, conforme a fundação existente. Rejeita platform_users ativos e mantém `is_operational_user_eligible`, TenantGuard, StoreGuard, PermissionsGuard e EntitlementsGuard. `session_revoked_after` da baseline pertence às identidades consumer/plataforma; elas não são identidades válidas para o aplicativo. Nenhuma membership artificial é criada.

Logout invalida UI/cache/contexto e inicia remoção das credenciais cifradas antes de aguardar qualquer rede. Refresh, limpeza do SDK, login e troca PKCE usam uma fila de autenticação; a tela de login só é liberada depois da limpeza, e falha do vault bloqueia novo login. Listeners usam a sessão atual e respostas antigas são cercadas por geração. A revogação mantém apenas capabilities cifradas da instalação/geração e tentativas ambíguas, nunca JWT/refresh token nem pedidos. Resposta perdida da revogação é idempotente; `revoked=false` continua pendente. A recuperação roda na inicialização, foreground e reconexão, inclusive deslogado. Não há exclusão assíncrona de token Firebase: ela poderia apagar o token de um novo registro. O binding local é desabilitado imediatamente, tem fencing de revisão nativa e bloqueio em memória mesmo diante de falha de escrita; mensagens já aceitas pelo provedor não podem ser recolhidas.

**Ajuste residual do logout online:** antes da limpeza, copia-se somente o access token anterior para uma tentativa isolada `POST /auth/v1/logout?scope=local`, com apikey pública, HTTPS sem redirects, sem cookies e timeout de 5 s. A chamada não consulta nem altera a sessão atual do SDK; pode terminar depois de um novo login sem apagá-lo. `scope=local` encerra somente a sessão representada pelo token, preservando outros aparelhos. A limpeza local continua imediata/offline, e nenhum JWT ou refresh token é persistido para retry. Falha, token expirado ou indisponibilidade não equivalem a confirmação de revogação remota; não há fila de credenciais. JWTs já emitidos têm validade criptográfica até expirar, enquanto a API operacional mantém sua checagem autoritativa de sessão. Referências: [escopos de signOut](https://supabase.com/docs/reference/javascript/auth-signout) e [contrato Auth](https://supabase.github.io/auth/). Os testes desta rodada usam HTTP sintético; nenhuma sessão real do DEV foi encerrada pelo executor.

A última escolha guarda apenas IDs cifrados de usuário/empresa/unidade. A inicialização carrega memberships atuais e valida a unidade pela API antes de restaurá-la. Reescolher a mesma unidade preserva consentimento/binding; troca real revoga a geração anterior e registra a nova. Preferências cifradas pertencem ao usuário: outra conta começa sem consentimento e sem herdar som/vibração. Nenhum nome, telefone, endereço ou pedido é persistido.

Pedidos ativos e alertas usam polling nominal de 5 s apenas em foreground, com backoff até 30 s, cancelamento, reconciliação ao voltar ao foreground e recuperar conectividade. Push invalida consultas e nunca fornece conteúdo comercial. Não há realtime direto em tabelas, WebSocket ou fila offline de mutações.

Recuperação de senha: e-mail Supabase com PKCE e callback exato `https://pedehub.vercel.app/mobile/auth/callback`; o aplicativo rejeita fragmentos, host/path externos e URLs sem authorization code. O verifier permanece cifrado. Abertura confiável do callback exige publicar `/.well-known/assetlinks.json` com package ID e fingerprint da assinatura aprovada, além de cadastrar o redirect no Auth, em gate separado. Não publicar custom-scheme inseguro como substituto. O fluxo conectado de recuperação permanece pendente dessa configuração externa autorizada.

`App.getLaunchUrl()` cobre inicialização a frio e `appUrlOpen` cobre aplicativo aberto. Ambos passam pelo mesmo consumidor de código único, inclusive em StrictMode; código já entregue não é trocado novamente. Exemplos preparados, **não publicados**: [assetlinks DEV](evidence/mvp21a/assetlinks.dev.example.json) e [fallback do callback](evidence/mvp21a/auth-callback.example.html). A publicação requer conferir a assinatura efetiva, servir JSON HTTPS sem redirect em `/.well-known/assetlinks.json`, servir callback com `Referrer-Policy: no-referrer` e `Cache-Control: no-store`, sem analytics/log de query, e cadastrar somente o redirect exato no Supabase Auth. Validar em aparelho: `adb shell pm verify-app-links --re-verify com.pedehub.gestor.dev`, `adb shell pm get-app-links com.pedehub.gestor.dev` e abrir URL de teste com `adb shell am start -W -a android.intent.action.VIEW -d 'https://pedehub.vercel.app/mobile/auth/callback?code=CODIGO_DE_TESTE'`; repetir com app aberto e encerrado. Códigos reais nunca entram em comandos/logs/documentação.

## Migration e transporte FCM

Migration local `supabase/migrations/20261208074811_mvp21a_native_push_devices.sql`, criada com Supabase CLI: adiciona estruturas/RPCs nativas e ajusta a RPC existente `enqueue_print_job` para deduplicar solicitação inicial. Não modifica migrations históricas. Aplicação remota proibida nesta missão; o gate deve revisar também esse efeito na impressão web.

- `native_push_devices`: uma linha por installation_id, hash de capability da instalação, usuário, sessão validada, tenant/loja, FCM token cifrado, hash SHA-256 para unicidade, geração, consentimento ativo, categorias/som/vibração e timestamps.
- `native_push_deliveries`: unicidade `(notification_id,device_id,generation)`, estado, tentativas (máximo 5), TTL, próximo retry, lease_token/lease_until e código de resultado sanitizado.
- `native_push_enqueue_state`: checkpoint transacional de recuperação. A fonte continua sendo `operational_notifications`.

Todas têm RLS, zero grants para PUBLIC/anon/authenticated e acesso exclusivo ao service_role. RPCs privilegiadas usam `search_path=''`, grants exclusivos e validação transacional. Registro serializado evita concorrência entre token/instalações; exige geração/capability corretas antes de substituir contexto. Registro idêntico com geração atual ou replay da tentativa aceita retorna o mesmo registro, preservando generation, bound_at e updated_at; entregas pendentes continuam válidas. Troca efetiva incrementa a geração; logout antigo não revoga registro novo. Tenant e loja têm FK composta. Nenhuma chave de sessão ou JWT é salvo nessas tabelas.

Tokens FCM usam AES-256-GCM, chave dedicada `NATIVE_PUSH_ENCRYPTION_KEY` e AAD por instalação/purpose. Não reutiliza a mesma chave de integrações/financeiro. Rotação da chave exige procedimento coordenado: desabilitar flags, revogar/distribuir novo registro, preservar backup cifrado necessário à recuperação; não trocar a chave silenciosamente sobre registros ativos.

O worker é independente de WebPushService e não é aguardado por criação/transição de pedidos. Recupera notificações dos últimos 15 minutos em lotes de 200, cria deliveries e checkpoint na mesma transação, com `ON CONFLICT DO NOTHING`; falha deixa a notificação recuperável. Claim de 5 usa `FOR UPDATE SKIP LOCKED`, lease de 60 s e fencing. Expiração encerra pendências; backoff exponencial limitado, máximo 5 tentativas. Não existe tópico público/compartilhado entre lojas.

Antes do envio: prepara OAuth, consulta contexto e política `notification-policy.ts`, RBAC/visibilidade, módulos via EntitlementsService e preferências/snooze; gate final SQL revalida sessão/contexto, geração, lease com margem superior ao timeout HTTP e TTL. Endpoint Google HTTPS fixo, TLS padrão estrito, redirects proibidos e timeout de 5 s. Resposta UNREGISTERED invalida somente a geração reclamada. Conclusão tardia não modifica dispositivo novo. Lacuna residual entre última leitura e aceite do provedor é inevitável sem transação distribuída.

FCM HTTP v1 recebe exclusivamente dados opacos (`eventId`, `installationId`, `generation`, `channel`), token de destino no envelope de transporte e TTL de 60 s. Sem nome, telefone, endereço, valor, conteúdo do pedido, tracking token ou JWT. Firebase é usado exclusivamente para Messaging; não há Firebase Auth, Firestore ou Analytics.

O FirebaseMessagingService recebe data-only. Geração e instalação precisam coincidir com binding cifrado antes de exibir. O controlador global `OperationalAlerts` consulta o feed em foreground em qualquer tela, com backoff e pausa no background, mesmo sem Firebase ou flags FCM. A janela inicial ignora histórico; novos eventos geram aviso visual genérico, som sintetizado e vibração conforme consentimento local, preferências/categorias e snooze autoritativos. Conta oferece persistência de som/vibração, volume, categorias, silenciar/retomar e teste de som; políticas de reprodução automática do WebView ainda exigem interação inicial do operador.

Polling e FCM compartilham claim atômico nativo sob DISPLAY_LOCK, com registro cifrado de até 256 IDs autoritativos por contexto usuário/empresa/unidade. O FCM ainda exige geração correspondente; ambos disputam a mesma identidade de evento antes de alertar, evitando som/vibração duplicados. Binding inalterado não cancela NotificationManager nem limpa dedupe. Canais Android combinam som próprio de pedido e vibração; preferências do sistema prevalecem. Revalidação nativa e ciclo de vida reais dependem de homologação em aparelho.

**Ajuste residual de permissão:** FCM verifica permissão global e canal antes do claim. Permissão negada não consome o evento; o sinal genérico ainda invalida o feed autenticado para permitir alerta em foreground. Se notify falhar ou a permissão/canal for revogada durante a postagem, somente o claim adquirido nessa tentativa é liberado no vault, sob o mesmo lock. Uma notificação já exibida/deduplicada permanece consumida. Quatro testes JVM executáveis sem emulador cobrem negação, revogação durante notify, falha de exibição e deduplicação bem-sucedida; teste instrumentado adicional usa o vault real, com execução pendente por ausência de aparelho online. Crash entre claim e notify e mudanças do SO posteriores à checagem continuam sujeitos aos limites at-least-once documentados.

Semântica at-least-once: crash entre persistir dedupe e exibir pode perder um alerta visual (o feed/polling reconcilia), e eventos removidos da janela limitada podem voltar a aparecer se recebidos novamente. Não se promete deduplicação absoluta de alertas já exibidos pelo SO. FCM data-only e alta prioridade estão sujeitos a cotas, bateria/Doze e políticas Google. Não há garantia após force-stop, sem Google Play Services ou bloqueio do sistema. Mudança de token desabilita binding antigo; foreground/reconexão reconcilia token com sessão autenticada e consentimento preexistente, sem novo pedido automático de permissão.

## Impressão

Reutiliza PrintingModule e Print Agent Windows. Enqueue normal usa chave estável por pedido para impedir duplicação por duplo toque/resposta perdida; retry utiliza o job existente; reimpressão intencional exige confirmação e nova chave, preservada durante resposta perdida da mesma intenção. Automação continua exclusivamente no backend e segue configuração da impressora, sem enqueue automático no Android. `PRINTING_VIEW` e `PRINTING_PRINT` preservados. A interface `PrintingGateway` e o adapter `printAgentGateway` permitem transportes futuros; não há bibliotecas/permissões Bluetooth.

A migration ainda local ajusta pontualmente `enqueue_print_job`: advisory lock por tenant/loja/pedido/impressora e reutilização do primeiro trabalho não reimpresso do mesmo documento para solicitação manual inicial, mesmo com chaves diferentes web/mobile. Status falho não cria outra impressão inicial: usar retry; segunda via exige reprint. Triggers automáticos mantêm suas chaves e configurações próprias; eventos configurados distintos (aceite/pronto) continuam legítimos. A presença simultânea de web/mobile não cria um novo trigger. Regressões SQL comprovam concorrência inicial, resposta perdida, trigger automático idempotente e segunda via idempotente. Nenhuma mudança no Print Agent.

Confirmado nesta rodada residual, sem alterar a RPC/migration ou PrintingModule: a busca por trabalho inicial existente exige `p_trigger_source='manual'` e `is_reprint=false`. Os triggers `auto_order_created`, `auto_order_accepted`, `auto_order_ready` e `auto_pos_order` usam chaves próprias por etapa/pedido/impressora; etapas configuradas diferentes podem legitimamente imprimir mais de uma vez. Retry reabre o mesmo job falho; reimpressão intencional cria segunda via com chave de intenção. Os testes existentes foram preservados. As 79 verificações PG 17.11 e o E2E MVP-17 referem-se à revisão anterior `79387fe`, com o mesmo SQL; não foram repetidos nesta rodada sem mudança de banco/backend.

## Build e variáveis

Stack fixada no package.json/lockfile: Capacitor 9.1.1, plugins oficiais da linha 9, Vite 8.4.1, React 19.3.1 (mesma versão da baseline para não duplicar os tipos dos componentes), Router 7.18.7 e Query 5.108.6. **O CLI Capacitor 9 exige Node 24+**; o build Android local utiliza Node 26.13.0 e o workflow Android usa Node 26, mantendo a CI geral em Node 22. Wrapper `gradlew` versionado como executável para Linux. Toolchain gerado pelo Capacitor: Java 21+ (local Android Studio JBR 25), Gradle 9.8.2, AGP 9.4.1, minSdk 26 (Android 8), compile/target 37. Firebase BoM 34.12.0 com Messaging somente. Consultas de compatibilidade: [Capacitor Android](https://capacitorjs.com/docs/android), [migração 9](https://capacitorjs.com/docs/updating/9-0), [FCM recebimento](https://firebase.google.com/docs/cloud-messaging/android/receive-messages), [Supabase refresh](https://supabase.com/docs/reference/javascript/auth-startautorefresh).

Android API 26 requer **WebView atualizado, versão 109+**. Vite transpila para Chrome 109, Capacitor valida a versão e abre uma página local de atualização quando necessário. Não se presume compatibilidade com o WebView de fábrica do Android 8. `AbortSignal.any`, `AbortSignal.timeout` e `crypto.randomUUID` foram substituídos por composição de AbortController com limpeza de timers/listeners e UUID seguro com getRandomValues. Testes removem as APIs modernas para verificar as alternativas. Barras nativas acompanham claro/escuro/automático sem plugin adicional. Cabeçalho não se sobrepõe em páginas longas e ações do pedido ficam antes dos itens.

| Variável | Escopo e valor seguro |
| --- | --- |
| `VITE_API_URL` | Pública, `https://api2.kigula.dpdns.org/api` |
| `VITE_SUPABASE_URL` | Pública, `https://supabase-dev.kigula.dpdns.org` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Pública, publishable/anon; nunca service_role |
| `VITE_APP_ENV` | `dev` ou `production`, precisa coincidir com flavor e endpoints |
| `VITE_MOBILE_BROWSER_TEST` | false distribuído; true somente no harness em navegador com storage em memória |
| `NATIVE_PUSH_ENABLED` | Backend, false padrão |
| `NATIVE_PUSH_WORKER_ENABLED` | Backend, false padrão e independente |
| `NATIVE_PUSH_ENCRYPTION_KEY` | Backend, segredo AES 32 bytes/64 hex, dedicado |
| `NATIVE_PUSH_FCM_CREDENTIALS_FILE` | Backend, caminho para JSON privado de service account montado read-only |

A chave pública DEV foi inicialmente localizada no Merchant Web público. A configuração final utiliza a chave pública fornecida explicitamente pelo proprietário nesta missão, apenas em `.env.local` ignorado. Nenhum valor de chave aparece neste documento; nenhuma configuração remota foi alterada.

Configuração DEV/PROD por flavors: `com.pedehub.gestor.dev` / `com.pedehub.gestor`. Versão 0.1.0 (`-dev` no flavor DEV). Debug usa assinatura Android de desenvolvimento local, sem keystore/senha no Git. Fingerprint e SHA do artefato efetivamente produzido devem ser conferidos no relatório; assinatura debug não constitui distribuição comercial. PROD exige keystore próprio externo ao Git e configuração autorizada. Build helper recusa PROD para impedir uso acidental dos endpoints DEV.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd --filter @saas/merchant-mobile... run build
pnpm.cmd --filter @saas/merchant-mobile android:build
# Saída: apps/merchant-mobile/android/app/build/outputs/apk/dev/debug/app-dev-debug.apk
adb install -r apps/merchant-mobile/android/app/build/outputs/apk/dev/debug/app-dev-debug.apk
```

Linux/CI: build Vite, `pnpm --filter @saas/merchant-mobile exec cap sync android`, em `android/`: `./gradlew assembleDevDebug lintDevDebug`. Não exige credenciais privadas Firebase. Sem google-services.json, o núcleo abre normalmente e a ativação push informa indisponibilidade. O arquivo real deve corresponder ao package ID/flavor, permanecer ignorado pelo Git e ser disponibilizado apenas após autorização de configuração Firebase.

## Threat model e limites

| Ameaça | Controle / limite |
| --- | --- |
| Extração de token por backup/Preferences | Keystore AES-GCM, AAD, backup/transferência desativados; dispositivo comprometido/root está fora da garantia |
| XSS / navegação externa | CSP sem script inline, sem eval/objetos/frames; navegação local Capacitor, sem allowNavigation remoto; HTTPS obrigatório |
| BOLA / troca de unidade | Guards canônicos, validação transacional, FK composta, generation CAS e resposta tardia descartada |
| Push para conta/contexto antigo | Sessão e política antes de envio, binding local, geração e capability de revogação com fencing; mensagens já aceitas pelo provedor não são recolhíveis |
| Duplicate business mutation | Sem retry automático; CAS comercial existente, reconciliação; impressão idempotente |
| Lease expirado / worker concorrente | SKIP LOCKED, lease token, geração e conclusão fenced; testes SQL de concorrência |
| Segredo em APK | Somente publishable/anon pública; credenciais privadas Google exclusivamente no servidor |
| Observação de dados no seletor de apps | FLAG_SECURE no Android; limita screenshots externos do SO por privacidade |

## Validação e evidências

Scripts novos: `scripts/mvp21a-native-push-pg-test.cjs`, `scripts/mvp21a-mobile-e2e.cjs` e `scripts/mvp21a-inspect-apk.cjs`. Testes do cliente em `src/runtime.test.ts`; API/cripto/provedor simulado em `apps/api/src/mvp21a-native-push.test.ts`. CI existente inclui mobile, ambiente documentado, SQL e browser; o lint Android mantém todos os detectores e relatórios HTML/XML/texto, desabilitando apenas a saída SARIF porque `SarifReporter.computeContext` do AGP 9.4.1 lança ArrayIndexOutOfBoundsException no Windows; workflow Android separado compila/linta APK DEV sem credenciais Firebase.

O E2E mobile utiliza fixtures HTTP sintéticas, não é homologação de integração externa. Capturas em `docs/evidence/mvp21a`. Exercita proprietário/cozinha, 401 com refresh, resposta perdida sem retry de mutação, logout offline, detalhes comum/combo/pizza, impressão simulada e cinco viewports. O E2E MVP-17 preserva API/PostgreSQL reais locais e todas as assertions; seis seletores incompatíveis (quatro de produtos e dois de configuração de pizzas nos helpers) foram corrigidos em commit separado para role menuitem com portal.

Regressões da revisão: mesmo contexto preserva preferências; conta diferente não herda consentimento; alerta global funciona fora da tela Alertas sem Firebase e sem replay histórico; formulário de cancelamento já aberto fica bloqueado offline; sessão inválida após novo login usa a referência atual; falha simulada no vault impede outro login. A recuperação de revogação foi exercitada deslogada com fila offline, `revoked=false`, resposta perdida e replay aceito, sem Authorization/JWT. Impressão inicial, retry e segunda via foram testados com respostas perdidas; SQL cobre concorrência real web/mobile. A suíte de autenticação inclui sessões web legítimas, legado sem session_id, bloqueio mobile sem sessão e PlatformAuthGuard independente. Testes de PKCE frio/aberto são do consumidor de callbacks, sem publicação ou validação real do domínio Android.

Testes instrumentados de `SecureVaultTest.java`: criptografia/recuperação do vault, AAD, backup desativado, claim compartilhado entre polling/FCM e permissão negada sem consumir o evento cifrado. Os cinco testes foram compilados (`assembleDevDebugAndroidTest`); execução pendente. `adb devices -l` não encontrou aparelho/emulador online; não foram repetidos os dois boots anteriormente comprovados offline. Os quatro testes puros de `NotificationDisplayTest.java` executam na JVM (`testDevDebugUnitTest`), também incluídos no workflow Android, sem substituir a homologação do Android/FCM real. Para os instrumentados: `./gradlew connectedDevDebugAndroidTest`.

O HEAD revisado `79387fe` tem [CI Android aprovada](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/48139373463) e [CI geral anterior com falha](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/48139362414) no passo MVP-16D GoTrue/Mailpit/PostgREST/API/BFF, fase `anonymization`, com assertion e HTTP 404 no portal do consumidor. Esse fluxo não foi alterado nesta rodada residual. Os resultados da CI do novo commit ficam no handoff/PR; não presumir CI verde nem autorização de integração.

Checklist externo pendente, até evidência explícita:

- Instalação física, cold start, login/refresh/revogação, teclado, retrato/paisagem e telas em tablet real.
- Publicação de App Links/redirect PKCE e recuperação conectada.
- Configuração Firebase autorizada por ambiente, registro/rotação FCM e envio real; foreground/background/processo encerrado, canais, som e vibração.
- Troca de conta e loja com notificações em trânsito, logout offline, perda de membership e Google Play Services ausente.
- Pedido comum, combo e pizza reais no detalhe Android e acompanhamento da fila existente, sem repetir indevidamente a homologação POS-58 já aprovada.

## Publicação e rollback

Gates separados: (1) revisão e CI verde para merge; (2) backup lógico com restauração testada, migration-gate e autorização da migration exata no Self-Hosted DEV; (3) variáveis/build/CORS e deploy API autorizado; (4) configuração Firebase/FCM e autorização de ativação. A publicação não é executada por esta missão. Nenhuma flag financeira é alterada.

Ordem recomendada: manter ambas flags nativas false; backup/gate/migration autorizada; publicar API; incluir somente origem `https://localhost` na allowlist CORS e header mobile (sem wildcard) após aprovação; provisionar Firebase dedicado ao ambiente e credentials JSON privado servidor; distribuir APK assinado com configuração pública correta; homologar login/contexto/polling/impressão; App Links/recuperação; habilitar registro e depois worker em autorização específica, com teste de isolamento por loja. Web Push e financeiro permanecem independentes.

Rollback: desabilitar ambas flags nativas, desabilitar binding no app, revogar instalações e tokens, voltar API/APK conhecidos. Manter migration aditiva sem DROP em produção; não apagar fila/dados nem reescrever histórico. Restauração de backup somente em gate separado. Notificações já aceitas podem chegar durante TTL; o payload é genérico e o binding controla exibição.

O ajuste de `enqueue_print_job` não depende das flags FCM. Antes de eventual aplicação remota, o backup deve incluir a definição anterior dessa função. Se for necessário desfazer a semântica de solicitação inicial, restaurar a definição anterior em migration compensatória revisada/autorizada, preservando jobs e auditoria; desligar FCM ou voltar somente a API não desfaz essa RPC.

## Encerramento coordenado — estado e gates

APK Firebase DEV e API de registro nativo estão disponíveis; homologação física 25/25 e regressão Firebase 6/6 foram relatadas como aprovadas pelo proprietário. O proprietário também relatou sucesso no roteiro de registro, com verificação sanitizada adicional de revogação ainda pendente. O worker permanece desligado, sem entrega FCM homologada. App Links e recuperação de senha estão preparados para revisão, não publicados ou homologados. Pré-PROD: substituir exceção DAC por mount read-only ou Docker Secrets e distribuir APK com assinatura apropriada. Não iniciar MVP-21B como parte deste incremento.

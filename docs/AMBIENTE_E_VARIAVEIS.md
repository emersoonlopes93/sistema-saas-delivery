# INVENTÁRIO DE VARIÁVEIS DE AMBIENTE — PEDEHUB

> **28/12/2026 — Hotfix de Estabilização Operacional e UX (`fix/merchant-mobile-storefront-stability`):** revisados os arquivos `.env.example` do escopo (incluindo `VITE_DELIVERY_MAP_PROVIDER_APPROVED` e `VITE_DELIVERY_MAP_STYLE_URL` em `apps/merchant-mobile/.env.example`) e consolidada a matriz DEV vs PROD de notificações nativas, Firebase, API/Supabase, serviços postais/geográficos e compilação Android (ver seção 6). Nenhuma variável remota foi alterada e nenhuma nova variável de runtime foi criada.

> **21/12/2026 — INFRA-PROD.2 (candidata):** `PEDEHUB_CANONICAL_DOMAINS_ENABLED` (server-only em `apps/merchant-web`, default `false`, atua apenas quando `VERCEL_ENV` é `production`, variável de sistema Vercel) permite ativação coordenada da separação `pedehub.com`/`app.pedehub.com`. [Matriz de Production/Preview, configuração e rollback](INFRA_PROD_2_DOMINIOS.md). Nenhuma variável remota foi alterada.

> **MVP-16D.2 — evidência DEV:** o fechamento documental registra `STOREFRONT_BRANDING_STORAGE_ORIGIN` configurada para a origem HTTPS do Supabase Self-Hosted DEV no Storefront. A publicação e a homologação relatadas constam em [MVP16D2_PWA_WHITE_LABEL.md](MVP16D2_PWA_WHITE_LABEL.md); nenhuma configuração remota foi alterada nesta revisão.

> **09/12/2026 — estado DEV mais recente:** `NATIVE_PUSH_ENABLED=true` e `NATIVE_PUSH_WORKER_ENABLED=true` durante homologação sintética. Credencial montada via bind RW com proteção DAC aceita apenas no DEV; mount read-only ou Docker Secrets é requisito pré-PROD. As flags abaixo descrevem defaults ou estados históricos. [Evidências](MVP21A_FIREBASE_MOUNT_DAC_DEV.md).

> **18/12/2026 — MVP-20 + MVP-22 (Entregador Web):** nova variável pública `NEXT_PUBLIC_DRIVER_APP_URL` (merchant-web; origem HTTPS do app do entregador, ex.: `https://pedehub-entregador.vercel.app`; opcional, sem tokens). No projeto Vercel do `apps/driver-mobile`: `VITE_APP_ENV`, `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (publishable/anon) e opcionais `VITE_DELIVERY_MAP_PROVIDER_APPROVED` / `VITE_DELIVERY_MAP_STYLE_URL`. No backend (`apps/api`): `GEOAPIFY_ROUTING_ENABLED=false` (opcional, somente com `GEOAPIFY_API_KEY` configurada). A origem web do entregador exige inclusão autorizada em `CORS_ORIGINS` (sem wildcard). Nada foi alterado remotamente. Ver [relatório](MVP20_MVP22_LOGISTICA_ENTREGADOR.md).

> **08/12/2026 — MVP-21A:** cliente Android usa variáveis públicas `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_ENV`, `VITE_STOREFRONT_URL` (URL base pública do cardápio digital para compartilhamento e QR Code no MVP-21B) e `VITE_MERCHANT_WEB_URL` (origem HTTPS confiável do Merchant Web para atalhos complementares do MVP-21C); `VITE_MOBILE_BROWSER_TEST` = false em APKs (true somente harness volátil no navegador). Backend: `NATIVE_PUSH_ENABLED` = false, `NATIVE_PUSH_WORKER_ENABLED` = false, `NATIVE_PUSH_ENCRYPTION_KEY` (segredo AES dedicado, 64 hex), `NATIVE_PUSH_FCM_CREDENTIALS_FILE` (JSON privado read-only, somente servidor). Origem nativa exata `https://localhost` requer inclusão autorizada em `CORS_ORIGINS`, sem wildcard. `JAVA_HOME` e `ANDROID_HOME` são caminhos de toolchain local/CI. CLI Capacitor 9 exige Node 24+; o workflow Android usa Node 26, preservando Node 22 na CI geral. Nenhum ambiente remoto alterado. [Build, Firebase e gates](MVP21A_MERCHANT_MOBILE_ANDROID.md).

> **09/12/2026 — DEV:** migrations 61–63 promovidas; flags nativas ausentes e efetivamente false. Firebase e App Links permanecem pendentes de gate; o caminho de credencial FCM é absoluto no container e a montagem deve ser read-only. [Requisitos para homologação](MVP21A_FECHAMENTO_DEV_HOMOLOGACAO.md).

> **Correções da revisão #71:** nenhuma variável nova. O alerta global foreground funciona com ambas flags FCM desligadas e sem Firebase, após consentimento local do usuário. Android mínimo API 26 requer Android System WebView/Chrome 109+. Exemplos de assetlinks DEV e callback estão em `docs/evidence/mvp21a/`, sem publicação; conferir certificado do APK antes de qualquer configuração externa autorizada. Revogação por capability funciona sem JWT e não depende da ativação das flags de envio.

> **06/12/2026 — MVP-17.2:** nenhuma variável de runtime, segredo ou flag financeira nova; configurações remotas preservadas. Pizzas dependem da migration local e de publicação coordenada autorizada no Self-Hosted DEV oficial. Cloud permanece para recuperação. `PIZZA_PARALLEL_PRINT_MIGRATION` e `PIZZA_PRINT_BEFORE` são entradas opcionais exclusivas do teste descartável `scripts/mvp17-2-pizza-pg-test.cjs`, sem uso nos serviços. [Estado e gates](MVP17_2_PIZZAS_FRACIONADAS.md).

> **06/12/2026 — INFRA-DEV-01 concluída e Self-Hosted oficial DEV:** PR #63 squash integrada em `56eb61d`, árvore equivalente ao HEAD aprovado e CI pós-merge [47669103241](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47669103241) aprovada. API e três frontends publicados nesse commit; nova sessão/refresh/logout, MFA, catálogo/imagens/cardápio, pedidos/PDV/KDS/admin aprovados. 984 pedidos preservados; backup R2 verificado e monitor saudável. Cloud preservado para recuperação, sem uso operacional pelos serviços oficiais. Runtime production/dev, pins/guard estritos, Pix sandbox e checkout/workers desligados. Sem ativar manutenção/inbox/fence. Main incorporada à mesma Draft PR #64; performance ainda não integrada nem publicada, CI do resultado vinculada à PR para revisão. [Relatório efetivo](INFRA_DEV_01_FECHAMENTO_DEV.md). Este estado substitui as pendências históricas de publicação/fence/integração da #63 abaixo.


> **05/12/2026 — MVP-17.1.2:** configuração preparada da API: `NODE_ENV=production`, `APP_ENV=dev`, preservando o pin/guard do Supabase e as flags financeiras existentes. Exige allowlist explícita `CORS_ORIGINS`; HSTS, trust proxy e logs de produção precisam ser verificados no gate de publicação. Nenhuma variável remota foi alterada. O conector Dokploy confirmou Dockerfile/limites configurados, mas não expôs o ambiente efetivo do container. Cache administrativo novo é somente em memória, sem nova variável pública. Ver [diagnóstico e runbook](MVP17D1_2_PERFORMANCE.md).

> **06/12/2026 — decisão vigente: finalização simplificada DEV.** O proprietário dispensou fence absoluto, intervenção administrativa Cloud e ativação obrigatória de manutenção/inbox neste DEV. API oficial e Storefront usam Self-Hosted; Merchant/Admin publicados ainda usam Auth Cloud. Consolidação autorizada concluída: 984 pedidos no destino, mantendo os 974 anteriores e importando 10 da origem com vínculos; seis números internos importados ajustados, sem sobrescrita. Novo checkpoint cifrado verificado no R2. Financeiro sandbox/checkout e workers desligados. Revisão/integração #63, publicação coordenada e CI da #64 sobre a main resultante continuam etapas distintas. [Estado efetivo, evidências e plano](INFRA_DEV_01_FECHAMENTO_DEV.md). **Esta decisão substitui os NO-GO/requisitos de janela estrita e declarações de ausência de escritas nos registros históricos abaixo; os controles continuam disponíveis para uso futuro e desligados por padrão.**


`MAINTENANCE_MODE=false` preserva as rotas atuais. `true` exige `APP_ENV=dev`, Pix sandbox e todas as flags de checkout/workers financeiros, polling, ledger e web push explicitamente `false`. O backend retorna 503 para todas as rotas exceto GET health/live/ready, inclusive GETs com possíveis efeitos externos. Não ativar no ambiente oficial antes de disponibilizar captura durável dos webhooks e proteção de rede; o middleware não é uma barreira de escrita direta no Supabase nem uma fila de eventos.

> **06/12/2026 — INFRA-DEV-01:** ensaio isolado com `NODE_ENV=production`, `APP_ENV=dev`, `ONLINE_PIX_ENVIRONMENT=sandbox` e checkout/integrações financeiras desativados; configuração de promoção requer verificação dos caminhos de saída e autorização da janela. Pix real no Self-Hosted exige homologação e autorização específicas. [Relatório](INFRA_DEV_01_SELF_HOSTED.md).

> **05/12/2026 — preparação INFRA-DEV-01 concluída:** `SUPABASE_HOSTING=self-hosted` exige `EXPECTED_SUPABASE_URL` com origem HTTPS exata e `EXPECTED_SUPABASE_PROJECT_REF` vazio. Defaults Cloud preservados; variáveis das aplicações em uso **não foram alteradas**. Somente Auth do destino recebeu SMTP existente/redirects autorizados, persistidos no Compose criptografado. Backup diário reutiliza o R2 existente com credenciais em memória, sem novas variáveis de produto. Três frontends locais/API isolada validados com as novas chaves; chave administrativa nunca vai ao navegador. Base pública HTTPS preservada mesmo havendo conectividade interna. Chaves de criptografia da API exigem promoção coordenada/escrow. Flags remotas existentes permanecem intactas; valores seguros do teste isolado não são uma instrução para alterá-las. [Matriz de promoção e evidências](INFRA_DEV_01_SELF_HOSTED.md), [procedimento](INFRA_DEV_01_RECOVERY.md).

> **Última atualização documental:** 22/11/2026 (`main@785ac3a5` + ativação controlada do painel MVP-13C na Vercel)
> **Regra permanente de desenvolvimento:** toda funcionalidade nova ou modificada deve manter os arquivos `.env.example` do serviço correspondente e `docs/AMBIENTE_E_VARIAVEIS.md` sincronizados com o código (novas variáveis, renomeações ou remoções). Use `node scripts/check-env-docs.cjs` para validar consistência automaticamente.
> **Regra de segurança:** nunca colocar segredos em variáveis `NEXT_PUBLIC_*`, nunca commitar arquivos `.env` reais e nunca habilitar flags de integração/pagamento sem homologação prévia.

---

## 1. Backend (`apps/api`) — Obrigatórias por Ambiente e Módulo

| Variável | Módulo / Escopo | Obrigatória | Tipo | Observações |
| --- | --- | --- | --- | --- |
| `MAINTENANCE_MODE` | Manutenção DEV | Não (false) | Boolean | Bloqueia rotas exceto health; exige workers explicitamente desligados. Captura durável e isolamento de rede são gates separados antes de ativação remota. |
| `EXTERNAL_OPERATIONS_BLOCKED` | Integrações externas DEV | Não (false) | Boolean | Obrigatória true em manutenção; manter true depois para bloquear OAuth, pagamentos, webhooks e integrações até autorização específica. Exige runtime/flags seguros e política de saída. |
| `PEDEHUB_EGRESS_POLICY_FILE` | Saída da API | Obrigatória em manutenção | Arquivo privado | JSON montado somente leitura com destinos host/IP/porta autorizados. O entrypoint carrega a restrição de sockets antes do bootstrap. Manter durante o período sem autorização financeira, mesmo fora de manutenção. |
| `NODE_ENV` | Global (`apps/api`) | Sim (`development` / `production`) | Config | Controla modo de erro, CORS e endurecimentos de produção |
| `APP_ENV` | Global (`apps/api`) | Recomendada | Config | Usada em conjunto com `NODE_ENV` para detectar produção |
| `PORT` | HTTP NestJS | Não (padrão `3001`) | Config | Porta de escuta da API |
| `apps/api` | `GEOAPIFY_API_KEY` | Não | Chave privada do Geoapify para geocodificação/roteamento viário (nunca em `NEXT_PUBLIC_*` ou `VITE_*`) |
| `apps/api` | `GEOAPIFY_ROUTING_ENABLED` | Não (`false` padrão) | Habilita cálculo viário de rota/distância no app do entregador somente quando `GEOAPIFY_API_KEY` estiver configurada |
| `apps/api` | `CORS_ORIGINS` | **Sim em produção** | Config | Lista separada por vírgula de origens permitidas |
| `API_PUBLIC_URL` (`PUBLIC_API_URL` legado) | Integrações / Callbacks | Recomendada em produção | Config | URL pública base da API |
| `API_URL` / `MERCHANT_WEB_URL` / `STOREFRONT_URL` | Raiz / `apps/api` | Recomendada em dev | Config | URLs base da API, painel e vitrine (incluindo validação de origem de recuperação de senha do consumidor em `apps/api`) |
| `SUPABASE_URL` | Core Supabase | **Sim** | Config | URL do projeto Supabase |
| `SUPABASE_HOSTING` | Environment guard | Não (`cloud` padrão) | Config | `cloud` ou `self-hosted`; Self-Hosted exige pin HTTPS e não aceita project ref Cloud |
| `EXPECTED_SUPABASE_URL` | Environment guard | **Sim em Self-Hosted** | Config | Origem HTTPS exata, sem credenciais, path, query ou fragmento; deve coincidir com `SUPABASE_URL` |
| `SUPABASE_PUBLISHABLE_KEY` (`SUPABASE_ANON_KEY` legado) | Core Supabase | **Sim** | Chave pública | Validação JWT / cliente público |
| `SUPABASE_SECRET_KEY` (`SUPABASE_SERVICE_ROLE_KEY` legado) | Core Supabase | **Sim** | **Segredo** | Acesso administrativo (`service_role`), exclusivo do backend |

### 1.1 Equipe, Convites e SMTP (`P3A` — `TeamMailerService`)

| Variável | Obrigatória | Tipo | Observações |
| --- | --- | --- | --- |
| `TEAM_INVITE_BASE_URL` (`NEXT_PUBLIC_MERCHANT_URL` fallback) | Sim em produção (`https://`) | Config | Base do link `/invite?token=...`; padrão local `http://localhost:3000` |
| `SMTP_HOST` | **Sim para enviar convites** | Config | Sem ela, envio falha com `503` e o convite é revertido |
| `SMTP_PORT` | Não (padrão `587` ou `1025` em dev) | Config | Inteiro `1..65535`; porta `465` ativa TLS direto |
| `SMTP_SECURE` | Não (`false` padrão, `true` p/ `465`) | Config | `true` = TLS direto; `false` = exige `STARTTLS` quando houver auth/produção |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | Não (`true` padrão) | Config | Nunca usar `false` em produção |
| `SMTP_FROM` | **Sim em produção** | Config | Endereço de remetente válido (em produção não aceita `.invalid`) |
| `SMTP_USER` / `SMTP_PASS` | Sim em provedores autenticados | **Segredo** (`PASS`) | Devem ser informados em par; autenticação só ocorre sobre TLS/STARTTLS |

### 1.2 Geocodificação, Roteamento e Mapa-base (`03C.5B` + `MVP-20B/22B`)

| Variável | Obrigatória | Tipo | Observações |
| --- | --- | --- | --- |
| `GEOAPIFY_API_KEY` | Somente com geocodificação ou roteamento ativos | **Segredo** | Chave privada usada apenas em `apps/api`; nunca publicar em `NEXT_PUBLIC_*` ou `VITE_*` |
| `GEOAPIFY_ROUTING_ENABLED` | Não (`false` padrão) | Feature flag | Ativa `/v1/routing` em `DeliveryRoutingProvider`; depende de `GEOAPIFY_API_KEY` |
| `GEOAPIFY_BASE_URL` | Não (padrão `https://api.geoapify.com`) | Config | Endpoint Geoapify HTTPS |
| `GEOAPIFY_TIMEOUT_MS` | Não (padrão `3500`) | Config | Timeout em ms |
| `GEOAPIFY_CACHE_TTL_MS` | Não (padrão `300000`) | Config | TTL do cache em memória |
| `GEOAPIFY_STORE_RATE_LIMIT_PER_MINUTE` | Não (padrão `60` / `30` rota) | Config | Limite por loja |

> **Mapa-base no navegador/APK (`MapLibre`):** para habilitar mapa-base real com Geoapify Maps API no `merchant-web` (`NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED=true`, `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL`) e no `driver-mobile` (`VITE_DELIVERY_MAP_PROVIDER_APPROVED=true`, `VITE_DELIVERY_MAP_STYLE_URL`), utilize uma **chave cliente separada** com restrição por domínio/HTTP referrer no painel Geoapify na URL de `style.json` HTTPS e mantenha a atribuição exigida pelo provedor; nunca reutilize a chave privada irrestrita do servidor. Sem provedor aprovado, o mapa exibe fallback seguro com marcadores/GPS quando autorizados e atalhos para Google Maps/Waze.

### 1.3 Hub de Integrações e 99Food (`MVP-10` — flags desligadas por padrão)

| Variável | Obrigatória | Tipo | Observações |
| --- | --- | --- | --- |
| `INTEGRATIONS_ENCRYPTION_KEY` | **Sim se usar integrações** | **Segredo** | Chave AES-256-GCM (32 bytes hex/base64) |
| `INTEGRATIONS_ENCRYPTION_PREVIOUS_KEYS` | Não | **Segredo** | Rotação de chaves |
| `INTEGRATIONS_WORKER_ENABLED` | Não (`false` padrão) | Feature flag | Worker em background desligado por padrão |
| `INTEGRATIONS_SYNC_INTERVAL_MS` | Não (`60000` padrão) | Config | Intervalo do worker |
| `NINE9FOOD_POLLING_ENABLED` | Não (`false` padrão) | Feature flag | Polling 99Food desligado até homologação |
| `NINE9FOOD_COURIER_ARRIVAL_ENABLED` | Não (`false` padrão) | Feature flag | Alerta de chegada de entregador |
| `NINE9FOOD_API_BASE_URL` / `NINE9FOOD_AUTHORIZATION_API_BASE_URL` | Não (padrão oficial) | Config | URLs base 99Food |
| `NINE9FOOD_SANDBOX_BASE_URL` / `NINE9FOOD_AUTHORIZATION_SANDBOX_BASE_URL` / `NINE9FOOD_OPENPLATFORM_BASE_URL` | Somente em sandbox | Config | Sem sandbox URL, chamadas sandbox em `live_api` são bloqueadas |
| `NINE9FOOD_APP_ID` / `NINE9FOOD_CLIENT_ID` / `NINE9FOOD_CLIENT_SECRET` | Somente se 99Food ativo | **Segredo** (`CLIENT_SECRET`) | Também aceita aliases legados `MARKETPLACE_99FOOD_APP_ID`, `MARKETPLACE_99FOOD_CLIENT_SECRET`, `MARKETPLACE_99FOOD_API_BASE_URL`, `MARKETPLACE_99FOOD_AUTHORIZATION_API_BASE_URL` |

### 1.4 Pagamentos Online Pix / Mercado Pago (`MVP-13B` — flags desligadas por padrão)

| Variável | Obrigatória | Tipo | Observações |
| --- | --- | --- | --- |
| `PAYMENTS_ENCRYPTION_KEY` | **Sim se usar Pix online** | **Segredo** | AES-256-GCM; faz fallback para `INTEGRATIONS_ENCRYPTION_KEY` se ausente |
| `PAYMENTS_ENCRYPTION_KEY_ID` | Não (padrão `v1`) | Config | Identificador da chave ativa |
| `PAYMENTS_ENCRYPTION_PREVIOUS_KEYS` | Não | **Segredo** | Rotação de chaves de tokens OAuth |
| `MERCADO_PAGO_CLIENT_ID` | Somente com Mercado Pago ativo | Config/OAuth | App ID Mercado Pago |
| `MERCADO_PAGO_CLIENT_SECRET` | Somente com Mercado Pago ativo | **Segredo** | Client Secret OAuth |
| `MERCADO_PAGO_REDIRECT_URI` | Somente com Mercado Pago ativo | Config | URI de callback OAuth cadastrada |
| `MERCADO_PAGO_WEBHOOK_SECRET` | Somente com webhooks ativos | **Segredo** | Assinatura HMAC-SHA256 `x-signature` |
| `MERCADO_PAGO_API_BASE_URL` / `MERCADO_PAGO_AUTH_BASE_URL` | Não (padrões oficiais) | Config | Endpoints API/Auth Mercado Pago |
| `PIX_WEBHOOK_RECOVERY_LIMIT` | Não (`50` padrão) | Config | Lote do runner de recuperação `pix-webhook-recovery.runner.ts` |
| `ONLINE_PIX_CHECKOUT_ENABLED` | Não (`false` padrão) | Feature flag | Libera a ativação no painel da loja e novas cobranças nas rotas pública e autenticada. A loja precisa ter conta verificada e Pix online ativo |
| `ONLINE_PIX_ENVIRONMENT` | Sim para habilitar o Pix online | Config | Seleciona o ambiente da conta Mercado Pago, `production` ou `sandbox`. Ausente ou inválido, o Pix online fica indisponível |
| `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED` | Não (`false` padrão) | Feature flag | Habilita solicitação oficial e worker durável de geração, consulta, download e conciliação. Desligada, preserva tarefas e bloqueia chamadas externas novas. Exige migration #49; até 31 dias, 5 MB, 10.000 linhas e 12 tentativas automáticas. Importação manual permanece em quarentena. Ver `H6_CONCILIACAO_OPERACAO.md` |
| `MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED` | Não (`false` padrão) | Feature flag backend DEV/H5 | `true` habilita split experimental nas lojas com Pix online ativo e conta autorizada, sem limitar comprador, loja, valor ou quantidade. Não verifica a capacidade nativa nem autoriza recebível. |

Para Pix no cardápio, configure a integração Mercado Pago com **Checkout API (Checkout Transparente)** e **Payments API**. Para a homologação de split 1:1 com OAuth dos lojistas, selecione o modelo **Marketplace**. Em caso de troca de aplicação, configure a URL de retorno e o webhook na nova aplicação e vincule novamente a conta da loja via OAuth com as credenciais correspondentes. [Configuração do Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/create-configuration) · [Dados da integração](https://www.mercadopago.com.br/developers/pt/docs/your-integrations/application-details)

O endpoint de notificação do Pix é `https://api2.kigula.dpdns.org/api/public/payments/webhooks/mercado-pago`. Para o fluxo via Payments API, configurar e simular o tópico **Pagamentos (`payment`)**. O endpoint valida a assinatura e responde explicitamente `ignored` a tópicos de outras integrações. Uma simulação `order.processed` com `data.type=point` e cartão valida apenas a entrega desse evento.

### 1.5 Guardas de Teste / Harness (nunca habilitar em produção)

- `ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH` (`false` obrigatório em produção)
- `ASSISTED_CATALOG_EDIT_ENABLED` (`false` padrão; habilita abertura de sessão e mutações consentidas de catálogo no MVP-15B.3-C somente após rollout coordenado)
- `ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS` (opcional; lista CSV de UUIDs de tenants autorizados para ativação restrita por estabelecimento quando `ASSISTED_CATALOG_EDIT_ENABLED=true`)
- `GEO_HARNESS_DETERMINISTIC_GEOCODER`, `GEO_HARNESS_GEOCODER_OFFLINE`, `MVP13B_TEST_HOOKS`, `MVP13B_TEST_HOOK_DIR`, `MVP13B_TEST_HOOK_NONCE`, `MVP13B_TEST_HOOK_POINT`

---

## 2. Frontends (`apps/merchant-web` e `apps/storefront`) — Somente Variáveis Públicas

| App | Variável | Obrigatória | Observações |
| --- | --- | --- | --- |
| `merchant-web` | `NEXT_PUBLIC_SUPABASE_URL` | **Sim** | URL pública Supabase |
| `merchant-web` | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`NEXT_PUBLIC_SUPABASE_ANON_KEY` legado) | **Sim** | Chave pública (nunca `secret`/`service_role`) |
| `merchant-web` | `NEXT_PUBLIC_API_URL` | **Sim** | Base da API (ex.: `http://localhost:3001/api`) |
| `merchant-web` | `NEXT_PUBLIC_STOREFRONT_URL` | Recomendada | URL pública da vitrine |
| `merchant-web` | `NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED` / `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL` | Não (`false` padrão) | Estilo de mapa público (nunca colocar API key privada) |
| `merchant-web` | `NEXT_PUBLIC_DRIVER_APP_URL` | Não | Origem HTTPS oficial do app web do entregador; contas somente entregador são direcionadas a ela (sem tokens/parâmetros) |
| `driver-mobile` | `VITE_DELIVERY_MAP_PROVIDER_APPROVED` / `VITE_DELIVERY_MAP_STYLE_URL` | Não (`false` padrão) | Provedor e estilo MapLibre públicos aprovados para o mapa operacional do entregador |
| `merchant-web` | `NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED` | Não (`false` padrão no código/`.env.example`) | **Vercel `sistema-saas-delivery` Production: `true` desde o deployment `dpl_2RwptF3GZTZZBq1Ue7rDw2dhJdVc` (commit `785ac3a5`)**; habilita somente a interface de conciliação, não Pix/split/workers. Exige novo build Next.js para alterações |
| `storefront` | `NEXT_PUBLIC_API_URL` | **Sim** | Base da API pública |
| `storefront` | `NEXT_PUBLIC_SUPABASE_URL` | **Sim em produção** (ou `STOREFRONT_BRANDING_STORAGE_ORIGIN`) | Origem autorizada do Supabase Storage para proxy estrito de ícones PWA (`/pwa-icon`). Se ausente ou divergente sem `STOREFRONT_BRANDING_STORAGE_ORIGIN`, `/pwa-icon` bloqueia a busca externa por segurança (fail-closed) |
| `storefront` | `STOREFRONT_INTERNAL_API_URL` | Opcional | URL interna da API usada exclusivamente pelo BFF/SSR do storefront em rede privada |
| `storefront` | `STOREFRONT_BRANDING_STORAGE_ORIGIN` | Opcional (obrigatória se Storage divergir de `NEXT_PUBLIC_SUPABASE_URL`) | Origem HTTPS explícita (ou lista separada por vírgula) autorizada para buscar assets de `store-branding` no servidor do `storefront` (ex.: Supabase Self-Hosted) |

> **Pré-requisito de redirecionamento do consumidor (Supabase Auth / GoTrue):** `STOREFRONT_URL` no backend (`apps/api`) é a única origem autorizada em produção para links de confirmação/recuperação do Portal do Cliente (além da allowlist de `Redirect URLs` no projeto Supabase apontando para `https://<dominio-storefront>/menu/**`). `CORS_ORIGINS` **não** autoriza redirecionamento do consumidor.

---

## 3. Agente Local de Impressão Térmica (`apps/print-agent` — MVP-14)

As variáveis abaixo são consumidas pelo processo local do agente e **nunca** devem ser colocadas em `NEXT_PUBLIC_*`. No instalador autônomo, o token é protegido com DPAPI e a URL de destino é obtida da configuração global `platform_settings.print_agent_api_base_url`; o endereço de bootstrap permanece estável e não é informado pelo tenant. A tabela descreve também as variáveis usadas em execuções manuais de desenvolvimento.

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `PRINT_AGENT_API_URL` | Sim (execução manual) | `http://localhost:3001` | URL inicial/fallback da API; o instalador usa a configuração central |
| `PRINT_AGENT_BOOTSTRAP_URL` | Não | *(vazio em desenvolvimento; definido internamente no instalador)* | Endereço estável que fornece a URL central da API; não recebe o token do agente |
| `PRINT_AGENT_TRUSTED_ORIGINS` | Não | `https://api2.kigula.dpdns.org` | Lista separada por vírgulas de origens HTTPS confiáveis autorizadas a receber o token |
| `PRINT_AGENT_ALLOW_LOOPBACK_HTTP` | Não | `false` | Permite `http://localhost`/`127.0.0.1` somente em desenvolvimento local explícito |

---

## 6. Matriz de Referência Rápida — PedeHub Gestor Android, Push Nativo e Mapas (DEV vs PROD)

| Componente | Variável / Arquivo | Obrigatória | DEV | PROD | Observações |
| --- | --- | --- | --- | --- | --- |
| `apps/merchant-mobile` | `VITE_APP_ENV` | Sim | `dev` | `production` | Validado contra o flavor Gradle em `build-info.json` |
| `apps/merchant-mobile` | `VITE_API_URL` | Sim | `https://api2.pedehub.com/api` | `https://api.pedehub.com/api` | Exige HTTPS; origem nativa `https://localhost` deve constar em `CORS_ORIGINS` |
| `apps/merchant-mobile` | `VITE_SUPABASE_URL` | Sim | `https://supabase-dev.pedehub.com` | `https://supabase.pedehub.com` | URL pública do Supabase do mesmo ambiente |
| `apps/merchant-mobile` | `VITE_SUPABASE_PUBLISHABLE_KEY` | Sim | Chave publishable/anon DEV | Chave publishable/anon PROD | Nunca usar `service_role` |
| `apps/merchant-mobile` | `VITE_STOREFRONT_URL` | Recomendada | `https://cardapio-pedehub.vercel.app` | `https://cardapio.pedehub.com` | Compartilhamento de links e QR Code |
| `apps/merchant-mobile` | `VITE_MERCHANT_WEB_URL` | Recomendada | `https://pedehub.vercel.app` | `https://app.pedehub.com` | Atalhos administrativos complementares |
| `apps/merchant-mobile` | `VITE_MOBILE_BROWSER_TEST` | Sim (`false` em APK) | `false` | `false` | Bloqueado pelo `build.gradle` se `true` em APK |
| `apps/merchant-mobile` | `VITE_DELIVERY_MAP_PROVIDER_APPROVED` / `VITE_DELIVERY_MAP_STYLE_URL` | Opcional | `false` (ou URL pública restrita) | `false` (ou URL pública restrita) | Mapa-base MapLibre no radar e na montagem de rotas; nunca usar chave privada |
| `apps/merchant-mobile` | `android/app/google-services.json` | Sim para FCM | Projeto Firebase com `com.pedehub.gestor.dev` | Projeto Firebase com `com.pedehub.gestor` | Fora do Git; nunca incluir conta de serviço privada no APK |
| `apps/api` | `NATIVE_PUSH_ENABLED` | Sim para push nativo | `true` somente após gate DEV | `true` somente após gate PROD | Padrão `false` no código |
| `apps/api` | `NATIVE_PUSH_WORKER_ENABLED` | Sim para entrega assíncrona | `true` somente após gate DEV | `true` somente após gate PROD | Executa lote a cada 5 s no processo da API |
| `apps/api` | `NATIVE_PUSH_ENCRYPTION_KEY` | Sim se push ativo | Segredo 64 hex DEV | Segredo 64 hex PROD dedicado | AES-256-GCM para tokens FCM; exclusivo do backend |
| `apps/api` | `NATIVE_PUSH_FCM_CREDENTIALS_FILE` | Sim se push ativo | Mount read-only fora do repositório | Docker Secret / mount read-only | JSON de conta de serviço Firebase (nunca em Git, logs ou frontends) |
| `apps/api` | `OPERATIONAL_ALERTS_WORKER_ENABLED` | Opcional | `true` | `true` | Avalia atrasos/pendências sem chamadas externas |
| `apps/api` | `GET /onboarding/cep/:cep` | Sem variável própria | ViaCEP + fallback BrasilAPI | ViaCEP + fallback BrasilAPI | Reutilizado no cadastro e em Dados da unidade no Gestor Android |
| `apps/api` | `GEOAPIFY_API_KEY` / `GEOAPIFY_ROUTING_ENABLED` | Opcional | Chave servidor restrita por IP | Chave servidor restrita por IP | Geocodificação, autocomplete e roteamento; nunca expor no cliente |
| Toolchain Android | `JAVA_HOME`, `ANDROID_HOME` | Sim para build APK | JDK 21 (JBR Android Studio) + Android SDK | JDK 21 + Android SDK | Node 24+ (CI usa Node 26 no job Android); Capacitor 9 |

> **Infraestrutura dependente (não configurável via `.env`):**
> - Allowlist de `Redirect URLs` no Supabase Auth / GoTrue incluindo o callback móvel de recuperação (`https://pedehub.vercel.app/mobile/auth/callback` no DEV e host oficial correspondente em PROD).
> - Publicação de `.well-known/assetlinks.json` coerente com o SHA-256 do certificado que assina cada APK (`dev` e `prod`).
> - `CORS_ORIGINS` da API incluindo a origem exata `https://localhost` (Capacitor Android), sem wildcard.

| `PRINT_AGENT_REQUEST_TIMEOUT_MS` | Não | `15000` | Timeout explícito das requisições HTTP do agente (em ms) |
| `PRINT_AGENT_TOKEN` | **Sim** | — | Token secreto `phpa_...` exibido uma única vez ao parear agente na loja |
| `PRINT_AGENT_POLL_INTERVAL_MS` | Não | `3000` | Intervalo de consulta à fila (mínimo `1000` ms) |
| `PRINT_AGENT_HEARTBEAT_INTERVAL_MS` | Não | `30000` | Intervalo de heartbeat e inventário local de impressoras Windows |
| `PRINT_AGENT_LEASE_SECONDS` | Não | `60` | Duração do lease de exclusividade (`15–300` s) |
| `PRINT_AGENT_BATCH_SIZE` | Não | `1` | Quantidade máxima de trabalhos reivindicados por ciclo (`1–20`; `1` recomendado para evitar expiração em fila local) |
| `PRINT_AGENT_DESTINATION` | Não | *(vazio)* | Filtro opcional de destino (`kitchen`, `counter`, `cashier`, `dispatch`) |
| `PRINT_AGENT_STATE_DIR` | Não | `~/.pedehub-print-agent` | Diretório para diário diagnóstico (`agent-journal.jsonl`) e saída do simulador |

---

## 4. Financial API Automática da 99Food (`apps/api` — MVP-10.5)

Todas as variáveis abaixo rodam exclusivamente no backend (`apps/api`) e permanecem **desligadas por padrão**.

| Variável | Obrigatória | Padrão | Descrição |
| --- | --- | --- | --- |
| `NINE9FOOD_FINANCIAL_API_ENABLED` | Não | `false` | Habilita endpoints e worker da Financial API oficial da 99Food |
| `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED` | Não | `false` | Habilita agendamento automático por atividade de pedido e janela periódica |
| `NINE9FOOD_FINANCIAL_WORKER_ENABLED` | Não | `false` | Habilita o worker dedicado `Food99FinancialSyncWorker` (independente de `INTEGRATIONS_WORKER_ENABLED`) |
| `NINE9FOOD_FINANCIAL_WORKER_INTERVAL_MS` | Não | `30000` | Intervalo de polling do worker financeiro dedicado (`5000–300000` ms) |
| `NINE9FOOD_FINANCIAL_WORKER_MAX_RUNS_PER_TICK` | Não | `1` | Limite de execuções reivindicadas por ciclo do worker financeiro (`1–5`) |
| `NINE9FOOD_FINANCIAL_API_BASE_URL` | Não | `https://openapi.99food.com` | URL base HTTPS confiável da Financial API apenas para conexões em `production` (nunca aplicada a `sandbox`) |
| `NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL` | Não (obrigatória para `sandbox`) | *(usa `NINE9FOOD_SANDBOX_BASE_URL`)* | URL base isolada para conexões `sandbox` da Financial API (exige HTTPS fora de loopback de teste) |
| `NINE9FOOD_FINANCIAL_ALLOWED_HOSTS` | Não | *(vazio)* | Lista separada por vírgula de hosts confiáveis adicionais além dos domínios oficiais 99Food/DiDi |
| `NINE9FOOD_FINANCIAL_CONTRACT_VERSION` | Não | `v3` | Versão do contrato da Financial API exigida pela política de sync |
| `NINE9FOOD_FINANCIAL_HTTP_TIMEOUT_MS` | Não | `15000` | Timeout HTTP por requisição à 99Food (`2000–60000` ms) |
| `NINE9FOOD_FINANCIAL_PAGE_SIZE` | Não | `200` | Tamanho de página para Bill Data e Settlements (`10–200`) |
| `NINE9FOOD_FINANCIAL_HOT_LOOKBACK_DAYS` | Não | `3` | Janela em dias para sync automático após atividade de pedido (`1–31`) |
| `NINE9FOOD_FINANCIAL_HOT_CADENCE_MS` | Não | `900000` | Janela de coalescing para `order_activity` (15 min padrão) |
| `NINE9FOOD_FINANCIAL_RECON_LOOKBACK_DAYS` | Não | `31` | Janela em dias para reconciliação periódica (`1–31`) |
| `NINE9FOOD_FINANCIAL_RECON_CADENCE_MS` | Não | `21600000` | Janela de coalescing para `scheduled` (6 h padrão) |
| `NINE9FOOD_FINANCIAL_SYNC_LEASE_SECONDS` | Não | `120` | Duração do lease durável na fila `marketplace_financial_sync_runs` (`30–600` s) |
| `FINANCE_LEDGER_POSTING_ENABLED` | Não | `false` | Quando `'true'`, habilita gravação automática de lançamentos no ledger centralizado (mantida desligada em modo sombra até homologação) |

---

## 5. Control Plane Super Admin SaaS (`apps/platform-admin` e `apps/api` — MVP-15)

| Escopo | Variável | Obrigatória | Padrão | Observações |
| --- | --- | --- | --- | --- |
| `apps/api` | `PLATFORM_ADMIN_URL` | Não | `http://localhost:3003` | Base usada na geração de links de convite de funcionários da plataforma (`/invite?token=...`) |
| `apps/api` | `PLATFORM_MFA_REQUIRED` | Não | `true` | Quando `'false'` em desenvolvimento/teste estritamente local (`NODE_ENV in ('development','test')` e `APP_ENV` diferente de `production`/`staging`), relaxa apenas a exigência individual em rotas **não privilegiadas**. Operações administrativas privilegiadas exigem MFA `aal2` **sempre**, sendo impossível dispensá-lo em produção |
| `apps/api` | `ASSISTANCE_GATEWAY_SECRET` | Sim somente para o gateway de sessão assistida (MVP-15B.2) | *(vazio por padrão; gateway bloqueado)* | Segredo de pelo menos 32 caracteres, exclusivamente no backend e no futuro servidor de proxy `merchant-web`; nunca `NEXT_PUBLIC_*`, código ou logs. Não ativar antes de validar handoff em DEV. |\n| `apps/platform-admin` | `NEXT_PUBLIC_SUPABASE_URL` | **Sim** | — | URL pública Supabase Auth |
| `apps/platform-admin` | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`NEXT_PUBLIC_SUPABASE_ANON_KEY` legado) | **Sim** | — | Chave pública (nunca colocar segredos `SECRET`/`SERVICE_ROLE`) |
| `apps/platform-admin` | `NEXT_PUBLIC_API_URL` | **Sim** | `http://localhost:3001/api` | Base HTTP da API NestJS |

## MVP-15B.2 — Handoff do Super Admin para o painel real do lojista

| Variável | Serviço | Visibilidade | Observações |
| --- | --- | --- | --- |
| `ASSISTANCE_GATEWAY_SECRET` | `apps/api`, `apps/merchant-web` | **Privada, somente servidor** | Mesmo segredo aleatório de 32+ caracteres, gerado/armazenado fora do Git; nunca usar `NEXT_PUBLIC_*`. Rotas de assistência ficam indisponíveis sem segredo. |
| `ASSISTANCE_PLATFORM_ORIGIN` | `apps/merchant-web` | Privada, servidor | Origem **exata** do Super Admin, HTTPS em produção; usada para validar o POST cross-origin de handoff e o endereço fixo de saída. Sem barra adicional/path. |
| `ASSISTANCE_API_URL` | `apps/merchant-web` | Privada, servidor | Base HTTPS da API terminando em `/api`; alternativa: `NEXT_PUBLIC_API_URL`. |
| `NEXT_PUBLIC_MERCHANT_WEB_URL` | `apps/platform-admin` | Pública (somente URL) | Origem HTTPS exata do painel verdadeiro do lojista; usada para navegação via POST. Sem código/token/segredo na URL. |

**Implantação:** configure os segredos antes de habilitar o fluxo. O backend atualizado deve ser publicado com o frontend em rollout coordenado; nenhum frontend pode gerar autenticação de lojista fictícia. O sistema usa sessão da plataforma de até 15 minutos, handoff único em até 60s, cookie HttpOnly/Secure/SameSite Lax e leitura auditada. Ações de escrita são proibidas; dados pessoais de pedidos ficam mascarados. Não habilitar integração sem aprovação de CI, testes conectados e E2E.



### Homologação H5 simplificada (DEV)

No backend do ambiente DEV, `MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED=true` ativa o split experimental para todas as lojas com Pix online ativo e autorização OAuth válida, respeitando a regra de comissão vigente, isolamento tenant/loja, valor real do pedido e idempotência normal. Não depende de JSON, e-mail específico, UUID de piloto, limite fixo de valor ou janela de tempo. Conta explicitamente marcada como unsupported permanece bloqueada neste modo; nenhum fallback de recebível é criado. O e-mail válido de checkout continua obrigatório para novas cobranças. Pix manual e marketplace continuam fora. A flag não altera `nativeSplit` nem `split_enabled` no banco. Deixe ausente/false no lançamento comercial; não use em ambiente comercial. Ao desligar, cobranças não iniciadas seguem fluxo normal, reenvios de split sem autorização permanecem bloqueados, consultas e estornos existentes não dependem da flag. A variável antiga MERCADO_PAGO_SPLIT_PILOT_JSON foi removida. Consulte [gate H5](MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md).

### H6 — contrato real do Release Report (29/11/2026)

Nenhuma variável ou segredo novo. As flags existentes de relatórios e ledger preservam os gates atuais; nenhuma alteração remota nesta entrega. API corrigida depende da migration #50, preparada somente localmente. [Diagnóstico e procedimento](H6_RELEASE_REPORT_INTEGRACAO_REAL.md).


---

## 9. MVP-16A — Observabilidade, Hardening HTTP e Segregação de Ambientes

Todas as variáveis abaixo são opcionais (possuem padrão seguro e compatível com a operação atual em DEV). Nenhuma delas deve ser prefixada com `NEXT_PUBLIC_`.

| Variável | Serviço | Obrigatória | Padrão | Tipo | Finalidade |
| --- | --- | --- | --- | --- | --- |
| `SERVICE_NAME` | `apps/api` | Não | `pedehub-api` | Config | Identificação do serviço nos logs JSON estruturados |
| `APP_VERSION` | `apps/api` | Não | `GIT_SHA` / `SOURCE_COMMIT` | Config | Versão/commit emitido nos logs e `/api/health/diagnostics` |
| `LOG_FORMAT` | `apps/api` | Não | `json` em prod | Config | Força formato `json` ou `text` no logger centralizado |
| `LOG_LEVEL` | `apps/api` | Não | `log` | Config | Nível mínimo de log (`debug`, `log`, `warn`, `error`, `fatal`) |
| `OBSERVABILITY_TOKEN` | `apps/api` | Não | vazio (404) | **Segredo** | Bearer token que habilita `GET /api/metrics` e `GET /api/health/diagnostics` |
| `TRUST_PROXY_HOPS` | `apps/api` | Não | `1` em prod / `0` fora | Config | Saltos confiáveis de proxy reverso (`0..5`, nunca `true`) |
| `BODY_LIMIT_JSON` | `apps/api` | Não | `256kb` | Config | Limite máximo de payload JSON aceito pelo parser |
| `RATE_LIMIT_ENABLED` | `apps/api` | Não | `true` | Config | Liga/desliga o rate limiter em memória (`false` apenas para load test local) |
| `RATE_LIMIT_WEBHOOK_PER_MIN` | `apps/api` | Não | `600` | Config | Limite req/min por IP para webhooks externos |
| `RATE_LIMIT_ONBOARDING_PER_MIN` | `apps/api` | Não | `20` | Config | Limite req/min por IP para `/api/onboarding` |
| `RATE_LIMIT_PUBLIC_ORDER_PER_MIN` | `apps/api` | Não | `30` | Config | Limite req/min por IP para criação de pedidos públicos |
| `RATE_LIMIT_PAYMENT_WRITE_PER_MIN` | `apps/api` | Não | `60` | Config | Limite req/min por IP para criação de pagamentos |
| `RATE_LIMIT_PUBLIC_PER_MIN` | `apps/api` | Não | `300` | Config | Limite req/min por IP para leitura pública (cardápio/rastreio) |
| `RATE_LIMIT_CSP_REPORT_PER_MIN` | `apps/api` | Não | `60` | Config | Limite req/min por IP para coletor `/api/public/security/csp-report` |
| `RATE_LIMIT_EXPORT_PER_MIN` | `apps/api` | Não | `30` | Config | Limite req/min por IP para exportações e relatórios |
| `RATE_LIMIT_UPLOAD_PER_MIN` | `apps/api` | Não | `30` | Config | Limite req/min por IP para uploads e importações |
| `RATE_LIMIT_PLATFORM_PER_MIN` | `apps/api` | Não | `240` | Config | Limite req/min por IP para rotas `/api/platform` |
| `RATE_LIMIT_PRINT_AGENT_PER_MIN` | `apps/api` | Não | `600` | Config | Limite req/min por IP para polling do agente de impressão |
| `RATE_LIMIT_AUTHENTICATED_PER_MIN` | `apps/api` | Não | `1200` | Config | Limite req/min por IP para APIs autenticadas (acomoda NAT de loja em pico) |
| `EXPECTED_SUPABASE_PROJECT_REF` | `apps/api` | Não (rec. prod) | vazio | Config | Impede boot se `SUPABASE_URL` apontar para outro projeto Supabase |
| `ENV_GUARD_STRICT` | `apps/api` | Não | `false` | Config | Quando `true`, bloqueia boot se `APP_ENV=production` apontar para o projeto DEV |
| `CSP_MODE` | Frontends Next.js | Não | `report-only` | Config | `report-only` (padrão) ou `enforce` para promover a CSP completa após validação |


---

## 10. MVP-16B — PWA e Web Push (VAPID)

Todas as variáveis abaixo são opcionais e mantêm o envio remoto de Web Push desativado por padrão até autorização explícita.

| Variável | Serviço | Obrigatória | Padrão | Tipo | Finalidade |
| --- | --- | --- | --- | --- | --- |
| `WEB_PUSH_ENABLED` | `apps/api` | Não | `false` | Flag | Habilita registro de subscriptions e enfileiramento de Web Push no backend |
| `WEB_PUSH_WORKER_ENABLED` | `apps/api` | Não | `false` | Flag | Habilita o loop de entrega em segundo plano (`processPendingBatch`) |
| `WEB_PUSH_VAPID_PUBLIC_KEY` | `apps/api` | Somente se `WEB_PUSH_ENABLED=true` | vazio | Config | Chave pública P-256 VAPID entregue ao navegador autenticado via `/api/notifications/push/config` |
| `WEB_PUSH_VAPID_PRIVATE_KEY` | `apps/api` | Somente se `WEB_PUSH_ENABLED=true` | vazio | **Segredo** | Chave privada P-256 VAPID exclusiva do backend (nunca expor em `NEXT_PUBLIC_*`, Git ou logs) |
| `WEB_PUSH_VAPID_SUBJECT` | `apps/api` | Não | `mailto:suporte@pedehub.com.br` | Config | Identificação `sub` do JWT VAPID (RFC 8292) |
| `WEB_PUSH_ALLOWED_HOSTS` | `apps/api` | Não | vazio | Config | Lista separada por vírgula de hosts/sufixos extras autorizados além da allowlist padrão de Web Push (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`) |
| `OPERATIONAL_ALERTS_WORKER_ENABLED` | `apps/api` | Não | `false` | Flag | Habilita o loop interno de reconciliação de alertas de estoque e atrasos operacionais em banco somente quando explicitamente `true` (desligado quando ausente, `false`, `MAINTENANCE_MODE=true` ou `NODE_ENV=test`) |
| `OPERATIONAL_ALERTS_SCAN_INTERVAL_MS` | `apps/api` | Não | `30000` | Config | Intervalo em milissegundos (mínimo `10000`) da varredura periódica de `evaluate_store_operational_alerts` |

### MVP-13D.2 — Checkout das faturas SaaS (Mercado Pago da plataforma)

| Variável | Obrigatória | Tipo | Finalidade |
| --- | --- | --- | --- |
| `SAAS_BILLING_MP_ENABLED` | Não (false) | Flag backend | Autoriza novas cobranças somente junto com a opção SaaS Admin |
| `SAAS_BILLING_MP_ENVIRONMENT` | Não (sandbox) | sandbox/production | Ambiente exclusivo de cobrança SaaS |
| `SAAS_BILLING_MP_ACCESS_TOKEN` | Para checkout | Segredo backend | Token próprio da aplicação Mercado Pago PedeHub, nunca da loja |
| `SAAS_BILLING_MP_WEBHOOK_SECRET` | Para checkout | Segredo backend | Assinatura da aplicação Mercado Pago PedeHub |
| `SAAS_BILLING_MP_RECEIVER_ID` | Para checkout | Identificador numérico | Conta recebedora esperada no retorno autenticado |
| `SAAS_BILLING_MP_RETURN_URL` | Para checkout | URL HTTPS | Retorno Merchant /settings/billing, sem confiar em parâmetros de pagamento |

Configurar o tópico Orders (orders_v2) no painel Mercado Pago para a URL da API `/api/public/saas-billing/webhooks/mercado-pago`. Não reutilizar credenciais OAuth das lojas, não expor segredos no frontend. Manter flag desligada até autorização. Desabilitar criação não desabilita conciliação; preservar credenciais de cobranças em andamento.

**Storefront — recuperação de localização (P0):** `NEXT_PUBLIC_DELIVERY_MAP_PROVIDER_APPROVED=false` (padrão) e `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL` (URL HTTPS de estilo MapLibre). Para mapa real, autorizar provedor e chave pública restrita ao domínio do cardápio; nunca reutilizar a chave privada da API. Sem mapa aprovado ou âncora disponível, GPS explícito permanece disponível apenas para o cliente no destino. Nenhuma variável remota alterada.

### MVP-24A — piloto de conexão Evolution Go 0.7.3 (candidata local)
- `WHATSAPP_CONNECTIONS_ENABLED` (padrão `false`) — flag backend; conexão só em APP_ENV=dev ou APP_ENV=production (MVP-24A.1) e somente para lojas da allowlist do próprio ambiente; manutenção bloqueia. Não habilita envios automáticos.
- `WHATSAPP_DEV_PILOT_STORE_IDS` — UUIDs das lojas piloto **DEV** separados por vírgula; lida somente com `APP_ENV=dev`; vazio bloqueia.
- `WHATSAPP_PROD_PILOT_STORE_IDS` (MVP-24A.1) — UUIDs das lojas piloto **PROD** separados por vírgula; lida somente com `APP_ENV=production`; vazio bloqueia. As listas DEV e PROD nunca se misturam e outros valores de `APP_ENV` bloqueiam. `APP_ENV` não deve ser alterado para contornar o gate. Habilitar em produção exige autorização específica do responsável (gate 4/5); conexão, envio e worker permanecem flags independentes e desligadas por padrão.
- `WHATSAPP_EVOLUTION_GO_URL` — origem HTTPS configurada exclusivamente no servidor (sem credenciais, caminho ou query).
- `WHATSAPP_EVOLUTION_GO_GLOBAL_KEY` — segredo global da instalação, somente no backend/Dokploy, utilizado apenas para provisionar instâncias.
- Reutiliza `INTEGRATIONS_ENCRYPTION_KEY` e o ring de rotação existente; contexto AES-GCM dedicado ao tenant, loja, instância Evolution e campo de token. Não alterar a chave existente. Nenhum segredo no frontend.
- `WHATSAPP_SEND_ENABLED` (padrão `false`) — autorização independente para envio transacional; manter desligada até homologação controlada.
- `WHATSAPP_WORKER_ENABLED` (padrão `false`) — processamento periódico backend; requer também as flags de envio/conexão, `APP_ENV` dev/production, allowlist do ambiente e `STOREFRONT_URL` como origem HTTPS canônica. Nenhuma flag remota alterada.

### Frente B (Evolução MVP-16D) — WhatsApp central de autenticação do consumidor (GoTrue Send SMS Hook)
- `CENTRAL_AUTH_WHATSAPP_ENABLED` (padrão `false`) — kill-switch do envio de códigos OTP pelo canal central do PedeHub (totalmente independente do WhatsApp transacional das lojas). **Regra P0:** instâncias controladas por lojistas/tenants **nunca** podem enviar OTP, links mágicos, refresh tokens ou provas de identidade.
- `CENTRAL_AUTH_WHATSAPP_ROUTING_MODE` (`automatic` | `store_only` | `central_only`, padrão `automatic`) — `automatic`: avisos de pedido usam o WhatsApp da loja (MVP-24A) e OTP usa o canal central; `store_only`: desativa OTP central sem cair para a loja; `central_only`: suprime avisos transacionais da loja e mantém OTP apenas no canal central. Valores inválidos falham fechado.
- `CENTRAL_AUTH_WHATSAPP_PROVIDER` (`evolution_go` ou `disabled`) — provedor ativo quando não há registro em `platform_central_auth_whatsapp_config` para o ambiente (`dev`/`production`). Se existir linha no banco desabilitada ou ocorrer erro de consulta/descriptografia, o sistema **falha fechado** (nunca reativa por fallback de ambiente).
- `CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL` / `CENTRAL_AUTH_WHATSAPP_INSTANCE_ID` / `CENTRAL_AUTH_WHATSAPP_TOKEN` — credenciais da instância central no backend (origem HTTPS estrita; proibido reutilizar `WHATSAPP_EVOLUTION_GO_GLOBAL_KEY`).
- `CENTRAL_AUTH_WHATSAPP_SENDER_PHONE` / `CENTRAL_AUTH_WHATSAPP_SENDER_LABEL` — número e nome do remetente central (obrigatórios junto de `CENTRAL_AUTH_WHATSAPP_INSTANCE_ID`, validados contra colisão com `store_whatsapp_connections` e outro ambiente).
- `CENTRAL_AUTH_WHATSAPP_DEDICATED_INSTANCE_VERIFIED` — gate manual auditado (`true`/`false`, padrão `false`) exigido no fallback por variáveis de ambiente para comprovar instância dedicada da plataforma (no banco, utiliza-se `identity_verified_at`).
- `CONSUMER_BFF_INTERNAL_SECRET` — segredo HMAC-SHA256 compartilhado entre o BFF do `storefront` e a API para assinar `x-pedehub-bff-client-ip` / `x-pedehub-bff-ts` / `x-pedehub-bff-sig` nas rotas `phone/send-otp`, `phone/verify-otp`, `phone/link/send-otp` e `phone/link/verify-otp`.
- `TRUSTED_PROXY_IP_HEADER` — cabeçalho garantido pela infraestrutura (`cf-connecting-ip`, `x-vercel-forwarded-for` ou `x-real-ip`) utilizado explicitamente pelo BFF do `storefront` antes de assinar o IP. Nunca aceita nem assina `X-Forwarded-For` arbitrário; se ausente ou inválido, o BFF não assina IP e aplica bucket compartilhado limitado em memória.
- `CENTRAL_AUTH_WHATSAPP_DEV_PILOT_STORE_IDS` / `CENTRAL_AUTH_WHATSAPP_PROD_PILOT_STORE_IDS` — allowlists independentes por `APP_ENV` (UUIDs separados por vírgula; **lista vazia bloqueia todas as lojas**).
- `GOTRUE_HOOK_SEND_SMS_SECRETS` — segredo Standard Webhooks (`v1,whsec_...`) compartilhado com o container GoTrue (`supabase/gotrue:v2.189.0`, com `GOTRUE_EXTERNAL_PHONE_ENABLED=true`, `GOTRUE_SMS_AUTOCONFIRM=false`, `GOTRUE_HOOK_SEND_SMS_ENABLED=true` e `GOTRUE_HOOK_SEND_SMS_URI=https://<api>/api/public/customer-auth/hooks/send-sms`; timeout GoTrue de 5s). O endpoint exige `req.rawBody` bruto e autorização atômica persistida no banco (bloqueando chamadas diretas ao GoTrue público e replay de `webhook-id`).
- `CONSUMER_CLAIM_PROOF_SECRET` — segredo opcional para assinar `claimProof` v1 de pedidos de visitante (fallback para `SUPABASE_SECRET_KEY`). Para o perfil no dispositivo, a API deriva uma chave AES-256-GCM separada por domínio do mesmo material (fallback para `SUPABASE_SECRET_KEY`/`SUPABASE_SERVICE_ROLE_KEY`); não é necessário configurar um segredo adicional. Rotação invalida perfis locais anteriores sem afetar a confirmação de pedidos. Ticket de troca: 5 min; cookie por loja: 30 dias a cada nova compra (até 5 pedidos recentes), HttpOnly, Secure em HTTPS, SameSite Strict. Não é uma sessão Supabase Auth nem autoriza recuperação por nome/telefone.

### MVP-16G.2 — Importação de cardápio por foto/PDF (opt-in, desligada por padrão)
- `MENU_IMPORT_AI_EXTRACTION_ENABLED` (padrão `false`) — habilita a leitura assistida de fotos e PDFs de cardápio físico no backend (`POST /api/catalog/import/preview-media`). Enquanto `false`, a importação por CSV e Excel (`.xlsx`) funciona integralmente sem dependências externas.
- `MENU_IMPORT_AI_API_KEY` (opcional, somente backend) — chave da API Gemini utilizada apenas quando `MENU_IMPORT_AI_EXTRACTION_ENABLED=true` e mediante consentimento explícito do lojista. Nunca expor no frontend nem em logs.
- `MENU_IMPORT_AI_MODEL` (padrão `gemini-3.5-flash-lite`) — modelo utilizado para extração estruturada de itens, tamanhos, complementos, pizzas fracionadas e combos.
- `MENU_IMPORT_AI_TIMEOUT_MS` (padrão `30000`) — tempo máximo em milissegundos para resposta da leitura externa.
- `MENU_IMPORT_AI_MAX_BYTES` (padrão `10485760` = 10 MB) — tamanho máximo de imagem/PDF aceito para leitura.
- `MENU_IMPORT_AI_MAX_PAGES` (padrão `10`) — limite máximo estimado de páginas em arquivos PDF.

> **31/12/2026 — Radar do Gestor:** o APK/PWA usa `VITE_DELIVERY_MAP_PROVIDER_APPROVED=true` e `VITE_DELIVERY_MAP_STYLE_URL` (estilo HTTPS, chave cliente dedicada/pública e restrita ao provedor). Configure no ambiente efetivo do Vite **antes** de compilar e executar `cap sync android`; a API/Dokploy não modifica um APK instalado. Valide `deliveryMapConfigured: true` em `dist/build-info.json` ou no bundle do APK (nenhuma chave nesse metadado). O Gestor Web usa as variáveis `NEXT_PUBLIC_*` correspondentes. A CSP mobile autoriza apenas a origem do estilo aprovado em `connect-src`/`img-src` e o worker local/blob do MapLibre; estilos com recursos externos em outro domínio exigem revisão explícita. A origem do Radar reaproveita a geocodificação da API (`GEOAPIFY_API_KEY` privada, mantida exclusivamente no backend), com fallback de área e indicação de estimativa, sem sobrescrever o endereço salvo. Se não houver coordenadas, revise a geocodificação, não apenas o endereço cadastrado. Homologue a chave cliente nas origens reais do WebView/PWA de DEV e PROD, sem desabilitar as restrições de segurança.

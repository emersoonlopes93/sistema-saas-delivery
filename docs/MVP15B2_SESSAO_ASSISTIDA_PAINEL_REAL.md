# MVP-15B.2 — Sessão assistida no PAINEL REAL do estabelecimento

Status: **especificação de correção de escopo para implementação**. Este documento não afirma que a sessão esteja implementada. Base: PR #38 (apenas diagnóstico no Super Admin), feedback de homologação de 23/11/2026, referência visual com banner vermelho "MODO DE ACESSO: Visualizando como o Cliente" e navegação pelo painel operacional existente.

## 1. Correção de escopo (critério eliminatório)

**O que o usuário pediu:** no PedeHub Super Admin, selecionar um tenant e clicar "Acessar painel do cliente". O navegador deve abrir o **mesmo** `apps/merchant-web` que o próprio estabelecimento usa, com layout, menu e rotas reais (`/dashboard`, `/catalog/products`, `/catalog/categories`, `/catalog/modifiers`, `/orders`, `/marketing/coupons`, `/inventory`, etc., conforme módulos existentes).

Deve aparecer **um banner persistente no alto do PAINEL DO LOJISTA**, em qualquer rota:

> MODO DE ACESSO: Visualizando como o cliente — {nome do estabelecimento} · [Somente leitura] · [Sair do acesso]

O botão **Sair do acesso** revoga o contexto assistido e retorna ao Super Admin, mesmo com várias abas abertas.

**O que NÃO atende:** somente retornar listas/JSON, abrir outro card de consulta na página de detalhes do tenant, redesenhar/clonar parcialmente o painel, embedding de uma tela estática, iframe inseguro, ou exibir o banner apenas no Super Admin.

Manter a funcionalidade de diagnóstico da PR #38 opcionalmente como ferramenta interna, mas **não** apresentá-la como a entrega de acesso ao painel real.

## 2. Diagnóstico do monorepo atual

Arquivos/fluxos revisados:

- `apps/merchant-web/src/components/merchant-admin-shell.tsx`: `reload()` depende de `GET /onboarding/user-tenants` (memberships reais) e `GET /entitlements` e define `role`, loja e módulos com base na resposta. Não renderiza naturalmente contexto de usuário da plataforma sem membership.
- `apps/merchant-web/src/lib/api-client.ts`: hoje envia `Authorization: Bearer <token Supabase do navegador>`, além de `x-tenant-id` e `x-store-id` vindos do estado local.
- `apps/merchant-web/src/middleware.ts`: protege rotas via Supabase SSR `getClaims()`, sem reconhecimento de sessão assistida.
- `apps/api/src/core/guards/auth.guard.ts`: valida usuário Supabase.
- `apps/api/src/core/guards/tenant.guard.ts`: exige `tenant_memberships` ativa para o usuário Auth.
- `apps/api/src/core/guards/store.guard.ts`: exige loja pertencente ao tenant e, para não owner/admin, membership na loja.
- `apps/api/src/core/guards/permissions.guard.ts`: avalia permissões de `tenant.role`.
- `apps/api/src/modules/platform-admin/platform-support.service.ts`: inspeção do proprietário em read-only, sem assumir tenant e sem sessão delegada.

**Consequência:** não basta redirecionar o `platform_owner` para `/dashboard`, alterar `localStorage`, dar a ele papel "owner" ou adicionar `tenant_memberships` artificial. Isso cria acesso inseguro ou retorna login/onboarding/403.

## 3. Arquitetura requerida (duas fases do MESMO painel)

### 3.1 Navegação read-only dentro do merchant-web (primeira entrega funcional)

**Lançamento:**
1. Super Admin, `platform_owner` com MFA AAL2, escolhe tenant/loja, informa justificativa, solicita `Iniciar visualização`. A requisição cria uma sessão curta **de operador da plataforma**, não uma sessão do lojista.
2. O backend valida identidade, estado ativo do operador/tenant, MFA, alvo e escopo. Cria sessão aleatória opaca de alta entropia, armazenando **somente hash** do segredo no banco e durabilidade de auditoria. Entrega um código de handoff de uso único, vinculado à sessão, expiração curta (recomendação: <=60 s), também armazenado somente por hash.
3. O navegador faz um **POST de navegação** para rota própria do `merchant-web` que troca o handoff. Preferir formulário POST e retorno 303 em vez de transportar token ou JWT em query string. O navegador nunca recebe um token de autenticação fingindo ser o usuário do tenant.
4. O servidor do `merchant-web` cria cookie **HttpOnly, Secure, SameSite adequado e escopado ao host** para a sessão delegada, e encaminha o navegador a `/dashboard`.
5. A sessão precisa ser validada pelo backend antes do painel renderizar ou consultar dados. Cada chamada usa um gateway same-origin/proxy no `merchant-web` que envia a credencial delegada **somente server-to-server** para a API. O proxy não pode seguir URLs arbitrárias nem confiar em tenant escolhido pelo navegador.
6. `MerchantAdminShell` passa a suportar explicitamente o tipo de identidade `assisted_platform_actor` e contexto do tenant validados pelo backend, além do fluxo normal de `tenant_memberships`. **Reutiliza o próprio layout, páginas e componentes reais.** Um usuário comum continua no fluxo atual.
7. A faixa de modo assistido fica no **layout global**, não apenas na rota inicial. Exibe tenant, escopo e botão de encerramento, e é visível em todas as áreas.
8. Políticas de leitura: allowlist explícita de operações/rotas; para dados pessoais/sensíveis, mascarar por padrão ou exigir consentimento/escalonamento específico. **Bloquear todas as mutações** sem confiar só em esconder botões/HTTP GET; mutações disfarçadas em GET/POST de consulta devem ser analisadas individualmente.
9. Cada operação revalida tempo, revogação, identidade, tenant, loja e permissão de módulo. Expiração/logout/retirada de acesso impedem novas consultas; token expirado não pode continuar funcionando em outra aba.
10. `Sair do acesso`: revoga server-side, invalida cookie do host de merchant-web e faz retorno ao domínio de Super Admin com URL fixa de origem permitida (sem open redirect).
11. A sessão normal do comerciante **não deve ser substituída** ou contaminada. Evitar compartilhar cookies de autenticação de clientes/operadores entre `pedehub.vercel.app`, `pedehub-admin.vercel.app` e a API no Dokploy.

### 3.2 Modo de edição delegada (entrega subsequente)

O fluxo visual é o **mesmo painel**, trocando o escopo para `catalog_assistance` apenas após consentimento explícito do `owner/admin` do tenant, dentro do painel dele.

- Escopo inicial sugerido: criação/edição de produtos, categorias e complementos e upload de imagens; duração <=30 minutos, limitado a tenant/loja/chamado/operador; sem acesso a dados de pagamento, reembolso, alteração de assinaturas, credenciais, permissões, tokens ou configuração financeira.
- Não mudar o `CHECK(scope='read_only')` de `support_access_grants` silenciosamente. Criar concessões de edição separadas e trilha de aceite do tenant em migration própria.
- Não criar usuário/membership permanente para o colaborador da plataforma; o ator auditado deve permanecer o `platform_user` original.
- Antes de persistir cada alteração, revalidar concessão e gravar auditoria **na mesma transação** (RPC/funcão transacional apropriada) para que não exista mutação sem auditoria obrigatória.
- Revogação imediata, concorrência e idempotência precisam ter testes conectados.

## 4. Controles obrigatórios (bloqueadores de merge)

- MFA AAL2 obrigatório para início; revalidar credenciais e `session_revoked_after` em cada uso, além de estado do operador.
- Token delegado opaco, aleatório e curto; não registrar token nem handoff nos logs; troca única, antifixação, prevenção de replay, resposta `Referrer-Policy: no-referrer`, validação CSRF/Origin para handoff/ações.
- Nenhum endpoint de sessão deve aceitar `tenantId`/`storeId` fornecidos pelo cliente como **autoridade**: apenas valores do banco associados à sessão.
- Evitar bypass genérico em `TenantGuard` baseado em `role = platform_owner`; criar contexto de assistência **autenticado e verificado**, com guards/schemas próprios. Não tratar operador como um `owner` comum para conceder permissões.
- Não conceder capacidade por query string, `localStorage`, badge, header sem token ou apenas pelo menu. O backend implementa toda autorização.
- Uma única sessão não pode mudar livremente de tenant; troca de unidade somente se a concessão permitir e se a unidade pertencer ao tenant.
- Ferramentas de suporte existentes continuam com regras de aprovação/segregação anteriores.
- Testes de isolamento entre tenants/lojas, fluxo autenticado normal, revogação em tempo real, expiração, múltiplas abas, handoff reutilizado, replay, requisição forjada, bypass de rota, falha de auditoria e cache do Next.js.

## 5. Critérios de aceite reproduzíveis no navegador

1. Como `platform_owner` com MFA, entrar no Super Admin > Tenants > Kigula Delivery > `Acessar painel do cliente`.
2. O navegador abre **`apps/merchant-web` real**, no contexto da Kigula Delivery, não um card do Super Admin, sem senha extra.
3. O banner vermelho aparece em `/dashboard` e persiste ao navegar para `/catalog/products`, `/catalog/categories`, `/catalog/modifiers`, `/orders` e `/marketing/coupons` (desde que contratados e permitidos).
4. Os dados coincidem com o que o cliente vê nas mesmas páginas, respeitando mascaramento de informações protegidas.
5. Tentativa de criar/alterar produto sem autorização de edição retorna `403` **no backend**, independentemente de DOM/DevTools/cURL; botões de edição ficam desabilitados/ocultos na UI.
6. Outro tenant, outra loja não autorizada, sessão expirada, sessão revogada e usuário sem MFA não podem acessar conteúdo assistido.
7. `Sair do acesso` encerra a sessão no servidor e redireciona de volta ao Super Admin; recarregar a página ou usar aba anterior não recupera o acesso.
8. O lojista continua com sua própria sessão intacta e o `platform_owner` não aparece em `tenant_memberships`.
9. Cada visualização e tentativa de operação relevantes deixam registros atribuíveis à identidade real da plataforma.
10. Para edição: aprovação explícita do tenant e alteração de produto de teste confirmada no painel real, auditada e bloqueada após revogação.

## 6. Sequência de implementação

1. **PR de infraestrutura de sessão:** migration aditiva de sessões/handoff auditados (após checks DEV), backend de autorização; testes de segurança, sem deploy/migration automática.
2. **PR de integração com merchant-web:** handoff, cookie seguro, proxy/guards, contexto assistido no `MerchantAdminShell`, **banner persistente e navegação REAL**. E2E com usuário platform owner e tenant.
3. **PR de edição consentida:** aceite pelo estabelecimento, autorização granular no catálogo e auditoria transacional; testes conectados e homologação.

**A PR #38 e a rota `owner-workspace` não satisfazem este escopo; elas podem continuar como ferramenta de diagnóstico auxiliar até esta substituição ficar pronta.**

Sem aprovação específica, nenhum passo executa migrations, alterações financeiras, merge, deploy, ou inclusão de usuários em tenant.

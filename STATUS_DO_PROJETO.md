# STATUS DO PROJETO — Plataforma SaaS de Gestão para Delivery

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

## Fase 03C.0 — planejamento UX/UI (07/11/2026)

Planejamento documental preparado em `docs/03c/` e roadmap consolidado em `docs/ROADMAP.md`. Nenhuma implementação da 03C foi iniciada; não houve mudança de código comercial, migration, dados, configuração remota ou merge. As subfases 03C.1–03C.6 aguardam revisão e aprovação explícita do plano.

# REGISTRO DE DECISÕES ARQUITETURAIS (ADRs)

---

## ADR 001: Adoção de Monorepo com Turborepo e pnpm
- **Status:** Aprovado
- **Contexto:** A plataforma possui múltiplas aplicações (Admin, Merchant Web, Storefront, API, Worker) que compartilham modelos de dados, regras de validação, autenticação e componentes visuais.
- **Decisão:** Utilizar Monorepo gerenciado por pnpm workspaces e orquestrado por Turborepo.
- **Consequências:**
  - *Positivas:* Compartilhamento imediato de código sem publicação de pacotes NPM privados; build incremental e cache inteligente; refatorações seguras de contratos em todo o ecossistema.
  - *Negativas:* Necessidade de configuração cuidadosa de workspaces e scripts de inicialização.

---

## ADR 002: Backend em Monólito Modular com NestJS
- **Status:** Aprovado
- **Contexto:** A separação prematura em microsserviços introduziria custos de orquestração, latência de rede e complexidade de transações distribuídas antes da plataforma atingir tração comercial.
- **Decisão:** Desenvolver o backend como um Monólito Modular utilizando NestJS. Cada módulo (`tenants`, `stores`, `orders`, `catalog`, `entitlements`) possui limites de domínio claros, repositories e serviços independentes.
- **Consequências:**
  - *Positivas:* Alta coesão, simplicidade operacional, transações ACID nativas de banco de dados e facilidade de deploy. No futuro, módulos com carga assimétrica podem ser desacoplados sem reescrita de código.
  - *Negativas:* Requer disciplina arquitetural contínua para evitar dependências circulares entre módulos.

---

## ADR 003: PostgreSQL com Row Level Security (RLS) via Supabase
- **Status:** Aprovado
- **Contexto:** Em um SaaS gastronômico, o vazamento de dados entre empresas contratantes é a falha de segurança mais grave. Depender unicamente de filtros manuais na camada de aplicação é vulnerável a esquecimentos em queries.
- **Decisão:** Implementar Row Level Security (RLS) nativo no PostgreSQL via Supabase como barreira intransponível a nível de engine do banco de dados, complementada por validação de sessão e memberships na API.
- **Consequências:**
  - *Positivas:* Segurança garantida mesmo se houver uma falha de query na aplicação; modelo robusto de permissões; integração com Supabase Auth.
  - *Negativas:* Necessidade de funções `SECURITY DEFINER` protegidas para prevenir recursão infinita ao consultar membros de tenants.

---

## ADR 004: Padrão Estrito de Modais para Criações e Cadastros
- **Status:** Aprovado
- **Contexto:** O ambiente de food service é dinâmico. O operador de restaurante precisa cadastrar um produto, editar um complemento ou abrir uma loja sem ser redirecionado para outra página, perdendo o contexto de navegação.
- **Decisão:** Padronizar todos os formulários rápidos de adição/cadastro em Modais (`ModalForm` / `Dialog`) acessíveis, responsivos e com validação inline.
- **Consequências:**
  - *Positivas:* Navegação fluida, preservação do contexto da tela atual, redução de cliques e tempo de carregamento de páginas.
  - *Negativas:* Requer cuidado em telas mobile (onde o modal deve se comportar como um drawer ou bottom sheet) e formulários excessivamente longos (que devem ser divididos em etapas/tabs).

---

## ADR 005: Temas Light e Dark Nativos desde o Primeiro Dia
- **Status:** Aprovado
- **Contexto:** Operadores de cozinha ou caixa trabalham frequentemente em ambientes com baixa ou alta iluminação. Oferecer suporte posterior a Dark Mode costuma gerar retrabalho imenso e inconsistência visual.
- **Decisão:** Utilizar tokens de cores HSL semânticos em Tailwind CSS gerenciados por `next-themes`, tornando o suporte a Light e Dark Mode nativo e obrigatório em todo componente criado no `@saas/ui`.
- **Consequências:**
  - *Positivas:* Zero retrabalho visual futuro; consistência de acessibilidade e experiência profissional.
  - *Negativas:* Obrigatoriedade de nunca usar cores hexadecimais fixas nos componentes.

---

## ADR 006: Sistema de Entitlements no Backend e Frontend
- **Status:** Aprovado
- **Contexto:** A monetização do SaaS é baseada em planos e módulos opcionais (ex: PDV, KDS, Gestão Financeira). Esconder apenas itens de menu no frontend é inseguro.
- **Decisão:** Implementar um serviço de Entitlements centralizado com Decorators e Guards no backend NestJS (`@RequireModule('pos')`) e componentes condicionais no frontend (`<FeatureGate module="pos">`).
- **Consequências:**
  - *Positivas:* Impossibilidade de burlar limites comerciais via chamadas diretas de API; governança comercial unificada.
  - *Negativas:* Toda nova funcionalidade deve ser associada a um identificador de módulo no catálogo.

---

## ADR 007: ThemeProvider como Wrapper Local no merchant-web

- **Status:** Aprovado
- **Contexto:** `@saas/ui` é compilado para CJS via `tsc`. O pacote `next-themes` exporta seu `ThemeProvider` via `export default`, que ao ser transpilado para CJS e reexportado pelo `@saas/ui`, resulta em `undefined` quando processado pelo bundler do Next.js (que usa ESM internamente). Isso causava erro de SSR: "Element type is invalid: got `undefined`".
- **Decisão:** Criar um `ThemeProvider` local em `apps/merchant-web/src/components/theme-provider.tsx` que importa diretamente `{ ThemeProvider }` de `next-themes` sem passar pelo `@saas/ui`. O `@saas/ui` mantém apenas o `useTheme` re-exportado para uso em componentes cliente.
- **Consequências:**
  - *Positivas:* Resolve o problema de SSR de forma cirúrgica sem alterar a estrutura do Design System.
  - *Negativas:* Duplicação mínima do wrapper em cada app Next.js; documentar como padrão obrigatório para novas apps.

---

## ADR 008: `"lib": ["ES2022"]` na API NestJS (excluir DOM)

- **Status:** Aprovado
- **Contexto:** O TypeScript inclui `lib.dom.d.ts` por padrão em projetos sem `lib` explícito. Isso declara uma interface global `Permissions` (Navigator Permissions API) que colidia com o objeto `Permissions` do pacote `@saas/permissions` nos arquivos de teste, gerando erro `TS2451: Cannot redeclare block-scoped variable`.
- **Decisão:** Adicionar `"lib": ["ES2022"]` ao `tsconfig.json` da API, explicitamente excluindo `lib.dom.d.ts`. APIs de browser não são relevantes para o contexto do servidor NestJS.
- **Consequências:**
  - *Positivas:* Elimina colisões de tipos; o tsconfig fica semanticamente correto (servidor não usa APIs de DOM).
  - *Negativas:* Se algum tipo de DOM for necessário futuramente (improvável em API NestJS), precisará ser adicionado explicitamente.

---

## ADR 009: `"esModuleInterop": true` na API NestJS

- **Status:** Aprovado
- **Contexto:** O NestJS compila para CommonJS (`"module": "commonjs"`). O runner de testes usa `node --test dist/*.test.js`. Os testes importam `node:assert/strict` via `import assert from 'node:assert/strict'` (default import). Sem `esModuleInterop: true`, o TypeScript compila para `require('node:assert/strict').default`, que é `undefined` (o módulo não tem propriedade `default`), causando `TypeError: Cannot read properties of undefined`.
- **Decisão:** Adicionar `"esModuleInterop": true` ao `tsconfig.json` da API. Com esta flag, o compilador gera um helper `__importDefault` que trata corretamente módulos CJS sem `default` export.
- **Consequências:**
  - *Positivas:* Compatibilidade correta entre sintaxe ESM de imports e módulos CJS nativos do Node.js.
  - *Negativas:* Nenhuma negativa relevante; esta é a configuração padrão recomendada pelo NestJS CLI.

---

## ADR 010: Substituição de Turbo CLI por `pnpm -r run`

- **Status:** Aprovado
- **Contexto:** O binário `turbo` para Windows (versão disponível no ambiente) falha com exit code `-1073741515` (STATUS_DLL_NOT_FOUND ou equivalente Win32) ao tentar executar qualquer comando. O problema está na versão específica do binário para esta plataforma.
- **Decisão:** Substituir todos os comandos `turbo run build/test` por `pnpm -r run build/test` nos scripts do `package.json` raiz e na documentação. O `pnpm -r` executa recursivamente em todos os workspaces, cumprindo a mesma função de orquestração.
- **Consequências:**
  - *Positivas:* Build e testes funcionam sem erros; sem dependência de binário nativo problemático.
  - *Negativas:* Perde-se o cache inteligente do Turborepo e a execução paralela otimizada por grafo de dependências. Pode ser revisado quando uma versão compatível do Turbo estiver disponível.

---

## ADR 011: Catálogo compartilhado por tenant e acesso mediado pela API

- **Status:** adotado na Fase 02A, com interface e testes ainda parciais.
- **Decisão:** produtos e grupos pertencem ao tenant; preço substituto e disponibilidade são definidos por loja/variação. Chaves compostas preservam o tenant em cada relação. Valores financeiros são centavos inteiros BRL. O RBAC continua em `@saas/permissions` e o entitlement é `catalog`.
- **Acesso:** as sete tabelas de catálogo têm RLS sem policies e nenhum privilégio para `anon`/`authenticated`. O aviso do Advisor é aceito deliberadamente porque essas tabelas não são destinadas à Data API; a API privilegiada deve sempre aplicar guards e escopo do tenant. Imagens ficam em bucket privado e usam URLs assinadas de curta duração.
- **Consequências:** o catálogo não pode ser consultado diretamente pelo cardápio público; uma futura interface pública exigirá autorização e publicação próprias. O uso de service role torna obrigatórios testes de isolamento em cada novo endpoint. Limpeza de objetos após falha no Storage deve ser operacionalizada antes de produção.

## ADR 012: Fila persistida para limpeza de imagens do catálogo

- **Status:** adotado; processamento periódico na API e reprocessamento manual disponíveis.
- **Decisão:** registrar caminhos novos antes do upload e caminhos substituídos por trigger transacional. A API consulta referências antes de usar a Storage API e registra falha, próxima tentativa e limite de cinco tentativas. Caminhos e estado só são acessíveis pela API autorizada.
- **Limitações:** o processamento ocorre apenas enquanto a API estiver ativa e tarefas que falham cinco vezes exigem investigação administrativa. A descoberta de objetos antigos oferece cursor de continuação, validado em teste unitário com 5.100 objetos simulados. A falha simulada foi exercitada com banco e Storage reais; duas instâncias do processador foram testadas simultaneamente em desenvolvimento.

---

## ADR 012: Shell administrativo e a??es t?cnicas segregadas

- **Status:** Aprovado para a Fase 02A.2.
- **Contexto:** A p?gina ?nica do cat?logo misturava tarefas comerciais com rotinas de manuten??o e dificultava opera??es multi-loja.
- **Decis?o:** Compartilhar shell e contexto autenticado, dividir apresenta??o por produtos, categorias e complementos e manter tamanhos e associa??es no contexto do produto. Mostrar apenas navega??o autorizada e m?dulos ativos. Reservar a manuten??o de Storage a uma permiss?o espec?fica, verificada no backend para owner, admin e super_admin.
- **Consequ?ncias:** Menor carga operacional e separa??o entre com?rcio e manuten??o, mantendo API e banco. O estado da sele??o no navegador ? apenas conveni?ncia e n?o substitui a autoriza??o do servidor. A contagem de op??es e tamanhos requer consultas adicionais por p?gina e deve ser monitorada conforme o volume crescer.

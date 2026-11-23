# MVP-15B — Inspeção aprofundada e Acesso Assistido ao Estabelecimento

## Contexto da homologação

Após o MVP-15, o proprietário da plataforma consegue ver dados básicos de lojas e dos pedidos recentes no Super Admin, mas não consegue investigar o catálogo ou ajudar o lojista a configurar produtos sem utilizar credenciais do próprio estabelecimento.

A correção do MVP-15 da PR #37 restaurou a consulta de entitlements/assinatura Enterprise no Business Plane. O suporte assistido deve **preservar** o isolamento entre Control Plane e Business Plane.

## Entrega 15B.1 — Diagnóstico aprofundado no Super Admin (esta PR)

- Mantém a inspeção da PR #36, que exige `platform_owner` e MFA AAL2 validado pelo backend.
- Após justificar e iniciar a inspeção original, a tela do tenant exibe um workspace **somente-leitura** com:
  - Produtos do catálogo;
  - Categorias;
  - Grupos de complementos;
  - Cupons;
  - Pedidos recentes (sem nome, telefone ou endereço do cliente).
- Cada aba consulta dados reais com `tenant_id` obrigatório; cupons/pedidos têm filtro por unidade, com validação de pertencimento da loja ao tenant.
- Pesquisa por nome, paginação `limit <= 50` e `offset <= 10000`; os controles da UI usam páginas de 20 registros. Não há `select('*')` nem consultas de registros sensíveis.
- Cada consulta exige novamente token autenticado, papel `platform_owner`, AAL2 e justificativa; falhas de consulta ou do registro de auditoria bloqueiam a resposta.
- A sessão de inspeção não cria `tenant_memberships`, não assume identidade do lojista, não concede privilégios de escrita e não altera o fluxo de grants da equipe de suporte.
- **Não é ainda a interface completa do merchant-web.** É a primeira fatia funcional para investigar falhas operacionais, reutilizando autenticação e auditoria existentes. Não declarar como acesso assistido com edição concluído.

## Entrega 15B.2 — Arquitetura aprovada para futura assistência com edição

Objetivo: o operador autorizado do PedeHub conseguir criar/editar um produto, categoria, complemento ou configuração específica na mesma experiência operacional, **sem conhecer ou utilizar a senha do lojista**.

### Princípios não negociáveis

1. **Sem impersonação.** A identidade autenticada continua sendo o usuário interno `platform_users`. Não emitir sessão de Auth que aparente pertencer ao lojista, não criar membership disfarçado e não compartilhar tokens ou senhas.
2. **Consentimento real do tenant para escrita.** O responsável `owner/admin` do estabelecimento confirma um pedido de assistência vinculado à sua empresa e, quando possível, a um chamado. O `platform_owner` pode inspecionar diretamente de forma read-only, mas **não pode autorizar unilateralmente escrita** em dados do lojista.
3. **Escopo mínimo.** Na fase inicial de edição, permitir somente `catalog:create`, `catalog:update`, `catalog:modifiers:manage` e upload de imagens do catálogo. Escopo vinculado a `tenant_id`, `store_id` quando aplicável, ticket, operador e expiração curta (proposta: até 30 minutos por sessão).
4. **Segurança em cada requisição.** Uma nova guarda e serviço dedicado de delegação verificam: JWT de plataforma, AAL2, status do colaborador, concessão válida/não revogada, aceite do tenant, ação na allowlist e tenant/loja do recurso. O frontend não é autoridade para permissões.
5. **Auditoria transacional.** Cada escrita identifica operador, consentimento do tenant, entidade, ação, horário e correlação, com `before/after` sem segredos. A alteração não pode ser confirmada ao cliente se o evento de auditoria obrigatório falhar; para a escrita, desenhar transação/RPC ou mecanismo durável que evite persistir mutação sem auditoria.
6. **Revogação imediata.** O tenant poderá encerrar a assistência antes do prazo; o operador poderá sair e o sistema bloqueará novas ações no mesmo instante. Logout e revogação da plataforma invalidam o contexto.
7. **Exclusão explícita de operações de alto risco.** Não habilitar via suporte assistido: movimentação financeira, pagamento, reembolso, dados bancários, assinaturas SaaS, troca de permissões, senhas, tokens de integração, dados pessoais não essenciais, ou alterações em pedidos já realizados.
8. **Sem trust em cabeçalhos forjáveis.** `x-tenant-id`, `x-store-id`, localStorage e parâmetros de rota não concedem permissão. O backend deriva o escopo efetivo da concessão assinada/validada no banco.

### Modelo de dados recomendado (não criado nesta PR)

Criar migration aditiva própria, após inventário e backup DEV, com `support_assistance_requests` e `support_assistance_sessions` (ou equivalentes). Campos propostos: tenant, loja, ticket, solicitante interno, aprovador do tenant, escopos autorizados, justificativa, criação, início, expiração, revogação, status, versão/concurrency token, correlationId e trilha de consentimento.

O `support_access_grants` atual mantém `CHECK (scope = 'read_only')` e proíbe autoaprovação. **Não** afrouxar essa constraint para incluir edição sem uma migration e análise específica. O aceite pelo tenant não substitui a segregação para concessões de suporte existentes.

### Arquitetura da API e interface (futura)

- Não permitir a passagem do `platform_owner` pelos atuais `TenantGuard`/`StoreGuard` como se tivesse membership: isso quebraria a separação existente.
- Criar rotas dedicadas e com allowlist de operações de catálogo, por exemplo `/platform/assistance/sessions/:sessionId/catalog/*` (padrão orientativo, não implementado).
- Compartilhar casos de uso/validações do catálogo entre painel comum e rotas de assistência sem duplicar regras de preço ou publicar produtos indevidos.
- Abrir uma área de **Painel Assistido** com banner permanente exibindo tenant, loja, operador, escopo e contador de expiração. Exibir somente ações permitidas.
- Colocar o aceite dentro do painel do tenant, com botão **Autorizar assistência**, resumo granular das operações e **Revogar agora**.
- Não transportar JWT de plataforma para o `merchant-web` através de URLs, localStorage ou parâmetros de redirecionamento. Usar fronteira própria de autenticação de plataforma nas telas assistidas.

### Critérios de aceite para a entrega 15B.2

- Um tenant solicita ajuda para configurar seu cardápio; operador abre solicitação e tenant autoriza uma sessão de 30 minutos.
- Operador cadastra um produto de teste na unidade aprovada; os registros e o histórico preservam sua identidade real, e o produto aparece para o tenant.
- A mesma sessão não consegue acessar outro tenant/loja ou executar ações fora do catálogo; operações financeiras retornam 403.
- Revogar/expirar a sessão bloqueia imediatamente leitura/escrita assistida e um refresh ou nova aba não estende o acesso.
- Tenant não consegue autorizar acesso em nome de outro tenant, e o operador não consegue aprovar seu próprio consentimento.
- Cobertura de testes unitários, integrados ao Supabase DEV e E2E reais, incluindo idempotência, corrida revogação/escrita e falha de auditoria.

## Operação, rollout e reversão

**Nesta PR:** sem migration, sem alteração de banco, sem geração de faturas e sem deploy automático. Validar build, testes offline, RBAC/MFA/tenant scoping e experiência no navegador em DEV antes de merge. Em caso de rollback, reverter código apenas; os dados existentes não mudam.

**Na fase de escrita:** manter feature flag desligada por padrão até migrar DEV de forma controlada, concluir E2E com tenant real e validar segurança transacional. Nenhuma promoção do banco ou ativação de escrita por implantar a fase 15B.1.

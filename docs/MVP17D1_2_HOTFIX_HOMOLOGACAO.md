# MVP-17.1.2 — Hotfix de homologação humana

O proprietário aprovou a performance publicada sobre `d2e0471` e autorizou squash merge após CI verde e publicação. SHA integrado, CI e deployments serão vinculados à PR do hotfix, distinguindo validação local de publicação.

## Causas e correções

- `SIGNED_IN` invalidava contexto e ativava loading para a mesma identidade; outro listener de online também provocava carregamento de primeiro plano. Isso desmontava formulários. Reprodução com sessão real e evento da SDK perdeu o rascunho antes da correção. A simples troca de abas isolada no Chromium não reproduziu automaticamente a perda.
- Revalidação da mesma identidade agora ocorre em segundo plano, deduplicada por geração, credencial, tenant e loja, sem recriar QueryClient. Respostas antigas são descartadas; 401 de credencial anterior à renovação não derruba a sessão renovada. Logout, mudança real de identidade e revogação atual/assistida continuam bloqueando o contexto. Falha transitória mantém somente contexto já verificado, com aviso. Sem persistência genérica de formulários.
- `GET /api/tenants/current` falhava com `PGRST201`: duas foreign keys de subscriptions para plans tornavam ambíguo o relacionamento embutido. O tenant autenticado existia. Empresa não usa assinatura/plano, que possuem endpoints próprios. A consulta seleciona somente as colunas de tenant já consumidas. Ausência real retorna 404; falha de banco retorna 500 com log restrito ao código sanitizado.
- RBAC, RLS, headers de escopo, concorrência otimista e auditoria preservados. Sem migration ou configuração remota.

## Evidências locais

- Instalação frozen, build do monorepo, `pnpm test`, documentação de ambiente e `git diff --check` aprovados. Regressões cache/sessão: 19/19; settings: 13/13.
- Navegador com API local e Self-Hosted: impressora e produto preservados em três trocas de aba cada, refetch e rajada de eventos deduplicada em uma revalidação, sem reset.
- Sessão real: SIGNED_IN e refresh da mesma identidade preservam rascunho; mudança real de identidade o descarta. Testes cobrem logout, expiração, revogação assistida e respostas antigas.
- Empresa: 200 e tenant correto, leitura conforme RBAC, escrita negada a não proprietário/outro tenant, atualização autorizada auditada e versão antiga 409. Interface leu/salvou. Alteração reversível apenas em fixture existente de teste, restaurada com CAS e auditoria; sem novos tenants/memberships.
- [Evidências sanitizadas](evidence/mvp17.1.2/hotfix-homologation.json). Sem tokens, cookies, identificadores ou dados cadastrais.

## Encerramento

Após CI, merge, deploy e smoke publicado aprovados, encerrar MVP-17.1.2 e sincronizar Trello. Preservar Self-Hosted oficial DEV, Cloud para recuperação, runtime, keyring, credenciais, flags financeiras desligadas e backups. MVP-17.2 — Pizzas fracionadas disponível para autorização própria; não iniciado. Sem novos benchmarks, auditorias de infraestrutura ou homologação financeira.

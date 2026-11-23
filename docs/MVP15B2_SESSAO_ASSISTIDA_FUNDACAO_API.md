# MVP-15B.2 — Fundação de sessões assistidas (entrega técnica, sem interface)

## Propósito e limites

Esta PR implementa apenas **sessões administrativas temporárias, segregadas da identidade do lojista**. Ela não abre o merchant-web, não mostra o banner vermelho e não libera edição. O requisito principal do usuário continua sendo **navegar o PAINEL REAL do tenant**, não visualizar listas no Super Admin.

A arquitetura da integração de interface está definida em `docs/MVP15B2_SESSAO_ASSISTIDA_PAINEL_REAL.md` e será implementada em PR seguinte.

## Alterações incluídas

- Migration aditiva `20261123120000_mvp15b2_platform_assisted_sessions.sql`:
  - Tabela `platform_assisted_sessions` isolada pela plataforma (RLS ativo, sem grants diretos a `anon`/`authenticated`);
  - Escopo congelado em `read_only`, proprietário autenticado, tenant e loja opcionais;
  - Duração máxima fixa de 15 min, handoff válido por até 60 segundos, uso único;
  - Segredos de handoff/sessão persistidos **apenas por SHA-256** (secrets gerados pelo Node com CSPRNG de 256 bits);
  - `start`, `exchange`, `validate`, `revoke by owner` e `exit by token` como RPCs transacionais `SECURITY DEFINER`, concedidas apenas a `service_role`;
  - Auditoria no **mesmo commit SQL** da criação, troca, validação e revogação.
- Serviço `PlatformAssistanceService`:
  - `startOwnerReadOnly` exige `platform_owner` e MFA AAL2 verificado pelos guards;
  - As operações públicas de gateway dependem obrigatoriamente de `ASSISTANCE_GATEWAY_SECRET` **somente de servidor**, mínimo 32 caracteres, conferido com comparação em tempo constante;
  - Erros do banco e de auditoria resultam em negação explícita. Nenhuma fallback de associação ao tenant.
- Endpoints `POST`:
  - `/api/platform/assistance/sessions` (JWT do Super Admin + permissão + AAL2);
  - `/api/platform/assistance/sessions/:sessionId/revoke` (JWT do Super Admin + permissão + AAL2);
  - `/api/platform/assistance/gateway/exchange` (chave de gateway server-to-server + handoff code no corpo);
  - `/api/platform/assistance/gateway/context` (chave gateway + bearer token de sessão);
  - `/api/platform/assistance/gateway/exit` (chave gateway + bearer token de sessão).
- Todos usam `Cache-Control: no-store`; troca de segredo usa `Referrer-Policy: no-referrer`.
- Testes unitários para MFA, validação estrita, ausência de token em SQL, falhas de auditoria, contexto, encerramento e autenticação do gateway.

## Dependências e rollout

1. **Não fazer deploy do backend até a migration ter sido validada e aplicada em DEV, após backup e pré-checks.** As rotas novas dependem das RPCs e falhariam em 500 sem elas; mesmo assim não existe alteração nas rotas atuais do lojista.
2. Não há habilitação automática do novo acesso, porque **não há interface de início nem troca de handoff no merchant-web**.
3. Quando chegar a fase de integração, configurar um segredo compartilhado forte gerado pelo sistema de segredos (sem colocá-lo no código, chat, commits ou variáveis `NEXT_PUBLIC_*`) em ambos servidores: gateway Next.js do `merchant-web` e API no Dokploy. A ausência do segredo **mantém a função do gateway desabilitada**.
4. O futuro `merchant-web` receberá o código por POST com proteção Origin/CSRF e, pelo servidor, chamará `/gateway/exchange`. A resposta `sessionToken` deve virar cookie **HttpOnly/Secure/SameSite**; nunca `localStorage`, query string, browser fetch direto ou Supabase Auth do tenant.
5. O futuro gateway deve validar cada recurso e autorização de leitura no backend, inclusive auditoria por consulta; `/gateway/context` sozinho **não concede permissão para as APIs atuais**.
6. A edição exigirá migration de consentimento do tenant, escopos de escrita e auditoria transacional; esta entrega proíbe escrita.

## Pré-checks de DEV (antes de autorizar aplicação da migration)

- Comparar o histórico de migrations no Supabase Cloud DEV `zuysaglsyixtxszmrlex` com o repo, confirmar que `#39` é a última migration registrada e que não houve novas migrations paralelas.
- Confirmar backup e teste de restauração (sem eliminar fixtures existentes).
- Revisar definições de `public.stores(tenant_id,id)`, `platform_users`, `platform_audit_logs` e privilégios `service_role`.
- Aplicar exclusivamente a migration nova no DEV com aprovação específica; jamais usar instância self-hosted como se fosse o Cloud DEV.
- Executar testes SQL conectados: criação válida, tenant/loja estrangeiro, token duplicado/replay, expiração, revogação, `session_revoked_after`, operador desativado, falha forçada de audit, concorrência na troca e ausência de grants para `anon`/`authenticated`.
- Testar com fake tenants, sem clientes reais, e sem quaisquer operações de pagamento.

## Condição para próxima PR funcional

A próxima PR deverá entregar o login assistido no **merchant-web real**: botão `Acessar painel do cliente` no Super Admin, handoff POST de um uso, cookie HttpOnly, middleware e shell compatíveis, banner global persistente e navegação real em `/dashboard`, `/catalog`, `/orders` etc. Modo somente-leitura obrigatório em todas as APIs. Não considerar esta PR (somente API e banco) como conclusão do requisito visual.

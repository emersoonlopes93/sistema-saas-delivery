# MVP-15B.2 — Homologação controlada de sessão assistida no merchant-web real

## Escopo entregue nesta PR
A PR conecta o botão existente do Super Admin ao **mesmo** `apps/merchant-web` utilizado pelo restaurante. Não cria painel alternativo e não usa login ou membership do lojista para representar o operador.

- Abertura somente por `platform_owner` com MFA AAL2, loja ativa e justificativa, por `POST /api/platform/assistance/sessions`.
- Handoff por formulário POST (código único de 60 s, **nunca URL**), `Origin` estritamente comparado com `ASSISTANCE_PLATFORM_ORIGIN`.
- Servidor do merchant-web troca o código com `ASSISTANCE_GATEWAY_SECRET` via API e grava cookie de assistência `HttpOnly`, `Secure` em produção, `SameSite=Lax`, limitado ao host, com expiração de 15 min.
- Contexto independente `assisted_platform_actor`, banner vermelho persistente no shell real, navegação usando componentes existentes. Nenhum JWT Supabase do comerciante é alterado.
- Leitura **exclusivamente** de dashboard operacional, catálogo (produtos, categorias e grupos), pedidos com projeção explícita de campos não pessoais e informações básicas da unidade e assinatura. Outras áreas do sidebar ficam fora do modo assistido inicial.
- API revalida, audita, restringe tenant/loja e entitlements antes de cada leitura. O gateway oferece somente `GET` e não fornece método de escrita.
- O botão `Sair do acesso` chama revogação servidor-servidor, limpa o cookie e retorna a uma origem fixa do Super Admin.

### Limitações assumidas

Esta entrega **não** libera automaticamente todos os módulos do merchant-web: estoque, marketing, financeiro, operações de caixa/PDV, pagamentos, integrações, suporte e ferramentas administrativas precisam de revisão separada de read models, privacidade e autorizações. Não afirmar que a navegação completa está homologada.

A sessão assistida **não** habilita edição consentida de produtos; isso será objeto de uma futura PR com consentimento do tenant e auditoria transacional.

## Variáveis necessárias no deploy coordenado

| Local | Nome | Valor esperado |
| --- | --- | --- |
| API NestJS (Dokploy) | `ASSISTANCE_GATEWAY_SECRET` | Chave de alta entropia compartilhada somente entre servidores |
| merchant-web (Vercel) | `ASSISTANCE_GATEWAY_SECRET` | Mesmo segredo, variável **privada**, nunca `NEXT_PUBLIC_` |
| merchant-web (Vercel) | `ASSISTANCE_API_URL` | URL HTTPS absoluta da API terminando em `/api`; opcional se `NEXT_PUBLIC_API_URL` correto |
| merchant-web (Vercel) | `ASSISTANCE_PLATFORM_ORIGIN` | Origem HTTPS exata do Super Admin, sem path |
| platform-admin (Vercel) | `NEXT_PUBLIC_MERCHANT_WEB_URL` | Origem HTTPS do painel real, somente URL pública |

Não preencher os valores reais em GitHub, ChatGPT, logs ou documentação. Ausência/erro de segredo ou origem deve falhar sem acesso.

## Gate de validação antes de merge ou deploy

1. CI da PR no commit final: `pnpm -r build`, todos os testes offline, lint/ambiente.
2. QA local com backend e frontends configurados em ambientes adequados, contra **somente tenant fixture**, não dados reais:
   - `platform_owner` com MFA AAL2 inicia acesso e recebe o **painel real** `/dashboard` sem login do lojista;
   - banner vermelho continua visível ao navegar `/catalog/products`, `/catalog/categories`, `/catalog/modifiers` e `/orders`;
   - telas consultam os serviços reais e mostram tenant/loja corretos; pedidos **não exibem nome, telefone ou endereço do cliente**;
   - tentativa de `POST`, `PUT`, `PATCH` ou `DELETE` via interface/cURL sobre rota assistida retorna erro; nenhuma alteração no banco;
   - `storeId` e `tenantId` forjados nos headers ou localStorage não mudam a sessão;
   - acesso a outro tenant/loja ou a um módulo não contratado falha;
   - código de handoff expirado ou reutilizado é rejeitado; POST de origem estranha ou sem `Origin` falha;
   - múltiplas abas compartilham revogação imediata: depois de `Sair`, atualizar uma aba antiga não retorna dados;
   - revogar operador, expirar a sessão ou desativar loja bloqueia novas consultas; falha da auditoria bloqueia leitura;
   - fluxo de cliente **normal** continua funcionando e permanece logado após o encerramento assistido;
   - nenhuma `tenant_memberships` foi criada para o operador da plataforma.
3. Revisão de segurança independente: CSRF, SSRF, XSS, replay, TTL, read whitelist, supressão de PII, cache e entitlements.
4. Configuração de secrets validada **antes** de publicar os frontends e backend, com deploy coordenado e rollback previsível.

**Nesta PR:** sem merge, deploy, escrita no Supabase, pagamentos, assinaturas ou edição de catálogo sem autorização específica.

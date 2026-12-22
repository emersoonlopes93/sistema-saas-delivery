# MVP-16E — Site comercial e conversão

Candidato desenvolvido sobre a árvore verificada da main `0583d46e60c741e0858e587ff2d0d17a01dbd410` (PR #113), sem migration e sem alteração de produção.

## Entrega e limites

- Landing page responsiva, marca existente, navegação por âncoras, apresentação dos módulos e segmentos, demonstração **ilustrativa** (dados fictícios), perguntas frequentes e CTAs canônicos de cadastro/login. Sem depoimentos, promessas de faturamento ou preços inventados.
- `GET /api/public/commercial/plans`: consulta somente leitura, com filtros na consulta e validação da projeção para planos ativos, mensais, públicos e vigentes. Não retorna IDs administrativos, auditoria, usuários, tenants, assinaturas ou configurações financeiras privadas. Reutiliza rate limit público existente. Sem nova ACL ou RPC.
- Termos publicados, faixas, adicionais, limites e módulos do plano alimentam a página. Regras de cálculo reaproveitam os contratos e funções existentes. Sem preços hardcoded; ausência/erro não exibe catálogo de exemplo. Sem cache persistente de preços.
- Simulação informativa client-side: inclui faixas, faturamento agregado por canal, descontos, fretes, estornos, taxas, excedentes e adicionais informados; assume pedidos entregues/pagamentos confirmados; não é conciliação por pedido nem contratação. Tarifas externas e comissões Pix não são incluídas; métrica de uso Pix exige conciliação. Sem criação de assinatura, transação ou aceite comercial.
- O cadastro existente permanece preservado. Seleção e contratação persistente, redesign de cadastro, onboarding/CRM são MVP-16F. Importação de catálogo (MVP-16G) e automações comerciais (MVP-16H) permanecem planejadas. Não anunciar iFood ou IA como já homologados. Canal de contato comercial e imagens reais do produto dependem de dados/artefatos comerciais aprovados pelo proprietário.

## Gates

1. CI e revisão do candidato; teste local com fixture sintética sem escrita externa.
2. Merge autorizado separadamente. Não há migration (DEV/PROD permanecem 79/79 conforme relato).
3. Publicação DEV de API e Merchant Web; validar planos públicos/privados e simulação com configuração DEV. Não alterar flags, planos ou preços reais sem autorização.
4. Publicação PROD coordenada API e Merchant Web mediante autorização; conferir domínios canônicos, tenant existente, login e comportamento caso API indisponível.
5. Piloto comercial após validar disponibilidade dos recursos e condições comerciais.

## Teste local

`pnpm --filter @saas/contracts build`, `pnpm --filter @saas/api build`, `node --test apps/api/dist/commercial.service.test.js`.
Teste UI isolado: `NEXT_PUBLIC_API_URL=http://127.0.0.1:4310/api pnpm --filter @saas/merchant-web build` seguido de `node scripts/mvp16e-commercial-site-e2e.cjs` (Chromium local, CHROMIUM_PATH opcional). Jamais publicar o build com endpoint fixture.

### Evidência local

- Build contracts, API e Merchant Web: aprovados.
- Contratos: 132/132. Testes do endpoint e inventário de autorização: 6/6 após inclusão da rota pública na allowlist explícita.
- SSR com fixture HTTP local: catálogo, ausência de planos e indisponibilidade renderizados corretamente.
- Regressão API completa inicial: 577/582, incluindo a rota ainda não inscrita na allowlist (corrigida e revalidada). Falhas restantes em Web Push (DNS externo indisponível nesta execução) e pipeline de settings (socket local encerrado; também reproduzido isoladamente). CI no ambiente oficial é gate obrigatório.
- E2E Chromium interativo não executado: wrapper instalado, binário ausente no executor. Script preparado para reexecução com navegador funcional; `MVP16E_HTTP_ONLY=true` executa apenas SSR. Validação visual em 390px e desktop continua pendente.

# MVP-16F — Cadastro, configuração inicial e acompanhamento de novos cadastros (candidato)

## Escopo implementado

- **Cadastro (`/signup`):** interface responsiva (desktop e mobile), acessível, com toggle de visualização de senha, confirmação de e-mail, fluxos de convite (`?next=`) e proteção contra exposição de dados preservados. A opção de receber ajuda por e-mail (`merchant_contact_opt_in`) é voluntária e claramente opcional.
  - **Avaliação de consentimento e identidade:** `merchant_contact_opt_in` e `signup_source` gravados em `auth.users.raw_user_meta_data` servem apenas como sinalização operacional voluntária do próprio usuário para eventual ajuda manual (sempre condicionada a `email_confirmed_at IS NOT NULL`). Metadados editáveis pelo usuário **não** são usados como prova de identidade nem como prova jurídica de consentimento de marketing; o isolamento contra consumidores, equipe interna e usuários de plataforma é garantido exclusivamente pelas tabelas protegidas (`tenant_memberships`, `store_memberships`, `identity_classifications`, `platform_users`, `consumer_accounts`).
- **Onboarding operacional em três etapas (`/onboarding`):**
  1. Negócio (nome, slug e documento opcional);
  2. Loja e endereço completo (telefone/WhatsApp, cidade, UF, CEP, rua, número e bairro);
  3. Operação (dias da semana, horário de abertura/fechamento, retirada e/ou entrega por bairro com primeiro bairro e taxa inicial, e formas de pagamento no recebimento).
  - A criação do tenant/loja e as configurações iniciais (`store_order_settings`, `stores.settings`, `store_operating_hours`, `store_operating_status.schedule_enforced = true`, e `delivery_zones` + `delivery_area_modes = 'LEGACY'` somente quando entrega está habilitada) ocorrem atomicamente na mesma transação de `public.complete_onboarding`, preservando compatibilidade com clientes legados (sem `setup`) e sem mutar lojas existentes em retries idempotentes.
  - Lojas configuradas somente para retirada não criam `delivery_zones` nem `delivery_area_modes`. Entrega por distância/polígonos, horários individualizados por dia, pagamentos online e importação de catálogo continuam nas telas existentes do gestor e não são marcados como configurados nesta etapa.
- **Rascunho (`/onboarding/draft` e `public.merchant_onboarding_drafts`):**
  - Salvamento automático após pausa de 1,2s e salvamento manual, com controle otimista por revisão (`expectedUpdatedAt` / lock de identidade `pg_advisory_xact_lock`) que evita sobrescrita silenciosa entre dispositivos e oferece botão explícito para recarregar a versão salva em caso de conflito (`409`).
  - Por segurança, senha, telefone, documento e endereço completo (CEP, rua, número e bairro) não são armazenados no rascunho; na retomada o aviso informa explicitamente quais campos devem ser preenchidos novamente.
  - **Retenção e expurgo:** rascunhos são removidos atomicamente na conclusão do onboarding ou na exclusão da conta (`ON DELETE CASCADE`). A tabela inclui índice em `updated_at` (`idx_merchant_onboarding_drafts_updated_at`), mas **não existe ainda rotina periódica automática de expurgo** de rascunhos de contas abandonadas (pendência explícita; janela recomendada de 30–90 dias).
- **Novos cadastros no SaaS Admin (`/leads` e `GET /platform/signup-leads`):**
  - Paginação (`20` itens por página), estágios (`awaiting_confirmation`, `awaiting_setup`, `onboarding_started`), estados de carregamento, vazio, erro com retry e visualização responsiva mobile.
  - Recorte dos últimos 30 dias apenas para cadastros `merchant-web` sem vínculo de empresa/loja, excluindo consumidores, equipe interna, usuários de plataforma, contas excluídas (`deleted_at`) ou banidas (`banned_until`).
  - Exige permissão `platform.tenants.manage` e MFA `aal2` tanto no backend (`@RequirePlatformPermissions` + `@RequirePrivilegedMfa`) quanto na interface.
  - E-mail exibido somente quando confirmado (`email_confirmed_at IS NOT NULL`) e com opt-in voluntário; nenhuma mensagem automática é disparada.
  - **Limitações frente a um CRM completo:** primeira versão operacional somente leitura; não inclui campanhas, disparos automáticos, notas internas, responsáveis, funil editável, tags ou exportação (previstos para fases posteriores / MVP-16H).

## Banco de dados e correção da CI

- **Migration candidata #81:** `supabase/migrations/20261222120000_mvp16f_onboarding_drafts.sql` (anteriormente numerada como #80 antes da integração de `20261222093000_store_operating_hours_closed_by_default.sql` na `main`).
- **Compatibilidade `auth.users`:** colunas gerenciadas pelo GoTrue (`email_confirmed_at`, `deleted_at`, `banned_until`) são lidas de forma fail-closed via `pg_catalog.to_jsonb(u)`, garantindo compatibilidade tanto na imagem bare `supabase/postgres:17.11.0.011` dos testes descartáveis quanto nos ambientes Self-Hosted com GoTrue completo, sem nunca liberar contato ou onboarding sem evidência confiável de confirmação.
- **Segurança/ACL:** RLS ativo em `merchant_onboarding_drafts`; `anon` e `authenticated` sem acesso direto à tabela ou às funções `list_merchant_signup_leads`, `save_merchant_onboarding_draft` e `complete_onboarding_before_setup`.

## Evolução MVP-16F.1 (branch `feat/mvp16f1-onboarding-map-distance-shifts` — migration candidata #82)

- **Etapa 2 ("Sua loja"):** CEP movido para o topo do bloco de endereço (com número ao lado), busca de endereço com autocomplete (`GET /onboarding/address-autocomplete` com rate limit de 30 req/min via `GEOCODING_PROVIDER`), geocodificação (`POST /onboarding/address-geocode`) e mapa interativo MapLibre (`StorePinMap`) com pino arrastável/clicável para ajustar divergências de entrada (esquina/fundos). As coordenadas confirmadas são gravadas em `stores.address` e lidas automaticamente por `DeliveryAreasService.getStoreOrigin`.
- **Etapa 3 ("Operação"):**
  - **Múltiplos turnos por dia:** até 4 turnos no onboarding (ex.: Almoço + Jantar) aplicados aos dias selecionados, validados contra sobreposição no frontend, no `@saas/contracts` e pelas constraints GiST em `store_operating_hours`.
  - **Entregas por bairro ou por faixa de distância:** opção entre `Por bairro` (`LEGACY` + `delivery_zones`) e `Por faixa de distância` (`SHADOW` + `delivery_areas` com `kind = 'distance_band'`, 1 a 5 faixas ancoradas no pino confirmado da Etapa 2), com informativo para regras avançadas (polígonos/exclusões) em **Configurações → Áreas de Entrega**.
- **Migration candidata #82:** `supabase/migrations/20261222180000_mvp16f1_onboarding_distance_and_shifts.sql` — atualiza `public.complete_onboarding(jsonb)` mantendo 100% de compatibilidade retroativa. **Ainda não aplicada em DEV ou PROD** (aguarda CI verde, revisão/merge, pré-check, backup lógico + ensaio fiel e autorização explícita).

## Gates

- **Migration #81 (`20261222120000_mvp16f_onboarding_drafts.sql`, SHA-256 `1c5cba60115bf588d5012c880f68eb06c62498a7e45e9249a7170b5e955be4ab`):** aplicada atomicamente e validada **81/81** no **Supabase Self-Hosted DEV** e no **Supabase Self-Hosted PROD**, após backup lógico + ensaio fiel de restauração com `supabase/postgres:17.6.1.136` (ownership/ACLs preservados) e autorização explícita. Cloud de recuperação permaneceu intocado.
- Próximos gates:
  1. CI integral verde após os refinamentos da PR #117 e merge na `main`.
  2. Deploy coordenado (API Dokploy + Merchant Web + Platform Admin na Vercel) e homologação real.

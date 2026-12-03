# MVP-16D.1 — Relatório Final de Encerramento e Transição

> **Classificação:** **Integrado, Publicado e Homologado Funcionalmente em DEV (`main@ba3365fd21db732be45208edfbebdf51e3e6a749` · `55/55` DEV · Nível 7 na Matriz)** — preservando os 4 gates independentes do `AGENTS.md` (`1. Merge`, `2. Migration remota`, `3. Deploy`, `4. Ativação comercial/financeira`). A homologação funcional concluída não autoriza o gate de ativação comercial/financeira (`APP_ENV=dev`, `WEB_PUSH_ENABLED=false`, `WEB_PUSH_WORKER_ENABLED=false`, `FINANCE_LEDGER_POSTING_ENABLED=false`).

---

## 1. Evidências Oficiais de Integração e Publicação

| Item | Evidência oficial |
|---|---|
| **PR #58** | `MERGED` via Squash and Merge (HEAD revisado `6735b75e2029d288f6f3cd7c04fddf89c3d8da04`) |
| **`main` publicada** | `ba3365fd21db732be45208edfbebdf51e3e6a749` (árvore Git `6d2d704ba1a1cb95204d1890c8be46d8cb0ae8f9`) |
| **GitHub Actions** | CI PR #58 `46937920610` (`SUCCESS`) · CI `main` `47018038414` (`SUCCESS`) |
| **Supabase Cloud DEV** | `zuysaglsyixtxszmrlex` (`55/55`, 0 pendentes, 0 desconhecidas) |
| **Migration #55** | `20261202140000_mvp16d1_branding_asset_cas.sql` (`7.966` bytes LF, SHA-256 `ec9714bb590af5f2fe9dc213f27a4fcf19c3b2989991d978ee4b475cd832a044`) |
| **Backup pré-migration #55** | `C:\Users\emers\Supabase-Backups\MVP16D1-55-20261202-223410` (restaurado e validado em PG 17.11 isolado) |
| **Dokploy API** | `zxLxMY-t9SeH-gOS1rxc4` — `DONE` |
| **Vercel Merchant Web** | `dpl_FXYxVnhb9x2Du9NLBLDUJqd1NYAW` — `READY` (`https://pedehub.vercel.app`) |
| **Vercel Storefront** | `dpl_GgdpCWENx9yJj22i7qZMi1HwcQT3` — `READY` (`https://cardapio-pedehub.vercel.app`) |
| **Vercel Platform Admin** | `dpl_HeJhZs85wZNpJXpuYzG6FZZ1YYnm` — `READY` (`https://pedehub-admin.vercel.app`) |

---

## 2. Separação Explícita de Verificações

### 2.1 Testes Automatizados (Codex / CI)
- Build completo (`13/13` pacotes/apps), testes unitários (`428/428` `@saas/api`, `7/7` `@saas/utils`, `@saas/contracts`, `@saas/permissions`, `pnpm test`), `check-env-docs.cjs`, `git diff --check`.
- Banco & Segurança (PG 17.11 descartável, `55` migrations): `mvp16d1-branding-cas-pg-test.cjs` e `db-security-audit.cjs` (`newFindings: []`).
- Browser & Integração Ponta a Ponta: `mvp16d1-branding-editor-e2e.cjs`, `mvp16d1-checkout-matrix-e2e.cjs`, `mvp16d-storefront-e2e.cjs`, `mvp16b-pwa-browser.cjs`, `mvp16d-gotrue-e2e.cjs`.

### 2.2 Auditoria Independente (ChatGPT)
- Revisões independentes da PR #58, validação de checksums, validação pré/pós-Gate 2 da Migration `#55` e preservação dos gates financeiros e operacionais.

### 2.3 Homologação Humana — 03/12/2026 (Responsável Humano)
Executada exclusivamente pelo responsável humano no ambiente publicado (não executada pelo Codex):
- **Saúde e acesso** (incluindo endpoints `health`, `live` e `ready`): `6/6`
- **Checkout e troco:** `10/10`
- **Catálogo e imagens:** `5/5`
- **Identidade visual e white-label:** `10/10`
- **Portal do consumidor:** `9/9`
- **Experiência mobile e PWA:** `7/7`
- **Total:** **47 aprovados, 0 reprovados, 0 pendentes.**

> **Nota de baseline histórico pré-homologação (02/12/2026):** As contagens de auditoria capturadas antes da homologação (`tenants: 322`, `stores: 572`, `zones: 154`, `orders: 936`, `users: 318`, `customers: 174`, `consumer_accounts: 0`, `store_branding: 1`, `payment_charges: 14`, cobranças `#94`/`#171`, Release Report `69420430`) representam o **baseline histórico pré-homologação**, pois novos pedidos, contas e alterações de branding podem ter sido gerados durante os testes manuais de 03/12/2026.

---

## 3. Decisões Futuras Aprovadas e Transição para o MVP-17

1. **Autenticação do consumidor:** mantida com e-mail e senha no fluxo atual do portal.
2. **Etapa de WhatsApp (MVP-24):** OTP, cadastro progressivo após o primeiro pedido, vinculação segura e assistida de pedidos anteriores, `Evolution Go` (provedor padrão pretendido) e `Meta WhatsApp Cloud API` (alternativa opcional contratada pelo lojista) em arquitetura de provedores intercambiáveis por tenant — viabilidade técnica, segurança, custos e conformidade serão avaliados no **MVP-24**.
3. **Infraestrutura:** instalação/configuração do self-hosted runner mantida como atividade independente.
4. **Próximo MVP aprovado (ainda não iniciado):** **MVP-17 — Catálogo e Conversão Avançada** (vitrines e destaques, combos e sugestões, upsell, cross-sell, recomendações no carrinho e otimização de conversão e ticket médio).

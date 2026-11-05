# Plataforma SaaS de Gestão para Delivery e Food Service

> Ecossistema SaaS Multi-Tenant robusto, seguro e escalável para restaurantes, pizzarias, hamburguerias, açaíterias e dark kitchens.

---

## 📚 Documentação Técnica

- [Status do Projeto](STATUS_DO_PROJETO.md) — Acompanhamento em tempo real do progresso e validações.
- [Arquitetura](docs/ARQUITETURA.md) — Visão detalhada do monólito modular, monorepo e contexto multi-tenant.
- [Visão do Produto](docs/VISAO_PRODUTO.md) — Segmentos atendidos, proposta de valor e diferenciais.
- [Requisitos do Sistema](docs/REQUISITOS.md) — Requisitos funcionais e não-funcionais (Fase 00 e MVP).
- [Catálogo de Módulos & Licenciamento](docs/MODULOS.md) — Entitlements e regras de habilitação de módulos.
- [Regras de Negócio](docs/REQUISITOS.md) — Ciclo de vida de pedidos, RBAC e regras de precificação.
- [Design System & UI/UX](docs/DESIGN_SYSTEM.md) — Tokens semânticos, Light/Dark Mode e padrão estrito de modais.
- [Modelo de Dados](docs/MODELO_DE_DADOS.md) — Diagrama ER, schemas PostgreSQL e estratégias de particionamento lógico.
- [Segurança & Confiabilidade](docs/SEGURANCA.md) — Políticas RLS, prevenção de acesso cruzado e LGPD.
- [Roadmap](docs/ROADMAP.md) — Cronograma de fases da fundação ao produto completo.
- [Decisões Arquiteturais (ADRs)](docs/DECISOES_ARQUITETURAIS.md) — Justificativas técnicas e decisões tomadas.

---

## 🛠️ Stack Tecnológica

- **Linguagem:** TypeScript
- **Monorepo:** Turborepo + pnpm Workspaces
- **Frontend:** Next.js (App Router) + React + Tailwind CSS + Radix UI + Lucide
- **Backend:** NestJS (Modular Monolith)
- **Banco de Dados:** PostgreSQL com Row Level Security (RLS) via Supabase
- **Autenticação:** Supabase Auth (JWT)
- **Validação:** Zod

---

## 🚀 Estrutura do Monorepo

```
.
├── apps/
│   ├── api/             # Backend NestJS (Módulos, Guards, Repositories, RLS)
│   └── merchant-web/    # Painel Web do Restaurante (Next.js App Router)
├── packages/
│   ├── ui/              # Design System compartilhado com Light/Dark e Modais
│   ├── database/        # Migrations SQL, Schemas e Seeds do Supabase
│   ├── contracts/       # DTOs tipados e schemas de validação Zod
│   ├── tenant/          # Utilitários de resolução e contexto multi-tenant
│   ├── permissions/     # Matriz de RBAC e validação de permissões
│   ├── auth/            # Configuração e clientes de autenticação Supabase
│   └── config/          # Configurações compartilhadas de TSConfig e Tailwind
└── docs/                # Documentação técnica e arquitetural completa
```

---

## 💻 Como Executar o Projeto Localmente

### Pré-requisitos
- **Node.js** >= 20.x
- **pnpm** >= 9.x

### Passo 1: Instalação das Dependências
```bash
pnpm install
```

### Passo 2: Configuração de Variáveis de Ambiente
Copie os arquivos `.env.example` para `.env`:
```bash
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/merchant-web/.env.example apps/merchant-web/.env.local
```

Preencha as variáveis de conexão do Supabase (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).

### Passo 3: Executar Migrations do Banco de Dados
A fonte única das migrations é `supabase/migrations`. Para o ambiente de desenvolvimento, verifique o projeto e o histórico remoto, revise `supabase db push --remote=<destino> --dry-run` e somente então aplique as migrations. Nunca execute `db reset` remoto em um banco com dados.

### Passo 4: Inicialização dos Ambientes de Desenvolvimento
```bash
# Executar todas as aplicações em paralelo
pnpm dev

# Ou executar individualmente:
pnpm --filter @saas/api dev          # Inicia a API NestJS em http://localhost:3001
pnpm --filter @saas/merchant-web dev # Inicia o Painel Web em http://localhost:3000
```

---

## 🧪 Comandos Úteis

- `pnpm build`: Compila todos os pacotes e aplicações.
- `pnpm test`: Executa os testes unitários e de integração.
- `pnpm lint`: Executa a verificação estática de código.

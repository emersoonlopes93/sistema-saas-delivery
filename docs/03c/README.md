# Fase 03C.0 — planejamento aprovado para revisão

Este diretório é exclusivamente documental. Não autoriza migration, mudança de dados, merge da PR #1 ou desenvolvimento da 03C.

## Decisões de produto

- O painel é **mobile-first para operação**, não uma redução do desktop: ações frequentes ficam ao alcance do polegar, com labels visíveis e sem depender de hover.
- Cadastro de produto passa a ser uma jornada única com seções progressivas, prévia e rascunho; entidades reutilizáveis podem ser criadas em modal contextual.
- Configurações separam claramente **empresa (tenant)** de **unidade (store)**. A troca de loja fica sempre explícita.
- A cobertura de entrega é decisão de backend. O mapa somente coleta e explica a área; o checkout revalida endereço, regra vencedora e taxa.
- O modo Operação conserva apenas estados ativos; Histórico continua paginado. Métricas só entram quando a definição financeira estiver disponível.

## Entregáveis

| Documento | Conteúdo |
| --- | --- |
| `docs/ROADMAP.md` | Linha do tempo consolidada e estados reais. |
| `INVENTARIO_UX.md` | Auditoria das telas existentes e critérios de aceite. |
| `EDITOR_DE_PRODUTOS.md` | Jornada integrada, contratos previstos e wireframes. |
| `CONFIGURACOES_E_ENTREGAS.md` | Tenant/store, geografia, mobile e endereços. |
| `DESIGN_SYSTEM_E_TESTES.md` | Padrões, acessibilidade e matriz de validação. |
| `PLANO_INCREMENTAL.md` | Subfases 03C.1–03C.6, dependências e riscos. |

## Guardrails técnicos futuros

Qualquer schema futuro em `public` terá RLS, predicates tenant/store e testes de leitura/escrita cruzada. Funções privilegiadas serão raras, em schema não exposto, com `search_path` fixo, `EXECUTE` revogado de `PUBLIC`/`anon`/`authenticated` e acesso somente pelo backend quando necessário. Chaves administrativas nunca chegam ao navegador.

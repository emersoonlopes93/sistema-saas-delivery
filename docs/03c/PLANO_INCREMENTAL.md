# Plano incremental 03C

| Subfase | Objetivo/escopo | Dependências e contratos | Aceite/riscos | Fora do escopo |
| --- | --- | --- | --- | --- |
| 03C.1 | navegação, tokens, estados e acessibilidade | inventário, shell, permissões atuais | navegação mobile e Light/Dark sem regressão; risco de alterar fluxo operacional | redesign decorativo total |
| 03C.2 | editor integrado de produto | contratos de catálogo atuais; decisão de rascunho | criar/editar/publicar sem sair da jornada; risco de transação parcial | estoque/ficha técnica |
| 03C.3 | configurações tenant/store | separar escopo e inventariar campos persistidos | loja não altera tenant/irmã; risco de migração futura indevida | cobrança/plano |
| 03C.4 | zonas geográficas e editor mapa | decisão de tiles/geocoder, PostGIS autorizado em fase própria | polígono/raio/exclusão/prioridade e teste de ponto; risco de custo/licença | roteirização de entregador |
| 03C.5 | CEP, autocomplete e checkout geográfico | fornecedor escolhido, contrato de coordenada | backend recalcula cobertura/taxa e grava snapshot; risco LGPD/precisão | aceitar localização aproximada como confirmação |
| 03C.6 | dashboard real e experiência pública | eventos/pagamento com semântica definida | métricas sem números fictícios; risco de confundir criado com recebido | BI avançado |

Cada implementação começa com ADR de escopo, contrato Zod/API, política RLS/guard, migração somente se autorizada, testes e rollout reversível. Depois da 03C: PDV/KDS, logística/despacho, financeiro, CRM, integrações, IA e administração avançada permanecem planejados.

## Gate verificável por subfase

03C.1: jornada “trocar loja e chegar à tarefa” em desktop/mobile, shell e permissões sem regressão. 03C.2: jornada completa do rascunho à publicação, contratos de catálogo e rollback de save; módulos previstos `catalog` API e rotas/componentes do merchant. 03C.3: jornadas separadas empresa/unidade, contratos de settings e guards tenant/store. 03C.4: editor e resolvedor determinístico, entidades de áreas/auditoria somente após ADR/migration autorizada. 03C.5: endereço confirmado → cotação → revalidação transacional no checkout, com fornecedor contratado. 03C.6: consultas agregadas com semântica financeira explicitada e dashboard sem dados demonstrativos.

Cada gate exige: modelo de dados/contrato revisado, RBAC/RLS, estados de erro e recuperação, E2E 390/768/1280 e Light/Dark, conectados de isolamento e rollout por feature flag quando mudar decisão de checkout. Riscos externos — custo/licença de tiles, geocoder e roteamento — só avançam após orçamento, DPA/LGPD, limites e plano de contingência aprovados.

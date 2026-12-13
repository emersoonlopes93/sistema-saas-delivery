# MVP-18B.1 — Usabilidade e layout

Correção Merchant Web baseada na main 5996a3ee80fd6cbf4e1c995c2a1e4cad10a53b66, na branch feat/mvp18b-advanced-recipes-and-cost-sheets. Estado de integração e publicação determinado pela PR e seus checks.

Ao trocar a família da unidade de referência, unidades incompatíveis das apresentações são invalidadas e devem ser escolhidas explicitamente; não há conversão entre massa e volume. Apresentações têm identidade estável e apenas itens compatíveis e completos entram nos seletores de quantidade. Os cálculos de quantidade e custo são limpos quando a seleção deixa de ser válida. Para 5 embalagens de 395 g, com 2 restantes, a compra de R$ 24,95 resulta em 790 g, 1.975 g originais e R$ 9,98 restantes; R$ 4,99 como valor total resulta em R$ 2,00.

Textos explicativos passaram a ajuda contextual acessível a mouse, teclado e toque, com portal fora de modais; avisos e resultados permanecem visíveis. Formulários compactos, rótulos de valorização corrigidos, contraste centralizado do tema claro e layout fluido após a barra lateral. O Kanban de cinco colunas usa largura mínima menor, mantendo rolagem local para telas estreitas e sete colunas. Tokens escuros preservados.

Validação: instalação frozen, build, testes offline, check-env-docs, diff-check, testes de cálculo e E2E de estoque/receitas em PostgreSQL descartável com captura responsiva. Evidências e resultados finais vinculados à PR e ao relatório de publicação. Não houve mudança em banco, migrations, backend, consumo ou regras financeiras.

O estoque mínimo aparece após as embalagens no cadastro; em cadastro e edição aceita zero, unidade de referência, unidade compatível ou apresentação ativa. Quatro embalagens de 395 g convertem para 1.580 g. O valor salvo é físico na unidade de referência e permanece estável se a apresentação for arquivada ou alterada posteriormente.

## Publicação no DEV

PR #81 integrada por squash em 8013e340e99ef84939dfd2633439f76a5ee4375f; árvore equivalente ao HEAD aprovado a9e2a1735506c79896ad06a13f1547156d616d54. CI da PR 49043327383 aprovada. Merchant Web deployment dpl_CcTYxiffjYcsmXNyoDW7j6sFGHKj READY, promovido explicitamente para pedehub.vercel.app, alias confirmado e domínio HTTP 200. API anterior continua saudável e não foi republicada; nenhuma migration ou alteração de banco.

Validação local aprovada: frozen install, build do monorepo e Merchant, testes offline e de cálculo, check-env-docs, diff-check, E2E autenticado sintético em PostgreSQL descartável e capturas 390/1920, temas claro/escuro, tooltip, cinco colunas sem overflow no Full HD, sete com rolagem local. Testou cadastro e edição do mínimo, zero, quatro embalagens de 395 g = 1.580 g e preservação após arquivamento. A validação automatizada não substitui homologação humana no DEV.

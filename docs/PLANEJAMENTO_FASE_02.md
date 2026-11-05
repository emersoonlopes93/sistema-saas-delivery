# Planejamento técnico — Fase 02: Cardápio Digital

Atualização 02A.1: o catálogo administrativo foi concluído e validado em desenvolvimento; resultados e limites constam em `STATUS_DO_PROJETO.md`. Há processamento periódico na API, mas o cardápio público não foi implementado.

Status (05/11/2026): Fase 02A validada em desenvolvimento; ver `STATUS_DO_PROJETO.md` para evidências e limites. A Fase 02B não foi iniciada.

O catálogo pertence ao tenant; disponibilidade e preço substituto pertencem à loja e variação. Combos, meio a meio, canal, horários, estoque, etiquetas, upsell e cross-sell exigirão regras e relações próprias em etapas futuras, sem antecipar tabelas não utilizadas.

## Domínio e isolamento

- Catálogo por empresa, com publicação e disponibilidade por loja; toda escrita e leitura operacional deve validar tenant, loja e permissão no backend e no banco.
- Categorias, produtos, imagens, preços, disponibilidade, ordenação e horários de venda; vitrine pública expõe apenas dados publicados de lojas ativas.
- Produto possui grupos de variações e opções, inclusive tamanho, com regras de obrigatoriedade, limites mínimo e máximo e impacto de preço explícitos.
- Grupos reutilizáveis de complementos podem ter quantidade por opção, faixa gratuita, limites e regras de compatibilidade por produto e loja.
- Combos compõem grupos de escolhas com cardinalidade e preço base; preços e disponibilidade são recalculados no servidor.
- Produtos fracionáveis, como pizza meio a meio, precisam de limites por tamanho, compatibilidade entre sabores e política versionada de preço (maior preço ou média proporcional). O cliente não determina o total confiável.
- Ofertas de upsell e cross-sell são associações configuráveis com prioridade, elegibilidade e disponibilidade; não devem alterar preço ou carrinho automaticamente.

## Cobertura por tipo de estabelecimento

- Restaurante: pratos, tamanhos, acompanhamentos e combos.
- Pizzaria: tamanhos, bordas, sabores e frações com regras de preço.
- Açaíteria: tamanhos, bases, complementos com quantidades e franquias.
- Sushi: peças, combinados, opções e extras.
- Hamburgueria: ponto, adicionais, trocas e combos com bebida e acompanhamento.

## Sequência proposta

1. Fechar contratos de domínio e casos de teste, incluindo integridade entre tenant e loja e regras de preços.
2. Projetar migrations incrementais, índices, RLS e permissões antes da interface.
3. Implementar catálogo e regras de preço no backend com testes de concorrência e isolamento.
4. Implementar cadastros simples com modais do design system, acessibilidade e temas claro/escuro.
5. Implementar publicação e consulta da vitrine com testes de disponibilidade e exposição pública limitada.
6. Validar os cinco cenários acima, responsividade e E2E em ambiente de desenvolvimento.

Não há tabelas, endpoints ou telas do catálogo implementados por este planejamento.

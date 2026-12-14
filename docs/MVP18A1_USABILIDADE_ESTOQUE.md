# MVP-18A.1 — Usabilidade do estoque

Incremento exclusivamente no Merchant Web, sobre o MVP-18A já publicado no DEV conforme o responsável. Reutiliza os endpoints e contratos existentes; não altera a API, migrations, RBAC, isolamento por loja ou regras financeiras.

## Comportamento

- Cadastro simultâneo e abertura separada usam a mesma conversão de quantidade e o mesmo cálculo de custo da valorização posterior.
- Quantidades podem ser informadas na unidade de referência, em unidade compatível (g/kg, ml/l) ou em embalagens cadastradas. No cadastro simultâneo, as embalagens ainda em edição já estão disponíveis para cálculo. O payload envia a quantidade convertida para a unidade do insumo; não depende de IDs de apresentações ainda não persistidas.
- Três métodos: compra original, custo por unidade e valor total do saldo. A compra original exibe quantidade já utilizada e informa a hipótese de custo unitário constante.
- Exemplo: 1.000 tampas por R$ 120,00, com 450 restantes, resulta em R$ 0,12 por tampa e R$ 54,00. De 10 kg por R$ 120,00, restando 6,5 kg, resulta em R$ 78,00.
- A aritmética usa inteiros decimais, valida escala e compatibilidade e arredonda apenas o total final para centavos. Campos inválidos limpam o resultado e impedem confirmação. Custo explicitamente zero continua diferente de custo desconhecido.
- Abertura conhecida, desconhecida e vazia possuem explicações próprias. Não informar abertura agora mantém a possibilidade de fazê-la depois; confirmar uma abertura vazia registra a operação inicial única da loja.
- Guia expansível no cabeçalho e orientações nas cinco abas explicam insumos, unidades, embalagens, mínimo, entradas/saídas, fichas, baixas de pedidos, valorização e inventários. A valorização informa que substitui o valor do saldo inteiro, sem alterar quantidade ou gerar financeiro.

## Verificação e publicação

Testes de cálculo e conversão em `apps/merchant-web/src/app/inventory/cost-calculation.test.cjs`, incluídos na CI. O E2E existente de estoque foi atualizado para os campos acessíveis e ampliado para cadastro com embalagem, métodos de custo, invalidação, abertura vazia e capturas nas larguras 390, 768 e 1440 nos dois temas. Usa API e PostgreSQL descartáveis; não cria dados no DEV oficial.

Os resultados finais de CI, commit integrado e deployment devem ser consultados na PR e no relatório de entrega. A homologação humana anterior do MVP-18A é informação do responsável; a validação automatizada deste incremento não equivale à homologação física de todos os dispositivos.

As alterações documentais pendentes do MVP-18A foram preservadas nesta entrega, mantendo os arquivos originais na outra worktree. Nenhuma sincronização do MVP-21B faz parte deste incremento.

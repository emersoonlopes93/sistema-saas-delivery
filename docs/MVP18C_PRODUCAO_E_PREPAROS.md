# MVP-18C — Produção e estoque de preparos

**Situação: em implementação.** Não existe migration aplicada, API publicada ou homologação deste incremento.

## Pontos de integração identificados

- As receitas reutilizáveis existentes são virtuais. `inventory_expanded_recipe_items` recebe apenas o tenant; para respeitar o modo escolhido por loja, a resolução de fichas precisa receber também a loja tanto no consumo de pedidos quanto nas estimativas da API.
- A reversão de pedidos utiliza o snapshot original e não deve ser reinterpretada após mudança de modo ou edição da receita.
- `inventory_valuation_step` guarda valor conhecido em `numeric`, com seis casas decimais em centavos. Uma produção deve transferir exatamente o valor conhecido baixado dos componentes para o preparo e bloquear componentes sem cobertura integral de custo. Custo conhecido zero permanece válido.
- A entrada em um saldo negativo pode absorver parte da quantidade sem incorporar todo o valor: a produção deve ser bloqueada nesse caso, antes de movimentar qualquer componente.
- A confirmação deve travar todos os saldos envolvidos em ordem determinística, verificar novamente revisão e disponibilidade, e gravar movimentos e snapshot na mesma transação. A chave de idempotência deve identificar também o hash do conteúdo.
- A validação de ciclos precisa considerar vínculos diretos entre receitas e referências indiretas ao item de estoque associado a uma receita produzida. Alterações concorrentes do grafo e do vínculo devem compartilhar uma estratégia de bloqueio.

## Gates pendentes

Implementação, testes de concorrência e isolamento, PostgreSQL 17.11 descartável, compatibilidade com versões paralelas, interface, build, testes obrigatórios, revisão e CI ainda precisam ser concluídos. Merge, migration no DEV e publicação exigem autorizações posteriores.

## Checkpoint local de implementa??o ? 13/12/2026

- Migration aditiva criada pela CLI: `20261213055928_mvp18c_production_and_prepared_stock.sql`. Cont?m identidade receita/item, modos por loja e overload de expans?o que interrompe a expans?o em preparos f?sicos e permite expandir a raiz durante produ??o. **Rascunho incompleto; n?o publicar.**
- O resolvedor antigo continua em uso: pedidos e estimativas ainda n?o foram migrados para o overload com loja. N?o existe ativa??o exposta na API.
- Indicadores visuais implementados no Merchant Web: normal, baixo, zerado, negativo e arquivado; filtros espec?ficos, atalhos na vis?o geral e tags nos alertas. Ainda sem inspe??o visual/E2E.
- Instala??o com lockfile congelado, check-env-docs e diff-check passaram. Build isolado do Merchant falhou por pacotes locais ainda sem dist; build completo iniciado para construir na ordem correta.
- Script PostgreSQL local ainda deriva da su?te 18B e deve ser reduzido a cen?rios pertinentes e ampliado com testes f?sicos reais antes de constituir evid?ncia do MVP-18C.

### Pr?ximo passo exato

Concluir o schema antes de ligar os novos caminhos: validar tenant da loja nos modos; proteger unidade/rendimento do item associado; ampliar guarda de ciclos para refer?ncias via item; criar RPC idempotente de ativa??o segura. Implementar confirma??o de produ??o com snapshot e postagem via inventory_post_movement, locks ordenados, cobertura integral e transfer?ncia exata de valor; adicionar corre??o compensat?ria condicionada ?s vers?es dos saldos. Depois migrar pedidos/estimativas, contratos/API/RBAC, tela Produ??o e realizar todos os gates locais. Nada deste checkpoint comprova conclus?o do incremento, publica??o ou homologa??o.

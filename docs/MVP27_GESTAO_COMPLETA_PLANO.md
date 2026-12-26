# PedeHub — Auditoria inicial e plano de execução da Gestão Completa

**26/12/2026 · Escopo aprovado pelo proprietário · Estado: planejado / auditoria estrutural somente leitura.**
Base inspecionada: `main@6b1028b46afbc194375a8b12244f6e80cb1458c4`. Nenhuma migration, alteração funcional, configuração financeira, operação em dados de clientes ou deploy faz parte deste documento.

## 1. Diagnóstico verificável

| Área | Evidência na base | Decisão |
| --- | --- | --- |
| Equipe | `apps/api/src/modules/team/team.controller.ts`: listagem, convites, revogação e edição de membros, com `TENANT_MEMBERS_MANAGE`; tela `/settings/team` | Preservar usuários/acessos; criar cadastro administrativo de pessoas sem obrigar conta de login |
| Financeiro | `FinanceService.createPayable`: idempotência por tenant/loja, categoria, competência e vencimento; `settlePayable` e `cancelPayable` executam RPCs; controle de valores pagos | Reusar contas a pagar e liquidação, integrar origem de forma única e transacional; evitar saldos e baixas paralelos |
| Permissões | `packages/permissions/src/index.ts` e `packages/contracts/src/entitlements.ts`: gestão de acessos e módulo financeiro, sem chave independente de funcionários | Desenhar permissões específicas e habilitação comercial opt-in, com mudança coordenada de contratos, catálogo e backend; nunca liberar salários via permissão de convite |
| Estoque | `InventoryController`: movimentos, insumos, inventários, fichas; `ProductionController`: cotação, confirmação, modo e correção | Reutilizar consumo de fichas e preparos no MVP-18F, sem dupla baixa ou venda fictícia |
| Entregadores | `DriverManagementController`: cadastro dedicado, regras, turnos e resolução de ganhos pendentes | Preservar base MVP-20/22; completar jornada de acerto e integração contábil; manter separação visual |
| Interfaces | `apps/merchant-web/src/lib/route-guard.ts` restringe driver; Web e Android possuem fluxos distintos | Validar rotas, menus, ação e autorização na API; não confiar apenas em menu oculto |

Foram identificadas 90 migrations SQL diretas em `supabase/migrations` na árvore consultada (propostas excluídas). Isso **não** comprova equivalência dos bancos remotos. Gate de migrations deve reconciliar a base vigente quando a implementação estiver pronta.

PRs abertas observadas: #125 (resumo WhatsApp/endereço 99Food), #109 e #101 (documentais anteriores) e #20 (iFood). Preservar todas; não integrar nenhuma nesta etapa.

## 2. Sequência aprovada

P0 refere-se à frente de expansão de gestão, não substitui automaticamente o cronograma comercial, estabilização ou gates de releases em andamento.

| Incremento | Entrega | Prioridade |
| --- | --- | --- |
| MVP-27A | Funcionários: cadastro, diárias, salários gerenciais, vales, acertos, pagamentos e integração financeira | P0 |
| MVP-18F | Consumo interno e perdas: ficha técnica/preparos, motivo, baixa, custo e relatórios | P0 |
| MVP-20D / 22D | Entregadores: central, turnos/ganhos, acertos, dinheiro a conferir, pagamentos e UX do app | P0 |
| MVP-27B | Escala, presença, ausências, benefícios, documentos e relatórios | P1 |
| MVP-27C | Integração contábil/departamento pessoal, mediante validação especializada | P2 |

## 3. MVP-27A — especificação de implementação

### Jornada e experiência do operador

- Menu **Funcionários** separado de Configurações > Equipe (acesso ao sistema) e de Entregadores.
- Visão geral: ativos, diárias registradas, pendências e próximos pagamentos. Cadastro e ações rápidas em modais acessíveis; fechamento em tela própria; auditoria desktop, mobile e Android, claro/escuro.
- Cadastro: nome, contato, função, unidade(s), data de início, situação e remuneração combinada. Vínculo opcional a usuário existente, sem exigir e-mail/logins, preservando históricos e isolamento.
- Valor fixo mensal, diária, hora, comissão, adicional e combinação aprovada; histórico de vigência. Registrar diária, adiantamento, reembolso, benefício ou bonificação de modo inequívoco.
- Extrato com origem, data, competência, unidade, valor, responsável, situação e histórico. Fechamento semanal/quinzenal/mensal revisável antes de aprovar; baixa total/parcial separada do fechamento, comprovante opcional.
- Exemplo: 5 diárias de R$ 100, R$ 100 adiantados e vinculados de forma autorizada, R$ 400 restantes; custo de R$ 500, não R$ 600.
- Sem prometer folha trabalhista oficial, calcular tributos ou aplicar descontos legais automaticamente. Validar regras específicas com contador/profissional habilitado antes do MVP-27C.

### Contratos e integridade

Proposta a confirmar com o schema integral e testes, não nomes definitivos de tabelas:
1. Pessoa administrativa da empresa, relacionamento a lojas e identidade de acesso opcional. Cadastro independente de auth; não alterar acesso existente ao inativar sem regra explícita.
2. Regras remuneratórias versionadas; evento de diária/presença e adicionais por competência; lançamentos imutáveis após aprovação; ajuste compensatório auditável.
3. Fechamento com origem única por pessoa, unidade e período; evitar sobreposição de itens, travar concorrência e aprovar sob transação. Pagamento deve referenciar acerto e obrigação financeira, não ser uma segunda despesa.
4. Vales tipificados. Adiantamento pago é desembolso antecipado, não despesa adicional. Compensação requer vínculo, autorização e trilha; impedir reaproveitar vale. Definir tratamento de estorno, pagamentos parciais, cancelamento e valor já pago.
5. Reusar `finance_payables` e a liquidação existente: criar/estender contrato transacional para referência de origem comprovada. Não chamar operações separadas sem recuperação/idempotência. Validar DRE por competência e fluxo por caixa inclusive no modo ledger já existente; manter flags financeiras atuais e não ativar ledger.
6. Adicionar autorização explícita para cadastro, consulta confidencial, lançamento, aprovação, pagamento e relatório; owner por padrão conforme política a validar, demais perfis negados por padrão. Validar tenant e loja na API e PostgreSQL, negar acesso por driver e suporte assistido sem autorização específica. RLS/ACL de cada tabela e função, sem service-role exposta.
7. Habilitação por assinatura opt-in; preservar planos e tenants ativos. Definir no contrato se gestão financeira de funcionários depende do módulo financeiro e como o cliente verá a dependência. Nenhuma ativação automática.

## 4. Integrações posteriores

- **MVP-18F:** refeições da equipe, proprietário, cortesia, testes e perdas com motivos distintos; por produto/tamanho/sabores/complementos ou insumo/preparo; se estoque usa preparo físico, baixar preparo, não seus ingredientes novamente. Custo real/indeterminado explícito, ajuste auditado. Nenhuma venda, receita, aumento de faturamento SaaS ou nova saída de caixa pelo consumo. Separar consumo/perda do CMV de vendas, com classificação gerencial alinhada ao financeiro.
- **MVP-20D/22D:** não confundir online/offline com turno remunerado; manter snapshots das regras, entregas atribuídas/repassadas e rastreamento. Acertos acumulam diárias/corridas, adiantamentos e pagamentos. Dinheiro de cliente em mãos é prestação de contas, não ganho. Validar reversões e pagamentos parciais; app exibe ganhos estimados/consolidados, já pagos e saldo, sem dupla remuneração de pessoa que também seja funcionário.

## 5. Gates e critérios de aceite do primeiro incremento

- Cadastro sem login, edição, inativação e histórico preservados; vínculo opcional com conta e unidades.
- Mensalista e diarista, regras vigentes, duas lojas, dois tenants, função sem acesso a salário. Negar acesso direto à API/RPC fora do escopo.
- Diária duplicada, competência sobreposta, acionamento concorrente, fechamento repetido, adiantamento reutilizado, pagamento parcial/integral, mudança de regra após fechamento, reversão e falha transacional. Conferir saldo, competência, caixa e DRE sem duplicação, com flags existentes.
- Interfaces 390 px, desktop e Android: ação simples, sem recortes ou texto técnico; ausência de recursos quando não contratados; falhas com mensagem clara. Não alterar tela de login nem fluxo de pedidos.
- Migrations aditivas, PostgreSQL 17.11 descartável via Docker (instalação limpa e upgrade da versão vigente, RLS/ACL e testes concorrentes), testes API, contratos e consumidores, builds web/mobile, E2E. CI verde e revisão independente antes de submeter merge.
- Aplicação remote DEV, deploy e homologação separados; PROD somente após autorização explícita, backup/restauração ensaiada, gate e rollout controlado. Nenhuma escrita em clientes ativos ou flags neste estágio.

## 6. Situação da auditoria e próximos passos

Leitura estrutural remota realizada pelo conector GitHub; nenhuma auditoria de dados de produção. A sessão não possui clone Git local utilizável (a tentativa de acesso direto retornou falha de confiança TLS) nem comando Docker disponível. Portanto, não é possível afirmar que código funcional, migrations ou testes do MVP-27A foram executados. A próxima execução precisa de checkout íntegro do repositório e ambiente que suporte as validações críticas exigidas pelo AGENTS.md. Não desabilitar segurança TLS para contornar o problema.

Esta PR documental prepara o incremento e preserva as releases em andamento. A implementação completa do MVP-27A precisa ocorrer em branch própria, sincronizada à main atual no momento de início, sem reduzir o escopo aprovado ou publicar código financeiro sem validação.

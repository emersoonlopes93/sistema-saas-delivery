# MVP-10.4 — encerramento funcional em 17/11/2026

O proprietário informou a homologação manual da interface e autorizou expressamente o encerramento funcional do MVP-10.4. Este registro incorpora essa decisão; não atribui às tentativas automatizadas anteriores uma aprovação que elas não obtiveram.

| Entrega | Estado consolidado |
| --- | --- |
| Importação do XLSX oficial 99Food | Homologada pelo proprietário |
| Conciliação dos pedidos encontrados | Implementada, validada e homologada |
| Recuperação automática de pedidos importados posteriormente | Implementada e validada com fila durável e testes locais; dispensa duplicar o documento |
| Dupla contabilização financeira | Corrigida pela #33; leitura canônica exclui a materialização redundante dos totais e preserva o histórico |
| Interface de demonstrativos | Homologação manual concluída pelo proprietário |
| Backend e frontend | Publicados no commit `8e6f90661cc50bd22e1fe1f586384ce9aa002295` |
| Supabase Cloud DEV | `zuysaglsyixtxszmrlex`, 33 migrations aplicadas |
| PR #19 | Draft, aberto, sem merge na main |

**Encerramento funcional não é fechamento administrativo do PR.** O commit publicado continua na branch `feat/mvp10-99food-selfservice-ux`; a revisão, integração na main e qualquer alteração de infraestrutura exigem seu fluxo próprio de autorização.

A #33 é `20261117055214_mvp10_4_canonical_statement_financials.sql`, SHA-256 `A0A49F79F3D045EC310937250C329D25DD7C969147B3EE312191A747CDBF7F41`. Não reaplicar. Foram preservados fencing, revisões A → B → A, precedência financeira, 96 registros históricos e a proibição de confirmar repasse bancário a partir de XLSX.

O checkpoint de leitura da homologação técnica de 17/11/2026 confirmou 647 pedidos, 32 encontrados/67 não encontrados no demonstrativo, 303 entradas canônicas e 96 históricas, sem chaves canônicas duplicadas, sem confirmed_payout_cents ou settled_at preenchidos e com os hashes de oito tabelas idênticos ao checkpoint após a #33. O E2E em PostgreSQL 17.11 descartável passou. Esses números descrevem o checkpoint, não uma contagem em tempo real.

As tentativas automatizadas do preview encontraram CORS e proteção Vercel; a conta indicada posteriormente retornou invalid_credentials. A homologação manual comunicada pelo proprietário é a evidência de aceite funcional e não uma comprovação retrospectiva de resolução desses bloqueios técnicos. Os relatórios anteriores permanecem históricos. Novas publicações ainda precisam de verificações de acesso e integração próprias.

A sincronização direta pela Financial API 99Food permanece **evolução não ativada**, dependente de contratos oficiais vigentes, credenciais próprias e autorizações da aplicação e das lojas. Encerrar o XLSX não autoriza integração financeira produtiva nem transforma recebíveis demonstrados em valores bancários confirmados.

Documentos históricos: [implementação](MVP10_4_2C4_REPORT.md), [auditoria pré-#33](MVP10_4_2C4_1_AUDIT.md), [migration/rollback](MVP10_4_2C4_MIGRATION33.md). Continuação: [auditoria MVP-11 e fundação iFood](MVP11_0_IFOOD.md).

# MVP-10.4 — encerramento funcional da 99Food

Checkpoint administrativo: 17/11/2026.

O proprietário homologou funcionalmente o fluxo de conciliação XLSX da 99Food. No DEV foram previamente relatados 647 pedidos, 32 conciliados, 67 não encontrados, 303 lançamentos canônicos e 96 registros históricos preservados; XLSX não confirma repasse bancário e `confirmed_payout_cents`/`settled_at` não devem ser inferidos.

Esse aceite não cobre a Financial API real, webhook oficial, conflito com aplicativo legado, operação do worker em múltiplas instâncias nem promoção para Production. Essas frentes continuam dependentes de contrato, credenciais, ambiente de homologação e evidência própria.

O PR #19 (`feat/mvp10-99food-selfservice-ux`, HEAD remoto conhecido `8e6f90661cc50bd22e1fe1f586384ce9aa002295`) permanece Draft e não foi mesclado nesta rodada. O merge autorizado condicionalmente foi bloqueado porque os gates técnicos acima, o CI final e o efeito de publicação Production não puderam ser comprovados de forma conclusiva. O PR #20 deve manter sua dependência e não pode ser mesclado implicitamente.

Critério de retomada: concluir e registrar cada gate do PR #19, confirmar que o merge não executa migration nem promoção Production não autorizada e obter evidência final de CI. A retomada da Financial API requer documentação/credenciais oficiais e preservação integral das regras financeiras já homologadas.


# MVP-21A — auditoria ACL: checkpoint de trabalho

Este documento registra uma auditoria parcial, não um parecer de prontidão. A PR #72 permanece Draft; nenhuma migration, contenção ou alteração de grants foi aplicada remotamente nesta etapa.

O SHA-256 da migration 61 no objeto Git continua `566de777003e33e716148fa2c7f2efed557e8031450eaea1f37add72c0469de7` (LF). Nesta worktree Windows, a conversão para CRLF produz `00240e136d000416fd47191c85281260d24284a55aa8b372588ac5bbb214f4e9`; o gate futuro deve conferir os bytes efetivamente usados, sem interpretar esse hash como o do objeto Git. A migration 62 na worktree conserva `78e3843238196ef8677432617e8d92277ecbede51889066515721c20b0fbbaf0`.

## Comparação somente leitura

`node scripts/mvp21a-security-compare.cjs <arquivo.json>` cria uma referência descartável com 60 migrations e compara catálogos com o Self-Hosted DEV em transação somente leitura. O destino SSH é fixado ao DEV e sua identidade é conferida; não utiliza credenciais Supabase Cloud. O JSON é ordenado e não inclui dados de negócio. O comando exige Docker, acesso SSH autorizado e os arquivos de chave e known_hosts indicados no script; não deve ser executado contra outro destino por substituição de credenciais.

O PostgREST do DEV informou `public,storage,graphql_public`; a comparação inclui esses schemas e `private` e exclui objetos pertencentes a extensões. A referência de aplicação não reproduz integralmente a infraestrutura Storage/GraphQL do DEV, portanto as diferenças de presença nesses schemas não demonstram problemas de segurança. Não houve normalização de owners ou infraestrutura sem comprovação. Opções de grant, ACL de schemas, versões equivalentes da infraestrutura e alcance efetivo pela Data API ainda exigem verificação; ACLs textuais podem diferir por ordenação. Os totais abaixo são registros de comparação de metadados e privilégios por papel/coluna, não contagens de objetos distintos:

| Classificação automática | Registros |
| --- | ---: |
| Equivalentes | 20.748 |
| Privilégio efetivo adicional | 32.348 |
| Presença de objeto não classificada | 1.728 |
| Metadados não classificados | 62 |

Um registro adicional pode envolver o mesmo objeto que vários outros registros. Não se pode deduzir dessas contagens quantos objetos estão expostos indevidamente, nem considerar diferenças legítimas sem investigação. O inventário integral sanitizado está em `acl-v3-security-comparison-full.json` na worktree; é evidência local, não integrado ao Git. A classificação por objeto, validação de alcançabilidade e investigação de causa raiz permanecem pendentes.

Como prioridade de revisão, a comparação detectou EXECUTE efetivo adicional para `anon` e `authenticated` em funções públicas de administração financeira, entre elas `admin_authorize_99food_financial_connection` e `admin_set_payment_provider_emergency_block`, e em `add_cash_movement`. Essa diferença de catálogo não comprova, por si só, execução alcançável pela Data API nem ausência de validações internas. Nenhuma dessas funções foi chamada no DEV. Conferir suas assinaturas, a intenção nas migrations, o uso pelas APIs e a exposição real antes de propor contenção específica.

As migrations `20261125053128_mvp10_5_99food_financial_app_shop_id.sql`, `20261126120000_mvp13bc_mercadopago_integration.sql` e `20261112230000_payments_and_cash_management.sql`, respectivamente, contêm REVOKE de PUBLIC, anon e authenticated e GRANT para service_role nessas três assinaturas. Isso confirma divergência em relação à intenção documentada nessas migrations; não comprova exploração. Verificar eventuais alterações posteriores e todos os caminhos de acesso antes de elaborar SQL para elas.

## Impressão em cópia restaurada

Na cópia PostgreSQL 17.6 isolada, após migration 62, `node scripts/mvp21a-restored-printing-test.cjs pedehub-acl176-7496` passou 19 verificações com fixtures sintéticas e `service_role`: enqueue concorrente, triggers por etapa, reimpressão, rejeição de agente de outra loja ou tenant, claim, renew, fail, fencing, novo claim, complete e cancel. Não foram consumidos jobs reais ou conectados transportes externos. O retry foi simulado por alteração local do estado; ainda não é evidência de retry pela API. Faltam ensaios reais da API publicada e da nova API, outros caminhos de isolamento entre tenants e concorrência de claim. Os testes anteriores de PostgreSQL 17.11 e de ACL permanecem evidências separadas.

## Próximos passos e gates

Completar a referência com versões equivalentes de Storage e GraphQL e ACL de schemas, agregar e classificar diferenças por objeto usando migrations e consumidores, comprovar ou descartar exposição pela Data API sem executar funções mutáveis no DEV e ensaiar fluxos reais pendentes. Avaliar uma correção sistêmica explícita apenas após identificar o escopo e seus consumidores. A proposta de contenção de impressão está em `docs/MVP21A_PROPOSTA_CONTENCAO.md` e não foi executada; exige avaliação operacional e autorização própria.

Sem as evidências pendentes, integração da PR #72, promoção das migrations e segurança sistêmica permanecem sem parecer de prontidão nesta auditoria. Os gates de merge, migration, deploy e ativação são independentes.

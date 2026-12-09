# MVP-21A — remediação ACL concluída em ambiente isolado

A migration 63 restringe acessos cliente indevidos em 198 RPCs de serviço, 28 funções internas, 159 relações e dois caminhos de onboarding. As listas são explícitas; pós-condições transacionais precedem o COMMIT. Grants de serviço/administrativos, RLS, policies e infraestrutura Auth/Storage/GraphQL são preservados. Nenhuma migration ou alteração de grants foi aplicada remotamente.

O comparador reproduz os defaults legados documentados do Supabase antes das migrations. A referência anterior subestimava grants legítimos de objetos que dependem desses defaults. A versão corrigida continua respeitando todas as revogações versionadas; não usa o estado inseguro remoto como fonte de autorização.

O inventário final em MVP21A_ACL_COMPARACAO_FINAL.json contém 3.403 objetos: 2.431 inteiramente equivalentes, 972 com diferenças classificadas, zero com privilégios ausentes e zero sem classificação. Dos classificados, 434 possuem privilégios adicionais de serviço ou infraestrutura registrados. Não há direitos cliente adicionais de aplicação nas funções, relações, colunas ou sequences após remediação isolada. Os totais por privilégio são subconjuntos, não categorias somáveis.

Os 867 registros adicionais brutos não foram ocultados: 774 registros de service_role são preservados por requisito de escopo, sem afirmar que todos sejam necessários; os demais correspondem à infraestrutura. Reduzir grants de serviço exigiria avaliação própria de consumidores. Existem 445 diferenças somente de owner/representação ACL com todos os demais metadados iguais: supabase_admin na referência e postgres na restauração. Três registros de schema possuem USAGE efetivo igual por caminhos diferentes. Storage/GraphQL e default ACL são inventariados sem declarar homologação das respectivas versões de infraestrutura.

A comparação confere lista exata de migrations, grants diretos e efetivos, GRANT OPTION direto/efetivo, schemas, views, owners, SECURITY DEFINER, search_path, RLS/FORCE RLS, policies, memberships INHERIT/SET/ADMIN e default ACL. O classificador falha diante de mudança inesperada de segurança; os testes verificam que grants cliente e alterações de SECURITY DEFINER não sejam normalizados.

PostgreSQL 17.11: instalação 0→63 e upgrade 60→61→62→63, com drift simulado, confirmação de ausência de grants cliente legítimos de tabela/coluna/função antes da simulação, preservação de service_role e falha fechada se seu acesso necessário faltar. A regressão anterior da migration 62 também passou.

PostgreSQL 17.6 restaurado: 21 verificações sintéticas de enqueue, triggers, reimpressão, claim concorrente, isolamento por loja/tenant, lease, renew, fail, complete, cancel e fencing. A versão 63 consta no histórico da cópia e foi registrada separadamente no ensaio, após sua execução SQL. Os 1.013 pedidos e 25 jobs originais foram preservados; somente fixtures sintéticas foram consumidas.

HTTP real: mvp21a-http-restored-test.cjs passou 10 verificações em duas instâncias NestJS com GoTrue/PostgREST reais: login, retry, persistência, rejeição de retry repetido, reimpressão e rejeição de outro tenant. O Dokploy identificou por consulta somente leitura a API publicada em main 9f839560; a árvore apps/api publicada e da PR é idêntica: 51c716f5db7860f6e749ed02be6e6938b2ef820a. As instâncias usam a compilação dessa árvore verificada. Docker compartilha namespace sem rede externa e sem portas publicadas; a API executa em diretório sem .env e com política de saída restrita ao proxy local. Nenhum transporte financeiro, FCM, webhook, SMTP externo ou impressora foi conectado. Os serviços são parados e preservados.

As 79 verificações nativas passaram com a versão final da 63. Passaram install frozen-lockfile, build monorepo, pnpm test, check-env-docs, diff --check e testes do comparador. Não houve novo APK ou backup. A contenção ensaiada possui verificações antes do COMMIT; preferir avaliar promoção coordenada 61+62+63 em gate independente.

SHA-256 dos bytes canônicos LF:
- 61: 566de777003e33e716148fa2c7f2efed557e8031450eaea1f37add72c0469de7
- 62: 78e3843238196ef8677432617e8d92277ecbede51889066515721c20b0fbbaf0
- 63: a97e505ac53a25d7e8a63a7ae12925d1e77d6f4944659b47b45a31f937a848a2

A cópia de trabalho da 61 foi restaurada aos bytes LF do objeto Git aprovado. O bloco SQL de contenção de impressão, UTF-8 sem newline final, mantém hash b864b8b0c51b4f82331165bf8024b9f8947768d4b59a3915ba7ba71b20de2dcb.

Integração: pronta para revisão, condicionada à CI verde do HEAD final. Promoção: não autorizada nesta missão; conferir backup/restauração existentes, inventário remoto e hashes no gate próprio. Segurança: desvios cliente comprovados de aplicação tratados; grants adicionais de serviço e infraestrutura explicitamente preservados e inventariados. Não declarar publicação ou homologação externa do MVP-21A.

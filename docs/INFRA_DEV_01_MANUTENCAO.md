# INFRA-DEV-01 — Controles de manutenção, inbox e barreira da origem

> **06/12/2026 — INFRA-DEV-01 concluída e Self-Hosted oficial DEV:** PR #63 squash integrada em `56eb61d`, árvore equivalente ao HEAD aprovado e CI pós-merge [47669103241](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47669103241) aprovada. API e três frontends publicados nesse commit; nova sessão/refresh/logout, MFA, catálogo/imagens/cardápio, pedidos/PDV/KDS/admin aprovados. 984 pedidos preservados; backup R2 verificado e monitor saudável. Cloud preservado para recuperação, sem uso operacional pelos serviços oficiais. Runtime production/dev, pins/guard estritos, Pix sandbox e checkout/workers desligados. Sem ativar manutenção/inbox/fence. Main incorporada à mesma Draft PR #64; performance ainda não integrada nem publicada, CI do resultado vinculada à PR para revisão. [Relatório efetivo](INFRA_DEV_01_FECHAMENTO_DEV.md). Este estado substitui as pendências históricas de publicação/fence/integração da #63 abaixo.


> **06/12/2026 — decisão vigente: finalização simplificada DEV.** O proprietário dispensou fence absoluto, intervenção administrativa Cloud e ativação obrigatória de manutenção/inbox neste DEV. API oficial e Storefront usam Self-Hosted; Merchant/Admin publicados ainda usam Auth Cloud. Consolidação autorizada concluída: 984 pedidos no destino, mantendo os 974 anteriores e importando 10 da origem com vínculos; seis números internos importados ajustados, sem sobrescrita. Novo checkpoint cifrado verificado no R2. Financeiro sandbox/checkout e workers desligados. Revisão/integração #63, publicação coordenada e CI da #64 sobre a main resultante continuam etapas distintas. [Estado efetivo, evidências e plano](INFRA_DEV_01_FECHAMENTO_DEV.md). **Esta decisão substitui os NO-GO/requisitos de janela estrita e declarações de ausência de escritas nos registros históricos abaixo; os controles continuam disponíveis para uso futuro e desligados por padrão.**


Implementação preparada em 06/12/2026 na mesma PR #63. Nenhuma ativação remota destes controles, merge ou cutover foi executado. O proprietário informou que já alterou e publicou a API oficial apontando ao Self-Hosted e confirmou ausência de uso/escritas de negócio após essa publicação. Isso não é evidência de sincronização final; preservar ambos os ambientes e seus checkpoints. Sessões criadas pelos testes isolados são esperadas.

## 1. Matriz de controles

| Caminho | Controle implementado | Prova / limite |
| --- | --- | --- |
| Escrita HTTP, checkout, pagamento, estorno, OAuth, sync manual | Middleware central nega por padrão com 503, Retry-After e mensagem; inclui GETs com efeito externo | Requisição direta não contorna o middleware. Modo desligado mantém roteamento anterior. |
| Leituras locais | GET exato `/api/orders` passa aos guards existentes; GET health/live/ready permanece disponível | API real isolada: leitura autenticada e saúde 200; RBAC/RLS não são substituídos pelo controle. Outras consultas ficam suspensas conservadoramente. |
| Workers financeiros e integrações | Bootstrap exige matriz completa false antes de criar módulos; cleanup de catálogo, branding e timer de relatórios não iniciam em manutenção | Não se presume segurança somente pelas flags: transporte permanece restrito. |
| Chamadas HTTP, HTTPS, SDK, TCP/IP e redirects | Preload de sockets com allowlist host/IP/porta, resolução fixada e bloqueio de Unix sockets | Testes com IP direto, hostname financeiro, socket Unix e redirect; dependência permitida acessível. Não é firewall global nem sandbox contra execução arbitrária de código nativo. A API revisada não usa subprocessos para clientes financeiros. |
| Substituição de tarefas | Loader incluído no entrypoint da imagem e política em volume/config somente leitura do serviço oficial | Novos processos herdam o entrypoint; não anexar política após início do processo. Bootstrap de manutenção sem preload falha. Previews precisam ser drenados separadamente se forem escritores. |
| Fim da manutenção sem autorização financeira | `EXTERNAL_OPERATIONS_BLOCKED=true` permanece com a política de saída | Bloqueia rotas de pagamentos, integrações, webhooks diretos, Pix público e financeiro 99Food, inclusive OAuth que apenas devolve uma URL ao navegador. Leituras/operações locais voltam ao roteamento e guards normais. |
| Webhooks MP e 99Food | Receiver separado dos bancos, assinatura pelos validadores existentes, SQLite WAL/FULL e payload AES-256-GCM com AAD | 200 somente após persistência de assinatura válida; falha/identidade não comprovada vai para quarentena, sem resposta de sucesso. Nenhuma consulta externa antes da captura. |
| Replay | Runner privado exige autorização explícita, verifica novamente recibo e assinatura no instante original e usa as rotinas existentes | Sem header público que permita escolher relógio; assinatura nunca é refeita. Idempotência do destino continua obrigatória. Eventos divergentes do mesmo recurso não são apagados. |
| Dados Cloud | Script de locks SHARE e snapshot exportado, sem alteração permanente; teste em PG 17.11 | Bloqueia DML inclusive privilegiado nas tabelas cobertas. Não bloqueia por si só object-store, DDL ou todos os serviços gerenciados. Não foi aplicado ao Cloud. |

## 2. Runtime e manutenção

Manter `NODE_ENV=production`, `APP_ENV=dev`, `ONLINE_PIX_ENVIRONMENT=sandbox` e as flags abaixo explicitamente `false`:

```dotenv
ONLINE_PIX_CHECKOUT_ENABLED=false
INTEGRATIONS_WORKER_ENABLED=false
NINE9FOOD_POLLING_ENABLED=false
NINE9FOOD_FINANCIAL_API_ENABLED=false
NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false
NINE9FOOD_FINANCIAL_WORKER_ENABLED=false
MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=false
MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED=false
FINANCE_LEDGER_POSTING_ENABLED=false
WEB_PUSH_ENABLED=false
WEB_PUSH_WORKER_ENABLED=false
```

Ativar `MAINTENANCE_MODE=true`, `EXTERNAL_OPERATIONS_BLOCKED=true` e `PEDEHUB_EGRESS_POLICY_FILE=/run/secrets/pedehub-egress.json` somente na janela autorizada. O Dockerfile carrega o loader antes do bootstrap; executar `node dist/main.js` diretamente em manutenção falha se a restrição não tiver sido carregada. Para execução local usar `node --require ./scripts/infra-dev01-egress-loader.cjs apps/api/dist/main.js`, com política privada configurada previamente. Não alterar o environment guard nem APP_ENV para production.

Formato da política (IPs são exemplos de documentação, substituir por endereços validados antes da janela):

```json
{"destinations":[
  {"host":"supabase-dev.kigula.dpdns.org","ip":"192.0.2.10","port":443},
  {"host":"smtp-relay.brevo.com","ip":"192.0.2.20","port":587}
]}
```

Permitir somente IPs efetivos de Supabase/SMTP necessários, nunca CIDR amplo, endereço de gateway genérico ou hosts financeiros. O pin remove lookup fornecido pelo cliente. Mudança de IP falha fechada e exige revalidação operacional. Preservar TLS, certificados e URLs públicas. Não liberar provedores só porque a conta é sandbox. Manter EXTERNAL_OPERATIONS_BLOCKED=true e a política após `MAINTENANCE_MODE=false` enquanto pagamentos/integrações externas não estiverem autorizados. Não montar Docker socket nem permitir alteração do arquivo pelo usuário da aplicação.

Para drenar: rotear webhooks ao inbox primeiro; impedir entrada de novas operações nos frontends; substituir a tarefa oficial com **stop-first**, grace period revisado e réplicas 1, mantendo a configuração anterior em cofre. Aguardar saída completa da tarefa antiga e das tarefas de preview que sejam escritoras. Não usar rollout start-first com uma instância antiga sem proteção. Nenhuma exportação começa apenas porque a UI mostra manutenção: obter a barreira do banco e suspender/controlar escritores diretos e serviços Cloud. Se requisições, tarefas ou transações em voo não drenarem, abortar. Jobs incompletos ficam nos mecanismos existentes, não devem receber marca artificial de sucesso.

Os três frontends incluem `/maintenance.html`, com orientação clara ao usuário. A janela deve redirecionar navegação para essa página antes de reconstruir aplicações; a página visual não substitui o bloqueio autoritativo da API.

## 3. Receiver independente

Arquivos: `scripts/infra-dev01-inbox.cjs`, `infra-dev01-inbox-admin.cjs`, `infra-dev01-replay.cjs`; modelo operacional `infra-dev01-maintenance.compose.yml`. A imagem revisada da API contém os scripts e validadores compilados; o receiver inicia somente esses validadores, sem AppModule, workers, Auth ou banco Supabase. O modelo não foi instalado na VPS. Usar imagem por digest, não tag mutável; confirmar nomes de entrypoints/rede Traefik do ambiente antes de ativar o modelo.

Volume dedicado `/var/lib/pedehub-maintenance/inbox`, proprietário UID/GID 1000, diretório 0700. Configuração e chave em arquivos separados protegidos, montados somente leitura; gerar chave aleatória de **32 bytes** e guardar cópia em escrow fora da VPS. Não reutilizar a senha GPG nem publicar valores. Configuração privada:

```json
{
  "directory":"/var/lib/pedehub-maintenance/inbox",
  "keyFile":"/run/secrets/inbox-key",
  "host":"0.0.0.0", "port":3482,
  "mercadoPagoSecret":"<ler do cofre>",
  "foodPlatformSecret":"<ler do cofre>",
  "foodConnectionSecrets":{"<connection UUID>":"<segredo específico, quando aplicável>"}
}
```

Usar os segredos já configurados para cada contrato/rota. Não inventar um segredo padrão para integração desconhecida. Recebimento global 99Food comprova assinatura da plataforma; a vinculação à loja continua sendo resolvida pelas rotinas existentes no replay. Se não for resolvida ou autorizada, o evento permanece não processado para reconciliação. Uma assinatura válida não concede tenant_membership nem elimina a validação de vínculo.

`receiver-egress.json` contém `{"denyAll":true,"destinations":[]}`: receiver não inicia conexão externa, apenas responde às conexões recebidas. O volume é independente do ciclo de vida do container e dos dois Supabases. Montagens, entrypoint e restrições devem fazer parte da definição persistida do serviço, não de comandos manuais em um container efêmero. Não alterar previews ou outros projetos.

O modelo roteia somente os webhooks de `api2.kigula.dpdns.org`, com prioridade maior que a API. Antes de manutenção, confirmar por eventos simulados assinados que todas as URLs efetivamente cadastradas nos provedores chegam ao receiver. Se houver URL legada/outro host, preparar também seu roteamento específico; não presumir cobertura de URLs que não foram inventariadas. O endpoint interno `/health` valida acesso ao SQLite e não deve ser publicado no router de webhooks.

Limites: 256 KiB por corpo, 120 requisições/minuto por processo, 32 conexões simultâneas, headers limitados, request timeout de 15 s e backlog cifrado de aproximadamente 1 GiB. O limite deve ser dimensionado antes da janela, sem remover a proteção. Há 503 em falha de persistência ou identidade/assinatura não comprovada, 429 em excesso de taxa e 413 em excesso de corpo; nenhum desses casos é anunciado como recebido com sucesso. Interromper a janela se capacidade, saúde ou persistência falharem. Os segredos e payloads nunca aparecem no log.

Preservação: provedor, rota, corpo bruto, query sem parâmetros duplicados, headers de assinatura, horário UTC, estado e tentativas ficam no payload autenticado/cifrado ou no índice mínimo. Hash de deduplicação cobre provedor/rota/corpo/query; eventos distintos do mesmo pagamento/pedido são preservados. Reentrega idêntica não cria outro registro; divergências não são silenciosamente sobrescritas. SQLite efetiva o commit antes da resposta. Quarentena não vira autorizada por simples alteração de status: validação é repetida no replay.

## 4. Replay, recuperação e backup do inbox

Executar `node infra-dev01-inbox-admin.cjs <config privado> status` em interface administrativa privada. Estados: pending, failed, processed e quarantine. Não excluir pendentes. Máximo de cinco tentativas automáticas por registro; esgotadas, o operador deve reconciliar a falha antes de nova tentativa. Não fazer loop sem limite nem confundir captura com processamento concluído.

Um retorno de falha, quarentena, conflito ou `ignored` (por exemplo tópico não suportado) permanece failed para reconciliação; não vira processed por ter retornado HTTP/objeto de sucesso. `ignored_duplicate` confirmado pelo mecanismo idempotente pode concluir o handoff. Os recibos e payloads permanecem preservados em ambos os casos.

Com todos os runners parados, produzir cópia consistente via `snapshot <destino privado novo>`; o comando usa `VACUUM INTO`, sem copiar somente o `.sqlite` aberto e ignorar WAL. Criptografar externamente essa cópia com o mecanismo GPG existente e incluir no checkpoint da janela, junto com configuração/segredos em armazenamento protegido e escrow separado da chave do inbox. Não fazer outro gerador/timer de backup. Restaurar cópia em volume novo e conferir abertura/assinaturas/contagens antes de substituir qualquer volume; não executar dois receivers em volumes divergentes para o mesmo router.

O lock persistente exclui runners concorrentes. Após crash do runner: parar **todos** os runners, preservar snapshot, ler o owner em `status` e executar `unlock --confirm-all-runners-stopped <owner exato>`. A chave é conferida decriptando os registros antes do desbloqueio. Não apagar registros, não limpar lock de um runner vivo. A captura pode continuar enquanto se recupera o runner. O teste de resposta perdida demonstra por que o destino precisa manter idempotência: uma transação pode ter confirmado antes de o receiver saber do sucesso.

Após reconciliação individual, usar `retry --authorize-reconciliation <receipt SHA-256>` para reiniciar as tentativas de um recibo. O comando exige ausência de runner ativo e autenticação do payload/assinatura no horário da captura; não transforma um evento sem assinatura válida em autorizado. Após restaurar um banco antigo, confrontar também recibos processed com o estado/idempotência do banco restaurado antes de reautorizar seus IDs. Nunca reabrir todos os eventos cegamente nem descartar pending/failed.

Replay real não é automático. Preparar configuração com `environmentFile` privado do target, além dos campos do receiver, e invocar `node infra-dev01-replay.cjs --authorize-replay <config privado>`. O runner exige maintenance DEV self-hosted e saída restrita; usa AppModule e rotinas existentes, sem um endpoint HTTP que aceite um timestamp de confiança. Validadores verificam a assinatura original usando o horário autenticado da captura dentro de AsyncLocalStorage. Isso não desliga expiração para novas requisições nem refaz assinaturas. Sem a chave de escrow e o recibo íntegro não há esse contexto.

Durante a validação, liberar somente provedores simulados na política do **runner isolado**. A política oficial mantém provedores reais bloqueados; autorizar replay real e eventual comunicação externa é gate separado. Não marcar processed se uma rotina retorna falha/quarentena; manter falhas para reconciliação. Confirmar IDs e contagens entre inbox e os registros de idempotência do destino, e só então autorizar eventual retomada dos consumidores.

## 5. Barreira concreta e limite de privilégios no Cloud

`scripts/infra-dev01-cloud-fence.sql` prepara uma sessão psql dedicada: transação, lock_timeout 10 s, locks SHARE de **todas** as tabelas relevantes em public/auth/storage/supabase_migrations e snapshot exportado. Não omite automaticamente tabelas sem privilégio. O script deve ser usado com `psql -X -v ON_ERROR_STOP=1 -f ...`, credenciais via arquivo/ambiente protegido. Guardar snapshot ID/PID em evidência privada e manter a sessão viva; não imprimir senha/URL de conexão. Não executado na origem neste incremento.

Durante a sessão: `pg_dump --snapshot=<id>` com o procedimento compatível aprovado; exportar histórico e inventário. Tentativas negativas, em transações com rollback e timeout curto, precisam cobrir conexões existentes/novas de REST/Auth/Storage, API, clientes diretos e role privilegiada. O teste local PG 17.11 comprova bloqueio de UPDATE para role comum e superusuário, leitura disponível, snapshot consistente e liberação reversível. Os testes negativos da janela não devem criar pedidos, cobrar ou tocar arquivos reais: usar fixtures de manutenção explicitamente aprovadas ou statements sem efeitos confirmados, dentro de rollback. Sem fixture segura, não afirmar que aquele canal foi testado.

Se uma sessão morrer, atingir timeout, falhar lock ou houver mudança de schema/versão/manifest, invalidar o snapshot final e abortar promoção. Após exportação e antes de abrir escrita no destino, comparar inventário de tabelas, migrations, sequences, usuários/vínculos, pedidos, estoque, ledger e manifest de Storage; o fence deve continuar válido. Não usar ausência observada de atividade como substituto do bloqueio.

**Limite concreto encontrado:** a role Cloud disponível é `postgres`, não superusuária; `supabase_admin` é superusuária. `postgres` tem pg_signal_backend, mas não é membro de supabase_auth_admin/supabase_storage_admin e não tem UPDATE em `auth.schema_migrations`, `storage.buckets_vectors`, `storage.migrations` e `storage.vector_indexes`. O script estrito não poderá ser declarado adquirido para todo o conjunto nessas condições. O teste local também confirma que uma role não superusuária com pg_signal_backend não pode terminar um backend de superusuário.

Locks não suspendem I/O físico do object-store, DDL administrativo ou criação de novos serviços. Storage exige impedir novas mutações de objetos, drenar uploads/deletes em andamento, então capturar metadados e bytes da mesma geração. Origem sem objetos versionados recuperáveis não pode depender de uma leitura posterior para reconstruir bytes sobrescritos. Não matar vacuum/exporter como se sua atividade fosse escrita de negócio; coordenar somente escritores relevantes. Os locks podem fazer manutenção interna aguardar, sem exigir desligamento global do PostgreSQL.

**Alternativa operacional necessária:** operação assistida pelo administrador/provedor Supabase para suspender os caminhos Auth/REST/Storage e quaisquer escritores gerenciados/privilegiados durante a exportação controlada, com acesso suficiente para obter o fence completo e garantir o Storage estável. Antes da janela, obter o mecanismo suportado e sua reversão, incluindo acesso direto com chaves/credenciais antigas e serviços internos que escrevam dados relevantes. Não solicitar senha de supabase_admin pela conversa nem assumir que project owner equivale ao superusuário SQL. Se o provedor não oferece essa suspensão, manter NO-GO até aprovar outra estratégia consistente, com seu escopo explícito; não omitir tabelas ou contornar proteções para declarar GO.

Inventário pontual: Edge Functions retornaram lista vazia; `cron.job` não existe no banco consultado, o que não prova ausência de jobs internos administrados pelo provedor. Foram identificados três serviços de preview PedeHub sem SUPABASE_URL explícita e a API oficial já no Self-Hosted. Previews com variável ausente são tratados como escritores potenciais até conferir sua configuração efetiva/fallback, sem desligá-los neste incremento. Frontends e clientes diretos continuam na matriz de escritores a controlar na janela.

Foi considerada também a barreira no gateway: a [API oficial permite desativar e reativar as chaves legadas](https://supabase.com/docs/reference/api/v1-update-project-legacy-api-keys). A leitura da origem encontrou tanto a chave legada quanto uma publishable habilitadas. Desativar só a legada não cobre a publishable, conexões SQL, serviços internos ou uploads assinados já emitidos; não foi executada nenhuma alteração de chaves. Essa medida parcial não substitui a suspensão/controlabilidade comprovada dos canais restantes e do Storage.

## 6. Evidências e parecer

- API real isolada, runtime production/dev, manutenção e pin de saída: health/live/ready 200, pedidos com sessão migrada autorizada 200; POST pedidos, GET OAuth e webhook direto 503. Nenhuma membership artificial. Após 65 s: 1 conexão permitida ao Supabase, 0 tentativas bloqueadas; não houve chamada financeira real para provar o bloqueio.
- Testes: MP/99Food assinados simulados, reinício abrupto do receiver, SQLite reaberto, troca do destino simulado, replay autorizado, resposta perdida, deduplicação, concorrência, quarentena, JSON inválido, falha de persistência, expiração de assinatura e bloqueio por rede de processo.
- Política persiste no entrypoint/config do serviço; regras não foram aplicadas ao firewall global nem instaladas antecipadamente na API oficial.
- Imagem de produção construída localmente, runtime final conferido contra os arquivos compilados/scripts atuais, dois containers substituídos com o mesmo volume: dados cifrados legíveis após reinício, apenas um recibo para reentrega idêntica e restrição de sockets ativa no novo processo. Teste reproduzível: `node scripts/infra-dev01-container-proof.cjs <imagem local revisada>`; não publica a imagem nem consulta Dokploy.
- Instalação frozen, build de todos os pacotes e testes locais: 465 testes API, oito cenários do inbox/transporte e um cenário PostgreSQL 17.11 que também executa o arquivo SQL preparado. A CI do HEAD final é registrada na PR.
- SSH válido reconfirmado, expira em 06/12/2026 às 21h de Brasília. Reconfirmar novamente antes da janela; não remover validação de host.

**GO para revisão dos controles implementados; NO-GO para iniciar a janela.** O impedimento restante da barreira Cloud é de privilégio/controle gerenciado comprovado, não uma lista genérica de riscos. A decisão específica é providenciar a operação assistida de suspensão/fence completo da origem ou aprovar outra estratégia de migração consistente. A API publicada antecipadamente também exige registrar seu checkpoint e confirmar ausência de deltas de negócio antes de qualquer substituição. O proprietário confirmou que não houve uso/escritas de negócio após a publicação.

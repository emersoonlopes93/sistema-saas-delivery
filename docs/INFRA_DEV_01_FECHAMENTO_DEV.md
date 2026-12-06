# INFRA-DEV-01 — Migração DEV concluída e preparação da PR #64

## Conclusão efetiva — 06/12/2026

**INFRA-DEV-01 concluída.** O Supabase Self-Hosted em `https://supabase-dev.kigula.dpdns.org` é o banco oficial DEV dos quatro serviços publicados. O Cloud permanece preservado para recuperação, sem utilização operacional pelos serviços oficiais. A PR #64 é somente preparação de performance para revisão, sem merge ou publicação nesta autorização.

| Gate | Evidência |
| --- | --- |
| Revisão independente e autorização | GO do proprietário para #63 no HEAD `91adaa35f93b5fb9e9d40f6217174cc3976d2af2` |
| Squash integrado | `56eb61db7a2e09eb8c6f9a39e62869402e9c98bf`, pai `198391fd2aece76414db76ae80904356bc263ae1` |
| Equivalência | Árvore integrada e revisada: `60688858cd81be0d1da0bbc53106f3421bd3ec6c` |
| CI pós-merge | [47669103241 — success](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47669103241) |
| API Dokploy | `ofmbjpt7k41jAclh5FUGY`, done; serviço oficial estável e healthy |
| Merchant Web | `dpl_DRgBPG2vJDAQmkEp9ioGHmWtKJnp`, READY |
| Platform Admin | `dpl_7BLnndqSabQrfQfs3eisML5dAsfX`, READY |
| Storefront | `dpl_GoAmJh3aP16TonxG3YTRrtvpi2Lx`, READY |

Todos os deployments acima usam o commit integrado. Na API, o checkout Git do build foi conferido sem alterações rastreadas, e os hashes de environment guard, manutenção e loader do container conferiram com o código revisado. Imagem efetiva: `sha256:7d02467183e1e2cb394bbb6ba0742e02191e4b19f4d693f93652252165d97161`.

### Publicação coordenada e runtime

As variáveis production de Merchant/Admin foram ajustadas antes do merge disparar os builds automáticos. Ambos usam URL e chave pública do Self-Hosted; não havia variável legada `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Escopos preview/development existentes foram preservados e não representam o ambiente oficial DEV. `NEXT_PUBLIC_API_URL=https://api2.kigula.dpdns.org` foi preservada; Storefront acessa Self-Hosted indiretamente pela API2 e suas imagens.

O conector Dokploy retornou erro, mas posteriormente enfileirou o deploy original. A execução alternativa iniciada via helper oficial foi encerrada para evitar dois builds simultâneos; seu registro `xgJouicNSVwuVn0qsSbT-` aparece como error com `CANCELED/context canceled`, sem promoção. O deploy efetivo é `ofmbjpt7k41jAclh5FUGY`, done; a aplicação também terminou em done. Esse histórico não foi apagado.

O conector não permite editar o ambiente da aplicação. A configuração persistente foi ajustada por SSH no registro exato da aplicação, mantendo criptografia Dokploy, cópia anterior protegida e comparação de todas as demais variáveis. Credenciais, keyring e CORS foram preservados.

Runtime conferido no container publicado:

```dotenv
NODE_ENV=production
APP_ENV=dev
SUPABASE_HOSTING=self-hosted
SUPABASE_URL=https://supabase-dev.kigula.dpdns.org
EXPECTED_SUPABASE_URL=https://supabase-dev.kigula.dpdns.org
EXPECTED_SUPABASE_PROJECT_REF=
ENV_GUARD_STRICT=true
ONLINE_PIX_ENVIRONMENT=sandbox
ONLINE_PIX_CHECKOUT_ENABLED=false
```

Continuam explicitamente false: INTEGRATIONS_WORKER_ENABLED, NINE9FOOD_POLLING_ENABLED, NINE9FOOD_FINANCIAL_API_ENABLED, NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED, NINE9FOOD_FINANCIAL_WORKER_ENABLED, MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED, MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED, FINANCE_LEDGER_POSTING_ENABLED, WEB_PUSH_ENABLED e WEB_PUSH_WORKER_ENABLED. Manutenção, inbox, egress restritivo temporário e fence não foram ativados; controles preservados para uso futuro. Não houve OAuth financeiro, replay, cobrança, estorno ou sincronização externa.

### Smoke e dados

Health/live/ready da API publicada: 200/200/200. Nova sessão de identidade migrada, refresh, logout e rejeição do refresh revogado passaram. No navegador publicado, catálogo, gestor de pedidos, PDV, KDS, cardápio e imagem Self-Hosted passaram; Platform Admin passou com MFA AAL2 usando o fator original. Nenhuma requisição Supabase Cloud apareceu no smoke. A proteção Vercel do Admin foi preservada, com acesso temporário autorizado pela conta conectada.

Após o deploy: **318 usuários, 322 tenants, 572 lojas, 984 pedidos, 80 objetos Storage e 57 migrations**. Nenhuma migration, restauração integral ou sobrescrita adicional. A consolidação autorizada e seus mapeamentos privados permanecem preservados. Charges pendentes, eventos em quarentena e relatório unknown continuam para homologação futura, sem processamento financeiro nesta publicação.

### Backup e recuperação

Backup existente no R2 `pedehub/supabase-dev/infra-dev01_20261206T072412Z.tar.gz.gpg`, 4.600.899 bytes; SHA-256 `0a686155cb3d197145492eaea06c081467afacb80d12b882ba7bda0c0d811b27`. Download externo/hash verified, monitor `BACKUP_HEARTBEAT_VERIFIED`. Checkpoint cobre os 984 pedidos após a consolidação; o job diário e a política de retenção existentes foram preservados. Não foi repetida restauração/benchmark. Recuperação segue [INFRA_DEV_01_RECOVERY.md](INFRA_DEV_01_RECOVERY.md), preservando deltas antes de qualquer eventual retorno ao Cloud.

[Trello de encerramento](https://trello.com/c/C4B2UoqQ/31-infra-dev-01-self-hosted-oficial-dev-conclu%C3%ADdo). STATUS/ROADMAP/matriz/inventário de variáveis e este relatório são atualizados na mesma branch da #64 junto da integração solicitada; não alteram a árvore do HEAD #63 aprovado nem publicam performance. HEAD e CI finais da #64 ficam registrados na descrição da PR e na entrega para evitar commits autorreferentes.

### Preparação da #64

A main real `56eb61d` foi incorporada à branch `feat/mvp17.1.2-performance`. Os quatro conflitos eram apenas os registros documentais de STATUS, ROADMAP, matriz e ambiente; foram preservados os conteúdos das duas entregas. O workflow mantém as verificações de infraestrutura e performance, inclusive a suite 99Food após todos os testes que consomem o build de produção. Validação completa do resultado e evidências são registradas na mesma Draft PR #64. **Não há autorização de merge/deploy da #64.**

---

## Registro histórico dos pré-checks — anterior à publicação

Atualizado em 06/12/2026. Esta decisão do proprietário substitui os requisitos anteriores de fence absoluto, intervenção administrativa Cloud e ativação obrigatória de manutenção/inbox para este DEV sem clientes comerciais. Os controles existentes ficam preservados e desativados por padrão. Não foram criados novos mecanismos de infraestrutura.

## Estado efetivo

| Serviço publicado | Banco efetivo | Evidência |
| --- | --- | --- |
| API oficial Dokploy | Self-Hosted | Serviço exato `projeto-saas-delivery-dev-backend-api-oihlpm`, Application ID `76gZMzgNE91jL716Qo9hk`; host do ambiente inspecionado; readiness 200 |
| Merchant Web | Cloud para Auth/Supabase; API no Self-Hosted | Bundle publicado contém a origem Cloud e API2; ainda requer atualização coordenada de URL/chave e rebuild |
| Platform Admin | Cloud para Auth/Supabase; API no Self-Hosted | Bundle publicado conferido por acesso autenticado Vercel, sem remover proteção; ainda requer atualização coordenada |
| Storefront | Self-Hosted via API2 | Cardápio publicado 200, origem Self-Hosted nas imagens e API2 no bundle; não depende de cliente Supabase direto para autenticação |

Os três deployments Vercel observados estavam READY em `main@198391fd2aece76414db76ae80904356bc263ae1`. A API já foi alterada/publicada pelo proprietário. Portanto não existe alegação de publicação integral desta branch nem de login homogêneo nos frontends oficiais antes do próximo deploy.

## Dados preservados e consolidação autorizada

| Medida | Cloud preservado | Self-Hosted após consolidação |
| --- | ---: | ---: |
| Usuários Auth | 318 | 318 |
| Tenants | 322 | 322 |
| Lojas | 572 | 572 |
| Pedidos | 978 | 984 |
| Objetos Storage | 80 | 80 |
| Histórico de migrations | 57 | 57 |

A verificação pontual de pedidos encontrou 968 UUIDs comuns, 10 exclusivos do Cloud e 6 exclusivos do Self-Hosted; os metadados comparados nos comuns não divergiam. Todos os exclusivos tinham origem 99Food. O proprietário autorizou explicitamente consolidar no Self-Hosted. Isso substitui a informação anterior de ausência de escritas depois da publicação antecipada.

Foram importados somente os 10 pedidos Cloud e 218 registros vinculados: 11 itens, 31 modificadores, 31 históricos de status, 10 vínculos de integração, 103 eventos de integração, 21 notificações, 10 registros de pagamento e 1 evento histórico de pagamento. Não foram chamados provedores nem executados jobs/replay. Todas as FKs permaneceram ativas; os triggers de aplicação dessas nove tabelas foram suspensos apenas na transação para não gerar novos efeitos, e reativados antes do commit. Verificação posterior: zero triggers de usuário desativados.

A primeira tentativa abortou integralmente por colisão da numeração interna. Na transação concluída, seis pedidos importados receberam números novos acima dos números/counters existentes; os números das notificações correspondentes acompanharam o ajuste. UUIDs, referências 99Food, valores, datas e estados foram mantidos. O mapeamento original/novo, exportação seletiva e log ficam no diretório privado protegido de recuperação. Nenhuma linha preexistente de pedido foi alterada: comparação integral das 974 linhas anteriores validada dentro da transação. Counters de loja foram apenas avançados quando necessário. Cloud não recebeu escrita, migration ou exclusão.

As consultas financeiras rápidas antes da consolidação eram iguais nos dois ambientes: charges confirmadas 2, falhas 9, pendentes 2, reembolsadas 1; eventos de provedor processados 17/quarentena 3; jobs de relatório concluídos 1/estado unknown 1. Esses estados permanecem preservados, sem liquidação, recuperação, reembolso ou sincronização externa automática. Não se presume que sejam operações comerciais, nem se descartam esses registros por serem DEV.

## Backup e saúde

Checkpoint posterior à consolidação, gerado pelo serviço de backup já instalado:
- Arquivo R2: `pedehub/supabase-dev/infra-dev01_20261206T072412Z.tar.gz.gpg`.
- Tamanho: 4.600.899 bytes.
- SHA-256: `0a686155cb3d197145492eaea06c081467afacb80d12b882ba7bda0c0d811b27`.
- Upload, download externo e SHA-256: status `verified`, 06/12/2026 07:24:13 UTC.
- Banco principal/serviços, Storage, configurações oficiais e keyring incluídos pelo job existente cifrado com manifest. Nenhuma restauração adicional foi repetida.
- Monitor `BACKUP_HEARTBEAT_VERIFIED`; timer diário ativo. Retenção local 7 dias/mínimo 3, R2 30 dias/mínimo 7. Nenhuma exclusão de retenção nesta execução.
- Onze containers Supabase saudáveis, nenhum container pausado; cerca de 155 GiB livres (20% usados).
- SSH temporário validado com host pinado, expira em 07/12/2026 00:00 UTC (06/12 às 21h de Brasília).

O novo backup foi necessário para cobrir a consolidação autorizada. Nenhum timer, mecanismo paralelo ou restauração de ensaio foi criado. Recuperação completa segue o [runbook existente](INFRA_DEV_01_RECOVERY.md).

## Financeiro e smoke

Configuração efetiva oficial inspecionada, sem alteração pelo agente: `NODE_ENV=production`, `APP_ENV=dev`, `ONLINE_PIX_ENVIRONMENT=sandbox`. Explicitamente false: `ONLINE_PIX_CHECKOUT_ENABLED`, `INTEGRATIONS_WORKER_ENABLED`, `NINE9FOOD_POLLING_ENABLED`, as três flags financeiras 99Food, `MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED`, `MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED`, `FINANCE_LEDGER_POSTING_ENABLED`, `WEB_PUSH_ENABLED` e `WEB_PUSH_WORKER_ENABLED`. Manutenção/bloqueio externo temporário não configurados (defaults false).

Autenticação migrada no Self-Hosted aprovada; administração usa MFA AAL2. Na API oficial: readiness, catálogo, listagem de pedidos, catálogo PDV, KDS, identificação do administrador, cardápio público e imagem responderam 200. Não houve criação de pedido/pagamento nem escrita operacional nos smoke tests. A homologação anterior dos três frontends isolados, SMTP/PKCE/refresh/logout/RLS/Realtime permanece válida; não foi repetida uma auditoria integral. O login dos frontends oficiais Merchant/Admin ainda precisa do smoke posterior à publicação coordenada.

Os mecanismos temporários de manutenção/inbox/egress/fence continuam disponíveis para uso futuro, desligados por padrão. Flags não equivalem a uma barreira absoluta contra toda chamada manual; credenciais financeiras não foram removidas e nenhuma ação manual de integração foi testada. Pagamentos reais, OAuth financeiro, replay e sincronizações externas permanecem fora da liberação, sujeitos à homologação e autorização específicas.

## Integração e publicação preparadas

1. Revisar este HEAD na mesma Draft PR #63, com CI completa verde e sem conflitos com main. A instrução anterior do proprietário de não fazer merge do novo HEAD antes da revisão independente permanece atendida.
2. Após autorização específica de merge, integrar #63 na main, preservando o Cloud e os deployments atuais como checkpoints. Não aplicar migrations: as 57 versões já existem no destino.
3. Após autorização de publicação/variáveis, atualizar juntos nos projetos Vercel Merchant `prj_pDtbOBzE7f5l9wdNrk7lUmnetA4e` e Admin `prj_gYtPvyAPmwQKtkah7gYXSFDCzYRL` os valores production de `NEXT_PUBLIC_SUPABASE_URL` para `https://supabase-dev.kigula.dpdns.org` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` para a chave pública correspondente pelo canal protegido. Conferir eventual fallback `NEXT_PUBLIC_SUPABASE_ANON_KEY` para evitar mistura. Manter `NEXT_PUBLIC_API_URL=https://api2.kigula.dpdns.org`; nunca disponibilizar chave administrativa ao navegador. As variáveis retornadas pelo conector ficaram cifradas, por isso a origem publicada foi comprovada no bundle.
4. Rebuild/publicar os três frontends no commit integrado; Storefront já consome API2 e imagens do destino. Publicar a API no mesmo código integrado mantendo seu destino atual e todas as flags financeiras false, keyring e APP_ENV dev. Não ativar mecanismos temporários só por estarem implementados.
5. Confirmar os bundles Merchant/Admin no Self-Hosted; realizar login/logout/renovação e MFA com novas sessões, pois sessões Cloud anteriores não são transferíveis. Executar leitura de catálogo/imagens/menu/pedidos/PDV/KDS/admin. Só declarar a migração integral concluída depois dessa publicação e smoke.
6. Se falhar, manter dados dos dois bancos; reverter deployment/configuração a um checkpoint coerente de todos os serviços. Preservar os 984 pedidos no Self-Hosted e seus backups: não restaurar por cima nem redirecionar parcialmente descartando as seis linhas exclusivas. Uma volta ao Cloud após novas escritas exige reconciliação seletiva autorizada. Cloud permanece disponível para recuperação, sem exclusão.

## PR #64 preparada para a próxima integração

HEAD de performance `952c0b545015240fb67b4dd9b946faa92b0887ad`, CI aprovada [47587699836](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47587699836). A simulação sem modificar os worktrees encontrou conflitos somente em `STATUS_DO_PROJETO.md`, `docs/ROADMAP.md`, `docs/MATRIZ_FUNCIONALIDADES.md` e `docs/AMBIENTE_E_VARIAVEIS.md`; o workflow mesclou automaticamente. Após #63 entrar na main, integrar a main real na branch da #64, manter os registros dos dois incrementos nesses quatro arquivos e executar CI completa no resultado. Não confundir a CI atual da #64 com validação de uma main futura. A PR #64 não foi alterada nesta preparação.

## Critérios de encerramento

Dados DEV consolidados e checkpoint externo verificado; controles e evidências preservados. Permanecem somente revisão/autorizações de integração e publicação coordenada, smoke dos frontends oficiais após o rebuild e atualização/CI da #64 sobre a main efetivamente integrada. Não existe bloqueio por fence administrativo ou auditoria extensa. Sem merge, deploy ou mudança de variável oficial pelo agente nesta etapa.

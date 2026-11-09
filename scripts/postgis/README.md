# Homologação espacial isolada — 03C.4

Estado em 09/11/2026: **homologado no GitHub Actions**, [run42577778011](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42577778011), PostgreSQL17.11/PostGIS3.7.0 em `extensions`, `POSTGIS_ISOLATED_EXIT_CODE=0`. 11 assertivas de cobertura +30 de geometria/segurança/integridade, 36 mutações negativas rejeitadas e concorrência em duas sessões aprovadas. Sem falhas. Logs/limitações completos no STATUS/ADR013. O computador local continua sem Docker/PostgreSQL/psql/WSL: nenhum software instalado. Nenhuma conexão Supabase utilizada.

## Execução reproduzível quando houver Docker

Pré-requisito: Docker Engine/Desktop com Compose v2, containers Linux e memória suficiente para PostgreSQL/PostGIS. A instalação do Docker no computador depende de autorização separada. Na raiz do repositório:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/postgis/run-isolated.ps1
```

O Compose usa `postgis/postgis:17-3.7` por padrão; o CI também constrói `saas-postgis:17-3.3.7` de fonte upstream com checksum fixo, via `Dockerfile.postgis-3.3.7`. O [run 42581366381](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/42581366381) aprovou PostgreSQL17.11 com ambas versões, inclusive 18 assinaturas verificadas em `signatures.sql`. As bibliotecas e componentes opcionais da imagem 3.3.7 podem diferir do DEV; consulte ADR013. Rede interna, nenhuma porta publicada, dados em tmpfs, somente scripts e migration exata montados para leitura. Não é upgrade de banco existente: todo banco nasce descartável. A senha declarada é exclusiva do container, não uma credencial DEV. O runner não lê `.env` nem recebe URL de conexão. Todo psql roda com `docker compose exec` dentro desse container. O comando de inicialização define o marcador `saas.isolated_geo_test=true`; baseline e preflight recusam identidade incompatível antes do DDL correspondente.

O banco `saas_delivery_geo_test` nasce de `template0`: a proposta precisa instalar PostGIS em `extensions`, sem herdar a instalação padrão do docker-postgis no banco `postgres`. O baseline contém apenas o subconjunto de tabelas/roles necessário: não reproduz Auth, JWT, PostgREST, Guards ou toda a plataforma Supabase. Não serve como comprovação desses componentes.

Ordem: baseline → preflight PostgreSQL17/identidade/PostGIS ausente → proposta SQL → assertivas/cobertura com rollback → geometria/roles/auditoria com rollback → duas sessões concorrentes reais e limpeza por UUID exato. O runner interrompe no primeiro erro. `POSTGIS_ISOLATED_EXIT_CODE=0` só é impresso após todas essas etapas. Preservar o log completo com versões e planos EXPLAIN. Conferir também o exit code do processo.

O container permanece disponível para inspeção. Para encerrá-lo:

```powershell
docker compose -p saas-geo-audit -f scripts/postgis/compose.yaml stop
```

Os dados tmpfs desaparecem ao parar o container. Uma execução nova precisa de um banco novo; o preflight recusa reaplicar a proposta sobre um banco já migrado. Não alterar o destino para reaproveitar o roteiro contra Supabase. Não executar baseline/proposta manualmente em DEV.

## Matriz executada no container (limites de evidência preservados)

| Casos solicitados | Roteiro / limite da evidência |
| --- | --- |
| 1–10: Polygon, inválido, MultiPolygon, interno/externo/fronteira, raio, faixa, exclusão ativa/inativa | `validate-geographic-postgis.sql` e `security-and-geometry.sql`; inclui buraco/fronteira do buraco, vazio, coordenadas fora do limite, >500 vértices, >20 anéis e >10 polígonos. |
| 11–18: prioridade, taxa, data, UUID, exclusão prevalente, loja vazia, LEGACY/SHADOW | Mesmos SQLs. UUID empatado usa ajuste de timestamp com trigger de versão temporariamente desligado **apenas no fixture isolado**, dentro de rollback; não é comportamento da migration. LEGACY/SHADOW validam só o resolvedor, não checkout. |
| 19–20: tenant/store | FK composta, imutabilidade de escopo, resolvedor com par inválido e UPDATE com predicados explícitos. **Não comprovam autorização HTTP**: service_role tem BYPASSRLS; endpoints espaciais ainda não existem. |
| 21–24: roles/grants | Chamadas SQL como anon/authenticated, INSERT/UPDATE/resolvedor como service_role sem USAGE em private, RLS/policies e auditoria. Helpers temporários recebem USAGE apenas no schema temporário. |
| 25: índices | EXPLAIN ANALYZE BUFFERS de predicados espaciais, com seqscan desabilitado para examinar elegibilidade. **Ainda exige análise dos planos do resolvedor completo e volume representativo**; não é benchmark nem prova automática de uso adequado em produção. |
| 26–30: concorrência/versão/auditoria | `concurrency.sh`: dois processos psql, UPDATE mesma versão, um WIN e um CONFLICT (zero linhas), versão 2, taxa 600, exatamente INSERT+UPDATE no audit. Não é HTTP 200/409. |
| 31–32: rollback e rejeição sem audit | Revogação temporária de INSERT no audit para forçar erro 42501 e verificar rollback; UPDATE obsoleto sem incremento/audit. Tudo em transação revertida. |

O helper `assert_coverage` compara todos os campos obrigatórios com `IS DISTINCT FROM`. Os quatro controles positivos e **36 mutações negativas** (ausência/null/JSON incompleto) foram executados com os resultados esperados. A contagem de 11 assertivas de cobertura inclui esses quatro controles e sete chamadas de regras reais.

## Revisão de privilégios

A proposta mantém funções `SECURITY INVOKER`, `search_path=''`, nomes qualificados, RLS habilitada e nenhum acesso direto para anon/authenticated. service_role recebe apenas SELECT/INSERT/UPDATE nas áreas/modos, SELECT/INSERT no audit e EXECUTE no resolvedor. Não recebe DELETE nem EXECUTE direto nos triggers privados, tampouco novo USAGE em private. Os triggers são vinculados por OID pelo proprietário da migration; a checagem de EXECUTE ocorre na criação do trigger no PostgreSQL 17. **Runtime comprovado no container**: service_role executou INSERT/UPDATE com os triggers e auditoria sem private.USAGE. Isso não concede autorização de aplicação DEV.

O ator vem do backend autorizado na futura integração; constraints/FKs não comprovam que corresponde ao usuário de uma requisição. O backend deverá validar identidade/RBAC/entitlement, incluir tenant/store/id/version no UPDATE e converter zero linhas em HTTP 409. Nenhuma dessas rotas foi adicionada aqui.

## Regressão da UI sem alterar DEV

Após build do monorepo:

```powershell
pnpm.cmd exec playwright test --config playwright.geographic-ui.config.cjs
```

Esse teste inicia somente o merchant-web no Edge, fornece respostas locais de contexto, bloqueia requests externos e não inicia API. Testa importação/exportação/consentimento atual, raio/faixa, desenho real Terra Draw, troca de loja, temas, larguras, console e botões remotos desabilitados. É regressão isolada de interface; não comprova Auth ou PostGIS. Não executar a suíte conectada/settings contra DEV sob a autorização atual, pois ela cria fixtures remotos.

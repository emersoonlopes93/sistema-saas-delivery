# Integração administrativa HTTP e PostGIS — 03C.4

## Contrato e segurança

O módulo `delivery-areas` oferece GET/POST `/delivery-areas`, GET/PATCH `/delivery-areas/:id`, GET/PUT `/delivery-areas/mode` e POST `/delivery-areas/test-point`. A lista admite `limit` (até 100), `offset`, `effect`, `kind` e `active`, e retorna total e versões. O PATCH exige `expectedVersion`; a atualização condiciona simultaneamente tenant, loja, ID e versão. Resultado ausente no escopo é 404; versão antiga, 409. O cliente conserva o rascunho e permite recarregar a versão atual.

AuthGuard, TenantGuard, StoreGuard, PermissionsGuard e EntitlementsGuard validam a sessão e o contexto; exige-se `STORE_SETTINGS_MANAGE` e módulo `catalog`. O backend deriva tenant, loja e ator dos guards e rejeita campos adicionais no body. `service_role` permanece exclusivamente no backend. A RPC é invocada após autorização; seu limite de 30 testes por minuto é local ao processo e precisa de mecanismo compartilhado quando houver múltiplas instâncias. Falhas internas não são traduzidas em uma falsa decisão `outside`.

Polygon/MultiPolygon chegam como GeoJSON `[longitude, latitude]`; círculo e faixa chegam como centro e distâncias. O backend grava EWKT SRID 4326 e solicita explicitamente `geometry::text,center::text` ao PostgREST: em testes reais a representação padrão GeoJSON podia limitar a precisão, enquanto o cast devolveu HEXEWKB. A leitura decodifica EWKB e valida SRID; PostGIS mantém as constraints topológicas. O trigger mantém a versão e registra o usuário humano enviado pelo backend na mesma transação; falha de auditoria reverte a alteração.

LEGACY permite administrar áreas sem alterar o checkout nominal. SHADOW requer confirmação e permite consulta administrativa por ponto, também sem afetar pedidos. Não existe modo GEOGRAPHIC nesta etapa. O editor separa rascunhos e áreas persistidas, solicita confirmação em troca de contexto com edição pendente e cancela requisições antigas ao desmontar a tela.

## Validação e limites

Foi usado PostgreSQL 17.11/PostGIS 3.3.7 descartável, PostgREST e Supabase Auth locais, sem conexão ao Supabase DEV. A integração HTTP exercitou geometria, buracos e SRID, quatro formatos, escopo de loja, validação de entradas, permissão, entitlement, modo, resolução, concorrência 200/409, ator e auditoria. Uma sessão Auth local real também confirmou os guards e o bloqueio de acesso direto de `authenticated`; uma sessão anon local foi bloqueada. A falha deliberada de inserção na auditoria, dentro de transação revertida, impediu a alteração. Os testes não provam entrega de e-mail ou recuperação de senha.

Para a medição, 5.000 áreas sintéticas sobrepostas (1.250 polígonos, 1.250 faixas, 2.500 raios, incluindo 1.250 exclusões) foram inseridas e revertidas em transação. Com estatísticas atualizadas e sem forçar o planejador, `EXPLAIN (ANALYZE, BUFFERS)` observou listagem 2,920 ms, polígono 1,201 ms, raio 5,471 ms, faixa 4,738 ms, exclusão 3,822 ms, predicado combinado 8,354 ms e RPC 12,907 ms. O plano utilizou GiST para consultas espaciais e varredura sequencial na listagem; são medições locais pontuais, não metas nem benchmark de produção. A saída completa permanece no arquivo temporário local `saas-03c4-performance.log`.

Nenhuma fixture foi criada no DEV nesta execução, nenhuma migration adicional foi aplicada e checkout, `delivery_zones` e `create_public_order` não foram alterados. A execução de checkout transacional isolado continua uma validação separada; a preservação nesta etapa é sustentada pela ausência de alterações nos respectivos arquivos e funções, não por novo E2E comercial. A futura integração com checkout, geocodificação e infraestrutura de produção depende de gate próprio na 03C.5. Rotação da credencial DEV anteriormente exposta permanece pendente de confirmação.

A troca de loja foi exercitada no Edge. Um teste visual adicional reteve a resposta de listagem da loja anterior até depois da troca e confirmou que ela não substitui a loja atual; a requisição é cancelada no desmontar. Ainda falta comprovar esse cenário especificamente para salvamento em voo. A suíte com Auth real utilizou serviços locais descartáveis preparados operacionalmente; ainda é necessário empacotar sua preparação em um único harness reproduzível.

Após os testes, os quatro containers sintéticos e sua rede foram removidos; o container isolado da restauração do backup anterior permaneceu ativo. A medição espacial usou `ROLLBACK`. Nenhum comando SQL de limpeza destrutiva foi executado no DEV.

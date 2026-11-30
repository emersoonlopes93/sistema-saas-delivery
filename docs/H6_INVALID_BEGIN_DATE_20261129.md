# H6 — Data inicial rejeitada e recuperação segura

O Mercado Pago retornou HTTP 400 invalid_begin_date no job e7e837db-8694-4a80-8d41-ce67c79a545b. A API enviava diretamente timestamps do PostgREST. A documentação oficial exemplifica datas UTC com Z e segundos. O adapter agora valida timestamps explícitos, converte offsets para UTC e serializa com precisão de segundos; o intervalo civil original mantém milissegundos no banco. A aceitação real desse formato não foi comprovada e permanece sujeita à homologação autorizada.

O estado unknown/rejected decorre de retomar consulta após rejeição comprovada. A migration #51 substitui a RPC de retry para conferir sob lock a última submissão, uma rejeição HTTP definitiva posterior no histórico, escopo tenant/loja, ausência de IDs, arquivo, relatório associado e lease ativo. A transição é autorizada explicitamente e idempotente; o histórico permanece preservado. Resultado desconhecido genuíno não é reenviado. A API impede que a retomada descarte uma rejeição conhecida. A interface diferencia rejeição e resultado desconhecido, exibe diagnóstico técnico e não informa agendamento quando nada foi agendado.

Migration #51 preparada para PostgreSQL 17.11 descartável. O DEV permanece em 50/50; a #51 não foi aplicada remotamente. O novo código depende da #51 antes de ser publicado. Sua aplicação requer autorização específica, backup/restauração e gate de migrations. Deploy e geração real também são gates separados. Não alterar manualmente os jobs nem os pedidos #94 e #171.

Fontes: https://www.mercadopago.com.br/developers/pt/reference/releases-report/create-report/post e https://www.mercadopago.com.br/developers/pt/docs/reports/released-money/api.

Validações locais: build do monorepo; 496 testes offline (e mais 16 testes concentrados de contrato após o último acréscimo); dez testes de navegador; PostgreSQL 17.11 descartável com 51 migrations, fencing, escopo e seis tentativas concorrentes de retry; verificação de documentação e diff. A #51 nunca foi aplicada no DEV.

E2E completo com API NestJS, PostgREST, PostgreSQL descartável, simulador Mercado Pago e navegador: MVP13BC_FULLSTACK_E2E_PASS. Ledger foi exercitado somente no ambiente isolado.

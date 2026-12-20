# MVP-24A — Notificações transacionais WhatsApp (P0 pré-piloto)

## Kickoff — 20/12/2026
Escopo aprovado anteriormente no [Trello](https://trello.com/c/45w0elBn/39-p0-mvp-24a-notifica%C3%A7%C3%B5es-transacionais-ao-cliente-via-whatsapp). A logística MVP-20C/22C está encerrada no DEV. Base funcional `main@3740cbee84bf11afffd6ad6e213fd9f3d041a7b7`. Este plano registra o início da análise técnica; não representa implementação nem autorização de env, migration, envio ou deploy.

## Reutilização confirmada no repositório
- `NotificationsModule` e filas Web Push/FCM atendem notificações operacionais a funcionários: reutilizar padrões de fencing, isolamento e worker, não confundir destinatários.
- Portal consumidor possui `whatsappOptIn` opcional (default false) em `packages/contracts/src/whitelabel-portal.ts` e preferências de perfil. Texto atual inclui benefícios; não assumir autorização transacional específica do checkout. Criar consentimento explícito, separado de marketing, vinculado ao pedido, finalidade, número normalizado e versão da política; permitir revogação.
- `OrdersService.publicTracking` lê o pedido por `public_token`, inclui status/linha do tempo; usar URL oficial do Storefront e tratar token como credencial bearer. Não publicar detalhes de outros pedidos nem expor token em logs, métricas ou dados de suporte.
- A origem dos eventos deve ser o estado autoritativo de pedidos/payment_status e eventos de corrida já existentes, e não cliques do Merchant/Driver. Não notificar marketplace sem capacidade/autorização documentada.

## Incrementos de implementação
1. Auditar versão, licença, API e condições de uso do Evolution Go já previsto pelo proprietário; verificar se o provedor é autorizado para o fluxo pretendido. Se não for viável ou seguro, deixar adapter simulado e apresentar alternativa oficial Meta Cloud API. Não contornar restrições da plataforma. Separar interface do adapter; não depender estruturalmente do provedor.
2. Contratos de consentimento, preferências, conexão por tenant/unidade, catálogo de eventos e mensagens em português; entitlement próprio alinhado ao comercial existente sem cobrança automática adicional.
3. Migration candidata: registros auditáveis de consentimento e revogação, configurações isoladas, outbox transacional idempotente com unicidade por evento/destinatário, leases fencing e estados definidos (pendente, enviado/aceito pelo provedor, confirmado, falha, incerto, suprimido). RPCs service_role, RLS/isolamento e limites. Não copiar telefones para logs e armazenar somente dados necessários, retenção definida.
4. Worker com rechecagem de consentimento, escopo, status atual e entitlement antes do envio, retentativa limitada somente para falhas seguras, sem duplicar entrega em timeout incerto, circuit breaker e monitoramento. Falha do provedor não bloqueia checkout/logística. Validar webhook autenticado, idempotente e sem confiar cegamente no status.
5. Merchant Web: tela de conexão e estado, configuração por loja, eventos, mensagem de teste para número autorizado, histórico/erros/consumo. QR somente se suportado por integração autorizada. Sem chaves em browser. Storefront: checkbox opcional claro no checkout, escolha de telefone, revogação acessível e tracking independente.
6. Eventos P0: recebido/confirmado, pronto para retirada, saiu para entrega, concluído/cancelado, pagamento confirmado se aplicável; preparação e chegada apenas com evento autoritativo, sem inferir ETA. Suprimir obsoletos e deduplicar. PWA permanece complementar.
7. Testes isolados com provedor fake, rollback e criação de pedidos real PG descartável: concorrência, evento fora de ordem, falha de rede, timeout incerto, revogação/opt-out, duas lojas/tenants, autorização e ACLs, pedido de marketplace, ausência de segredo/telefone/token em log; UI responsiva e link correto. CI completa antes de merge; migration e publicação DEV em gates separados. Envio real apenas a número consentido após autorização específica e configuração segura.

## Fora do escopo
Chatbot/IA, marketing, recuperação de carrinho, OTP, central de mensagens, cobranças adicionais e segundo adaptador simultâneo. A homologação sandbox do MVP-13D.2, pendência de rotação Geoapify se aplicável, INFRA-PROD e MVP-16C continuam gates independentes antes do piloto comercial. Não ativar cobrança externa ou canais financeiros nesta frente.

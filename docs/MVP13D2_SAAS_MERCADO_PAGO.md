# MVP-13D.2 — Cobrança de faturas SaaS via Mercado Pago

Candidato de implementação sobre main d29c01d. A integração usa a API Orders do Checkout Pro em modo manual: checkout hospedado, pagamento avulso da fatura existente (Pix, boleto e cartão conforme disponibilidade do provedor). O valor vem da fatura, não do browser. Não usa conta OAuth da loja, split ou ledger dos pedidos.

- Migration candidata #76 cria tentativas de checkout com RLS e ACL exclusivamente de serviço. Reserva atômica por fatura/revisão, chave de idempotência persistida. Fatura aberta com tentativa incerta não pode ser anulada/revisada/baixada manualmente.
- O webhook de Orders valida HMAC e consulta a API autenticada. Só baixa o valor integral quando processado/acreditado, reconciliando recebedor, referência, moeda, ambiente e valor. Divergências e estornos após baixa exigem revisão; não movimenta dinheiro nem reabre fatura paga.
- Admin Billing oferece configuração de disponibilidade e consulta das tentativas. Merchant (owner) abre checkout e acompanha a fatura. O retorno do navegador não comprova pagamento.
- Credenciais isoladas no backend, flag false por padrão e habilitação auditada com MFA no Admin. Sem credenciais, pagamento manual continua disponível.
- Para homologação sandbox, criar aplicação da plataforma no Mercado Pago; configurar SAAS_BILLING_MP_* conforme AMBIENTE_E_VARIAVEIS; cadastrar tópico orders_v2 e URL da API /api/public/saas-billing/webhooks/mercado-pago; habilitar apenas mediante autorização; testar checkout, métodos disponíveis e confirmação. Não usar credenciais de lojistas.
- Ordem da implantação: migration candidata #76, API, Admin e Merchant. Não habilitar cobrança real sem homologação.
- Recorrência, fiscal e devolução automática fora do escopo. Tentativas com resultado externo desconhecido exigem consulta administrativa; sem ID externo e fora da janela de retry idempotente, intervenção para investigar no provedor antes de qualquer liberação.

Referências: https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/create-order ; https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/notifications ; https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro/get-order/get

# MVP-16F — Cadastro, configuração inicial e acompanhamento de novos cadastros (candidato)

## Escopo implementado

- Cadastro responsivo, confirmação de e-mail e convites preservados; opção não obrigatória de ajuda por e-mail.
- Assistente em três etapas (negócio, loja/endereço e operação), com seleção de dias e horário, retirada, entrega por bairro, taxa inicial e pagamento no recebimento. A primeira faixa por distância, coordenadas geográficas e horários individualizados continuam nas telas existentes do gestor; não há integração de pagamento online nem importação de catálogo nesta etapa.
- A criação do tenant/loja e as configurações iniciais são feitas na mesma transação de onboarding, preservando o RPC anterior internamente e retornando sem alterar lojas existentes em retries.
- Rascunho local e remoto com tentativa automática após pausa de 1,2s, salvamento manual e comparação de revisão para evitar sobrescrita entre dispositivos. Versão remota é preferida na retomada; senha, telefone, documento e endereço completo não são armazenados no rascunho. A retomada exige informar os campos obrigatórios novamente. Rascunhos são removidos na conclusão ou exclusão da conta; não existe rotina periódica de expurgo de contas inativas.
- SaaS Admin: área Novos cadastros com paginação, estágios de confirmação/configuração e recorte dos últimos 30 dias. Apenas cadastros sinalizados pela tela merchant neste incremento; não inclui consumidores, equipe ou contas com vínculo de tenant. Acessível somente a quem possui gestão de empresas e MFA AAL2. E-mail somente após confirmação e opção voluntária de ajuda; não dispara mensagens. Não é uma ferramenta completa de CRM com campanhas, notas, responsáveis ou exportação; automação comercial permanece futura.
- A migration candidata #80 contém RLS/ACL restritivos, RPC de atualização de rascunho com lock de identidade, e consulta privada dos cadastros. Nenhuma tabela nova expõe dados diretamente a clientes anon/authenticated.

## Gates

Builds locais API, Merchant Web e Platform Admin e testes direcionados de API aprovados. Teste PostgreSQL 17.11 adicionado à CI; o executor atual não tem Docker nem PostgreSQL local. Antes de merge e publicação operacional: CI verde incluindo teste PG, revisão de segurança, backup e restauração testada, gate de migrations em DEV, homologação real de cadastro, retomada, fluxo de entrega, ACL e admin em desktop e mobile. Dados/ambientes remotos permanecem intocados. A migration PROD exige gate independente.

# MVP-21A — encerramento do escopo DEV

Em 10/12/2026 o proprietário confirmou 7/7 critérios da recuperação de senha: solicitação pelo APK, recebimento de e-mail, abertura pelo App Link, definição de senha, login, rejeição de reutilização e abertura a frio. Resultado informado pelo proprietário, sem coleta de senha, link ou código. Em um Redmi 12 foi necessário habilitar a abertura de links compatíveis nas configurações Android; o primeiro encaminhamento para o app falhou antes desse ajuste.

As PRs #71, #72 e #73 foram integradas. A #73 gerou o merge `536f33b5294b321e4cd2cd2b74e8c597ef1931f2`, árvore `118fe7fc828ae181ac816476c8c1eb9afe28c5f0`, com [CI pós-merge aprovada](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/48430989732). O Merchant Web publicou o assetlinks e callback; HTTPS, package, certificado e cabeçalhos foram conferidos. O Auth Self-Hosted DEV foi recriado isoladamente com o redirect exato, preservando os dez existentes, imagem, rede e demais variáveis; os demais dez serviços permaneceram saudáveis e não foram reiniciados. Um checkpoint cifrado da configuração anterior foi preservado. O proprietário confirmou o salvamento persistente no painel; o conector não permitiu leitura independente dessa configuração. Histórico: 63/63 migrations.

O proprietário já havia informado 25/25 critérios do APK inicial e regressão Firebase 6/6 aprovados. O registro e a revogação FCM foram observados; worker e registro estão ativos na janela DEV. Foram relatadas entregas com app aberto, em segundo plano com tela bloqueada, removido dos recentes e som desativado; o toque abriu Alertas. A inspeção observou dois eventos e quatro entregas enviadas às duas instalações autorizadas, sem duplicidade por dispositivo; esses registros agregados não identificam cada teste físico. O usuário relatou os cenários e a recuperação, não uma certificação de todos os aparelhos Android.

## Pendências e limites

- **Pré-piloto comercial:** homologar fisicamente o isolamento de notificações entre unidades ou contas com segundo contexto autorizado, indisponível nesta rodada. Preservar os testes automatizados existentes.
- **Pré-PROD:** substituir a exceção DAC aceita apenas no DEV por mount efetivamente read-only ou Docker Secrets; revisar a proteção dos logs da infraestrutura. O proprietário aceitou somente em DEV possível retenção de códigos PKCE em logs internos da Vercel, sem estender a aceitação a tokens, verifier, credenciais ou logs sensíveis próprios.
- **Distribuição:** o APK DEV usa assinatura debug e não é adequado para distribuição comercial. Usar assinatura de distribuição, revisar certificado e assetlinks e cumprir os demais gates de publicação antes de PROD.

MVP-21A está encerrado para o escopo DEV homologado e o desenvolvimento do MVP-21B pode ser iniciado conforme o roadmap aprovado. Isso não representa liberação comercial, homologação do isolamento físico entre unidades ou autorização de ativação financeira.

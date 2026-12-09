# MVP-21A — roteiro Firebase e App Links DEV

> Estado em 09/12/2026: Firebase DEV e APK Firebase já foram preparados; a API está com registro ligado e worker desligado. A homologação de registro/revogação e de entrega real permanece pendente. As instruções de preparação abaixo são históricas; prevalecem as evidências em [montagem e validação DEV](MVP21A_FIREBASE_MOUNT_DAC_DEV.md). Os App Links estão preparados nesta alteração, ainda sem publicação nem configuração do redirect no Auth.

Este roteiro prepara gates futuros. Não autoriza criar recursos, mudar variáveis, gerar APK, publicar domínios, fazer deploy ou ligar flags. A homologação física sem Firebase foi informada pelo proprietário como 25/25 aprovada, sem repetição nesta missão; FCM e recuperação PKCE continuam fora daquele resultado.

## Firebase e APK

1. Após autorização, selecionar um projeto Firebase dedicado ao DEV e registrar o app Android com package **`com.pedehub.gestor.dev`**. Habilitar os serviços necessários ao Cloud Messaging nesse projeto, sem usar recursos PROD.
2. Baixar o `google-services.json` correspondente e colocá-lo apenas no ambiente de build em `apps/merchant-mobile/android/app/google-services.json`. O arquivo é ignorado pelo Git. Conferir o `package_name` e o projeto antes do build; ele contém configuração do cliente, não substitui a credencial privada de envio.
3. O APK já homologado (`0.1.0-dev`, versionCode 1, SHA-256 `afe3b905e224804ff05d5da9924f7237924f0a26f754452edf70d509d94bf5aa`) foi gerado sem esse arquivo. Por isso não inicializa FCM; adicionar o arquivo depois da instalação não o altera. Um novo build DEV e sua distribuição exigem gate próprio, inspeção do package, hash, assinatura, ausência de segredos e nova aprovação.
4. A assinatura atual é Android Debug v2, certificado SHA-256 `D2:A8:72:9C:9C:55:B7:C0:04:F3:91:2E:2B:32:30:B1:74:4D:3D:EB:33:A9:CD:48:02:2B:27:E4:EC:C6:FD:8F`. Conferir o certificado do **novo APK efetivamente distribuído** com `apksigner verify --print-certs`; se mudar, atualizar o fingerprint de App Links no gate de publicação. Assinatura debug é apenas para desenvolvimento.

## Credencial e variáveis no Dokploy

Criar, mediante autorização, conta de serviço do projeto DEV com permissão adequada ao envio FCM HTTP v1. O backend lê JSON com `project_id`, `client_email` e `private_key`; a chave privada permanece exclusivamente no servidor. Não colar JSON, chave privada ou chave de criptografia no chat, Git, APK, variáveis públicas ou logs.

Em gate operacional, disponibilizar o arquivo privado por canal protegido no host e montá-lo **somente leitura** no container oficial da API. Exemplo de destino dentro do container: `/run/secrets/pedehub-fcm-dev.json`; configurar `NATIVE_PUSH_FCM_CREDENTIALS_FILE=/run/secrets/pedehub-fcm-dev.json`. O caminho do host, mecanismo de montagem e usuário/permissões precisam ser definidos de acordo com o Dokploy instalado e aprovados antes de mudar a configuração; o exemplo não representa montagem existente. Verificar que o processo da API pode ler o arquivo e que ele não aparece em logs, imagem ou artefatos.

Provisionar `NATIVE_PUSH_ENCRYPTION_KEY` como chave dedicada de 32 bytes representados por 64 caracteres hex, com escrow protegido e procedimento de rotação. Nunca reutilizar chave financeira nem substituí-la silenciosamente sobre tokens ativos. Durante a preparação, manter `NATIVE_PUSH_ENABLED=false` e `NATIVE_PUSH_WORKER_ENABLED=false` ou ausentes. As flags financeiras não fazem parte do gate. Configuração de secret/mount e qualquer deploy/restart exigem autorização própria.

## App Links e recuperação PKCE

Após autorização, servir `https://pedehub.vercel.app/.well-known/assetlinks.json` por HTTPS, HTTP 200, sem redirect, com `delegate_permission/common.handle_all_urls`, package DEV e fingerprint SHA-256 do certificado do APK distribuído. O exemplo em `docs/evidence/mvp21a/assetlinks.dev.example.json` usa o certificado debug conferido; atualizar se houver troca de assinatura.

Publicar o fallback `https://pedehub.vercel.app/mobile/auth/callback` com `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, sem analytics nem log de códigos. Cadastrar no Auth Self-Hosted DEV o redirect PKCE **exato** `https://pedehub.vercel.app/mobile/auth/callback`, sem wildcard. Na última consulta documentada, assetlinks e callback retornavam 404; confirmar após publicação autorizada. Não usar esquema customizado como substituto.

## Sequência e checklist de homologação física

Executar somente após os gates de configuração/build/publicação apropriados, em contas e lojas autorizadas:

- [ ] Confirmar hash, package, versão e certificado do novo APK; instalar em aparelho DEV com WebView e Google Play Services compatíveis.
- [ ] Com ambas flags desligadas, validar login, seleção tenant/loja, consentimento, polling foreground e impressão já aprovados; verificar que não há registro ou envio FCM.
- [ ] Com autorização específica, habilitar primeiro `NATIVE_PUSH_ENABLED` mantendo o worker desligado; confirmar registro apenas após consentimento, contexto correto, logout/revogação, troca de conta/loja e rotação de token. Não registrar tokens em evidências.
- [ ] Após outra autorização, habilitar `NATIVE_PUSH_WORKER_ENABLED`; verificar entrega FCM com app em foreground, background e processo encerrado, canal, som/vibração e deduplicação com polling. Registrar limitações de bateria, permissão, Google Play Services e force-stop.
- [ ] Negar/revogar permissão de notificação e confirmar fallback foreground; restaurá-la e verificar exibição sem duplicação.
- [ ] Com duas lojas/tenants autorizados, confirmar que alerta e conteúdo de um contexto não aparecem no outro; testar troca de sessão, logout e revogação sem expor dados reais em evidências.
- [ ] Executar `adb shell pm verify-app-links --re-verify com.pedehub.gestor.dev` e `adb shell pm get-app-links com.pedehub.gestor.dev`; testar recuperação PKCE com app fechado e aberto, expiração/reutilização de código e rejeição de host/path não confiáveis. Não salvar códigos reais.
- [ ] Registrar aparelho, Android/WebView, versão/hash e certificado do APK, horário, resultado por cenário e falhas, sem JWT, token FCM, senha ou credenciais.

Em falha, desligar ambas flags pelo procedimento autorizado, interromper novas tentativas, desabilitar binding e revogar instalações quando autorizado; mensagens já aceitas podem chegar durante o TTL. Não apagar filas ou dados nem desfazer migrations automaticamente. Qualquer restauração, grant, deploy ou ativação financeira requer seu gate independente.

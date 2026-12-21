# Encerramento DEV — MVP-24A + MVP-24A.1 / Gestor e início INFRA-PROD

Data: 20/12/2026 (America/Sao_Paulo). Escopo de encerramento funcional DEV, sem liberação comercial.

## Evidências

- PR #112: https://github.com/emersoonlopes93/sistema-saas-delivery/pull/112
- Main funcional: `a89110e9c40a2a8ba61c369c28702675308bf9eb`. Comparação com HEAD da PR `4d8a1e1ee32c85749fb56f859d1e66eb6e6ea413`: zero arquivos divergentes, um commit de merge.
- CI pós-merge: https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/50696781014 — SUCCESS.
- Dokploy DEV: deploy `tQL7Q8hmxi2gUklmAOtVx` concluído (20/12, 21:55 BRT), commit confirmado; `https://api2.kigula.dpdns.org/api/health` retornou status ok. Vercel Merchant e Storefront READY na mesma revisão, conforme consulta da publicação.
- APK DEV Gestor: artifact `pedehub-gestor-dev-debug`, ID 17392390512, ZIP 6.803.543 bytes, SHA-256 do artefato ZIP `5642b822577fe94e0835b738f1a3e9c643beef4cc519fa75095d41af5a9bcd21`, não confundir com hash/certificado do APK individual. https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/50690441862/artifacts/17392390512
- Migration #79 aplicada anteriormente no Self-Hosted DEV (79/79 conforme relatório do responsável); #112 sem migration nova.
- Trello: https://trello.com/c/45w0elBn ; roadmap mestre https://trello.com/c/QHqJGoG1.

## Homologação humana — 18/18 aprovados segundo o proprietário

| Grupo | Cenário | Resultado |
| --- | --- | --- |
| Notificações | Alerta sonoro ao receber pedido | Aprovado |
| Notificações | Alerta de voz ao receber pedido | Aprovado |
| Notificações | Aplicativo em segundo plano | Aprovado |
| Notificações | Tela bloqueada | Aprovado |
| Notificações | Ausência de alertas duplicados | Aprovado |
| Tempo real | Novo pedido aparece automaticamente | Aprovado |
| Tempo real | Status sincronizado Web/Android | Aprovado |
| Tempo real | Atualização ao reconectar internet | Aprovado |
| Interface | Remoção de Atualizar desnecessário | Aprovado |
| Interface | Remoção de atalho Radar duplicado | Aprovado |
| Interface | Remoção de avisos redundantes | Aprovado |
| Catálogo | Edição de produtos | Aprovado |
| Catálogo | Pausa e reativação | Aprovado |
| Catálogo | Duplicação | Aprovado |
| WhatsApp | Pareamento por código | Aprovado |
| WhatsApp | Pareamento por QR Code | Aprovado |
| WhatsApp | Resumo do pedido enviado pelo cliente | Aprovado |
| WhatsApp | Avisos transacionais sem regressões | Aprovado |

Aceite do proprietário não constitui teste independente de todos os cenários negativos multi-tenant, capacidade, contingência ou distribuição comercial. Evolution Go mantém riscos de disponibilidade/restrição; Meta Cloud API e agentes IA permanecem incrementos futuros. Piloto restrito à Xeque Mate; sem expansão de flags/credenciais.

## INFRA-PROD — auditoria inicial somente leitura

### Inventário observado

- Dokploy: Projeto SaaS Delivery DEV, ambiente interno nomeado production, API e compose Supabase `done`; API main, 1 réplica, autoDeploy=false. Nome interno não equivale a ambiente comercial. Projeto Gestor-Delivery: API Produção e compose Supabase `idle`, 1 réplica configurada, autoDeploy=false. Evolution-api/evolutiongo `done`. Legado API `idle`.
- **P0 / NO-GO:** `api.pedehub.com` e o hostname sslip.io do backend DEV constam simultaneamente nas duas aplicações (HTTPS configurado em ambas). O primeiro já estava listado em DEV na consulta final após #112. Não iniciar PROD nem mudar domínio sem confirmar roteamento efetivo, propriedade, certificados, configuração Traefik e janela de cutover.
- Vercel: quatro projetos PedeHub identificados. Gestor `pedehub.vercel.app`, Storefront `cardapio-pedehub.vercel.app`, Admin `pedehub-admin.vercel.app`, Entregador `entregador.pedehub.com`: domínios verificados pelo painel. Gestor possui ainda `pedehub-pv.vercel.app` vinculado a branch de estoque. Nome de domínio comercial não garante backend PROD. Inventário de variáveis confirma escopos production/preview/development distintos ou compartilhados por projeto, mas sem leitura de valores secretos. Entregador lista somente escopo production; Storefront compartilha NEXT_PUBLIC_API_URL entre preview e production; Gestor/Admin possuem NEXT_PUBLIC_API_URL nos três escopos. Confirmar destinos efetivos de API/Auth antes de isolamento comercial. Nenhuma mudança de variáveis.
- Base reutilizável documentada: MVP-16A (segurança, readiness, observabilidade), INFRA-DEV-01 (backup R2, ensaios de restauração, manutenção/fence/replay), migrations controladas e política de rollback. Evidências de DEV não certificam PROD. Backups, alertas e recuperação atuais de PROD não foram verificados. Supabase Cloud mantido exclusivamente como recuperação segundo política, sem consulta/modificação de dados.
- PRs documentais antigas #101/#109 continuam abertas; revisar antes de integrar para não reintroduzir estados obsoletos. PR funcional #20 fora de escopo.

### Gates propostos (sem autorizar execução)

1. **P0 — identidade e segregação:** mapa de origens PROD/DEV (API, Auth, dados, Storage, FCM, Evolution, pagamentos, geolocalização); eliminar colisões de hostname com plano aprovado e checagem DNS/TLS; rever previews e domínio de branch antiga. Sem copiar dados reais de DEV automaticamente.
2. **P0 — banco e segredos:** identificar banco PROD efetivo e migrations em leitura com acesso autorizado; plano de bootstrap/migration, RLS/RBAC e isolamento, backups cifrados/retention, recuperação em ambiente isolado, RPO/RTO definidos e rotação de chaves. Não aplicar migrations nem credenciais nesta etapa. Revisar pendência histórica de rotação Geoapify e confirmar estado real, sem revogar por suposição.
3. **P0 — disponibilidade:** inventário de VPS/CPU/RAM/disco/rede/volumes e pontos únicos de falha; monitorar health/readiness, erros, filas e logs sem dados sensíveis; alertas e runbook. Definir capacidade e custos reais após coleta de métricas.
4. **P0 — publicação e rollback:** branch/tag/commit aprovado; builds e artefatos imutáveis, pipeline com gates separados, smoke de frontend/API/Auth/checkout; política de rollback compatível com migrations, teste controlado de restauração; não disparar deploys simultâneos sem capacidade.
5. **P0 — preparação comercial:** revisar financeiro, fiscal aplicável, privacidade, limites/termos e pendências de homologação externa (MVP-13D.2), assinatura Android release e distribuição; manter flags desativadas até autorização específica. MVP-16C somente depois de aceite INFRA-PROD; começar com 1–2 lojas, expandir progressivamente.

### Limites

Leitura de metadados GitHub, Dokploy e Vercel; sem SSH/SQL PROD, sem comprovação de DNS efetivo, capacidade, valores de variáveis, backup, restauração ou alertas PROD. Nenhuma migration, deploy manual, alteração de domínios/segredos/flags, envio de mensagens ou liberação comercial. Status: **NO-GO para ativar PROD**, auditoria inicial concluída; necessário aprofundamento controlado.

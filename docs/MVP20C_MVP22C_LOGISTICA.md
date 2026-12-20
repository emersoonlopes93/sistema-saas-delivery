# MVP-20C / MVP-22C — Operação logística e rastreamento contínuo

## Candidata para revisão (20/12/2026)
Base: main 85e976ca13a1336502e2355a4e2522d9e0fde531. Sem nova migration, mudança de flags, credenciais, merge ou deploy. Reutiliza a migration #78 já existente no repositório; o estado remoto do banco não foi alterado nem verificado nesta etapa.

- Radar web e Gestor: enquadramento inicial na loja, marcador da unidade (origem aproximada explicitamente identificada quando necessário), entregadores identificados, destinos pendentes e ativos, seleção por toque, teclado ou mouse, rota viária sob demanda com fallback tracejado claramente identificado. Atualizações não reposicionam continuamente o mapa.
- Central de pedidos web e Gestor: modal de montagem de rota; seleção de pedidos próprios prontos e não atribuídos, sugestão de entregador por disponibilidade/carga/proximidade aproximada, ordenação manual ou por proximidade, prévia dos pontos, confirmação atômica com versões esperadas; sem despacho automático.
- Storefront: mapa do acompanhamento por token do próprio pedido, apenas quando a RPC existente permite posição ativa e recente; coordenadas de origem/destino arredondadas, sem outros pedidos; sem ETA inventada. O mapa público não traça uma rota viária nesta candidata.
- Android Entregador: serviço nativo em foreground com localização também parada, recuperação de provedor, envio sem fila de pontos atrasados, wake lock limitado à transmissão e atualização da sessão via cofre criptografado compartilhado com o SDK. Novo estado nativo de rastreamento e acesso às permissões. A localização expirada não é exibida como atual. Não promete rastreamento após force-stop, revogação de permissão ou no navegador em segundo plano.

## Evidências locais
Builds de contratos/API/UI, Next Merchant Web/Storefront e Vite dos apps verificados; testes direcionados API, tracking e mobile aprovados. Regressão ampla API: 549/553; quatro falhas de rede (DNS/web push e HTTP/settings) também reproduzidas na base intacta (18/22 nesses arquivos). E2E visual não executado: Chromium sem binário neste executor. Android JUnit novos presentes mas sem execução/compilação nativa por ausência de JDK/Android SDK. CI remota e homologação permanecem pendentes.

## Gate de homologação DEV antes de release
- Conferir CI e realizar build/JUnit Android, gerar APK DEV; publicar componentes coordenadamente somente com autorização.
- Testar loja com e sem origem, zoom inicial, atualização de GPS sem recentrar, seleção toque/teclado/mouse, ausência de rota/provedor e endereço sem coordenadas.
- Validar atribuição concorrente, isolamento de tenant/loja, pedidos externos, confirmação e ordenação.
- Em Android físico, testar tela bloqueada por 5–15 min, parado e em movimento, troca de app, expiração/rotação real de JWT, perda e retorno de rede, GPS desativado/reativado, revogação, logout e desligamento explícito. Confirmar que não aparece posição falsa quando expirada e que o serviço não volta sem consentimento.
- Acompanhar pedido próprio no Storefront antes, durante e após entrega; confirmar bloqueio de outros destinos e posições, token inválido e sem mapa quando indisponível.
- Verificar configuração já existente do provedor de mapas web/mobile e de roteamento na API; nenhuma chave nova é necessária no código. A disponibilidade/configuração real não foi verificada.

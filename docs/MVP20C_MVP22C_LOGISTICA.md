# MVP-20C / MVP-22C — Operação logística e rastreamento contínuo

## Histórico da candidata (20/12/2026)
Base: main 85e976ca13a1336502e2355a4e2522d9e0fde531. Sem nova migration, mudança de flags, credenciais, merge ou deploy. Reutiliza a migration #78 já existente no repositório; o estado remoto do banco não foi alterado nem verificado nesta etapa.

- Radar web e Gestor: enquadramento inicial na loja, marcador da unidade (origem aproximada explicitamente identificada quando necessário), entregadores identificados, destinos pendentes e ativos, seleção por toque, teclado ou mouse, rota viária sob demanda com fallback tracejado claramente identificado. Atualizações não reposicionam continuamente o mapa.
- Central de pedidos web e Gestor: modal de montagem de rota; seleção de pedidos próprios prontos e não atribuídos, sugestão de entregador por disponibilidade/carga/proximidade aproximada, ordenação manual ou por proximidade, prévia dos pontos, confirmação atômica com versões esperadas; sem despacho automático.
- Storefront: mapa do acompanhamento por token do próprio pedido, apenas quando a RPC existente permite posição ativa e recente; coordenadas de origem/destino arredondadas, sem outros pedidos; sem ETA inventada. O mapa público não traça uma rota viária nesta candidata.
- Android Entregador: serviço nativo em foreground com localização também parada, recuperação de provedor, envio sem fila de pontos atrasados, wake lock limitado à transmissão e atualização da sessão via cofre criptografado compartilhado com o SDK. Novo estado nativo de rastreamento e acesso às permissões. A localização expirada não é exibida como atual. Não promete rastreamento após force-stop, revogação de permissão ou no navegador em segundo plano.

## Evidências locais
Builds de contratos/API/UI, Next Merchant Web/Storefront e Vite dos apps verificados; testes direcionados API, tracking e mobile aprovados. Regressão ampla API: 549/553; quatro falhas de rede (DNS/web push e HTTP/settings) também reproduzidas na base intacta (18/22 nesses arquivos). E2E visual não executado: Chromium sem binário neste executor. Android JUnit novos presentes mas sem execução/compilação nativa por ausência de JDK/Android SDK. CI remota e homologação permanecem pendentes.

## Roteiro histórico de homologação DEV
- Conferir CI e realizar build/JUnit Android, gerar APK DEV; publicar componentes coordenadamente somente com autorização.
- Testar loja com e sem origem, zoom inicial, atualização de GPS sem recentrar, seleção toque/teclado/mouse, ausência de rota/provedor e endereço sem coordenadas.
- Validar atribuição concorrente, isolamento de tenant/loja, pedidos externos, confirmação e ordenação.
- Em Android físico, testar tela bloqueada por 5–15 min, parado e em movimento, troca de app, expiração/rotação real de JWT, perda e retorno de rede, GPS desativado/reativado, revogação, logout e desligamento explícito. Confirmar que não aparece posição falsa quando expirada e que o serviço não volta sem consentimento.
- Acompanhar pedido próprio no Storefront antes, durante e após entrega; confirmar bloqueio de outros destinos e posições, token inválido e sem mapa quando indisponível.
- Verificar configuração já existente do provedor de mapas web/mobile e de roteamento na API; nenhuma chave nova é necessária no código. A disponibilidade/configuração real não foi verificada.


## Encerramento oficial DEV — 20/12/2026

- PR #107 integrada em `0f4f51264da2791cf19c63353441314c26581b1d`; PR #108 (somente adequação E2E à seleção automática de unidade) integrada em `3740cbee84bf11afffd6ad6e213fd9f3d041a7b7`.
- CI final `50603688319` SUCCESS: monorepo, testes offline, E2E mobile e catálogo real. Builds Android Gestor `50583000182` e Entregador `50583000205` SUCCESS. A comparação com o HEAD publicado apresenta somente mudança do script de teste `scripts/mvp21b-mobile-real-api.cjs`.
- Dokploy DEV, publicação `0IbXkFFFPeyJlJ7wq-jiT`: concluída, commit correto; `GET /api/health/ready` 200 com banco/configuração OK; nova rota de frota 401 sem autenticação (anteriormente 404).
- Vercel: Merchant `dpl_7GBxKMeyRTGwuzFH37cV3iC8TJDG`, Storefront `dpl_D37mWZjZtEzxrmDQdrD2dwropYgZ`, Entregador `dpl_DR6wqz4QXzuCNTVzryQcotDjsCzY`; todos READY no commit indicado, domínios confirmados (`pedehub.vercel.app`, `cardapio-pedehub.vercel.app`, `entregador.pedehub.com`) e smoke HTTP 200.
- APKs DEV: GitHub Actions artefatos `17348338528` (Gestor) e `17347944710` (Entregador). O proprietário confirmou **"tudo certo, podemos finalizar e proseguir para os proximo mvp"** em 20/12/2026. Aceite funcional humano global registrado; não há evidência individual de cada caso físico, duração da coleta, ou medição de SLA.
- Sem migration adicional, alteração de banco, flags financeiras ou credenciais. Último estado documentado DEV 78/78; não foi realizada nova auditoria de migration-gate nesta entrega. Produção Dokploy não alterada. Logs runtime Vercel inconclusivos, sem drains nos três projetos.
- Limites mantidos: mapa público sem ETA inventada/rota viária, localização não exibida após expiração, sem garantia de GPS quando force-stop/permissão revogada, sem otimização viária multi-paradas automática. Pendência histórica de rotação privada Geoapify deve ser confirmada antes de PROD.
- Próximo desenvolvimento: MVP-24A, sem ativar env/flags nem cobrança externa; ver plano. Salão/comandas MVP-19 e funcionalidades avançadas de logística pós-piloto permanecem backlog.

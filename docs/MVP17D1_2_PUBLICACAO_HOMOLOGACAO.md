# MVP-17.1.2 — Publicação DEV e homologação técnica real

Em 06/12/2026, a PR #64 foi publicada no DEV após GO independente e autorização do proprietário. A validação técnica automatizada está concluída; a homologação humana da navegação permanece pendente. **MVP-17.2 não iniciado.**

## Integração e publicação

| Item | Evidência |
| --- | --- |
| HEAD revisado | `484051a0a2a2f2f6c4a43987918ab3e957d34d4a` |
| Main anterior | `56eb61db7a2e09eb8c6f9a39e62869402e9c98bf` |
| Squash integrado | `d2e0471245ce3da419c9faa142dd01c661252a64` |
| Árvore revisada e integrada | `ed36bcf2680119b127f8f85936121c42857aff2d`, equivalência confirmada |
| CI pós-merge | [47674304444 — success](https://github.com/emersoonlopes93/sistema-saas-delivery/actions/runs/47674304444) |
| API Dokploy | `_s4pMxuNpvi4NIlDSZ_5E`, done, container healthy |
| Merchant | `dpl_DvwUcWpk7pDqpW45WRLARgvxLFvt`, READY |
| Admin | `dpl_DzLC34PzcsjqBk1VyYry7igXZswy`, READY |
| Storefront | `dpl_3iPY9GDbpFPjZGjijZtXQ5aPHgou`, READY |

Os três aliases públicos e o checkout Git/imagem da API foram conferidos no commit integrado. Houve **uma única solicitação de deploy no Dokploy**: embora o conector tenha retornado `INVALID_ARGUMENT`, a execução foi enfileirada e acompanhada até done, sem fallback ou execução duplicada.

Todas as variáveis da aplicação no serviço Swarm foram comparadas com o checkpoint anterior e permaneceram idênticas, incluindo credenciais, keyring e CORS. Runtime: `NODE_ENV=production`, `APP_ENV=dev`, Supabase Self-Hosted oficial DEV, pins e `ENV_GUARD_STRICT=true`, Pix sandbox, checkout e workers financeiros desligados. Nenhuma variável foi alterada nesta publicação. Sem migrations, restauração, OAuth financeiro, replay, cobrança, estorno ou sincronização financeira externa. Cloud preservado para recuperação.

## Comparativo real publicado

Coleta antes do merge em `56eb61d` e depois da publicação dos quatro serviços em `d2e0471`, no mesmo computador Windows, Chromium headless, viewport desktop 1440×1000, mesma identidade/tenant/loja e mesma sequência. Três contextos novos por versão, cada qual com primeiro acesso às seis páginas e duas voltas de revisita: **18 primeiros acessos e 36 revisitas por versão**. Sem mocks, latência artificial ou mudanças de dados durante a coleta. As escritas temporárias de homologação ocorreram depois das medições.

O primeiro Dashboard inclui navegação de documento e inicialização da sessão; os demais primeiros acessos são navegações SPA com shell já aberto. Cliques reais de Next Link disparados sem hover. Service workers bloqueados e mesma política de interceptação de destinos DEV nas duas versões; a interceptação desativa o cache HTTP do navegador, mas preserva os caches em memória da aplicação. Não equivale a um navegador de usuário sem instrumentação.

Tempo medido até o conteúdo útil aparecer, com loader principal encerrado. Requisições HTTP iniciadas até esse ponto e por mais **1.000 ms** incluem API, BFF, Auth, RSC, JS e imagens. Essa janela não conta todo o polling futuro e não espera encerrar todos os refetches. Não misturar tempo de apresentação com conclusão da atualização em segundo plano.

Medianas antes → depois; tempos em ms:

| Página | Primeiro acesso | Revisita | HTTP primeiro acesso | HTTP revisita |
| --- | ---: | ---: | ---: | ---: |
| Dashboard | 6.811 → 1.825 | 1.164 → 35 | 69 → 36 | 3 → 0 |
| Produtos | 918 → 214 | 848 → 36 | 13 → 10 | 16 → 1 |
| Categorias | 3.304 → 281 | 1.775 → 32 | 17 → 2 | 13 → 0 |
| Complementos | 1.255 → 264 | 890 → 26 | 9 → 4 | 9 → 0 |
| Combos | 1.242 → 352 | 1.008 → 33 | 3 → 3 | 3 → 0 |
| Pedidos | 2.410 → 62 | 2.255 → 40 | 18 → 1 | 20 → 1 |

Nas 36 revisitas de cada versão, p50 conjunto **1.244 → 34 ms** (−97,3%) e p95 **3.250 → 55 ms**. Total de requisições nessas janelas: **389 → 17** (−95,6%). São estatísticas desta amostra real pequena, sem garantia de SLA ou de desempenho sob carga.

TTFB do documento inicial do Dashboard, três amostras por versão: p50 **253 → 214 ms**, p95 **355 → 426 ms**. A cauda do TTFB não melhorou nessa amostra. A melhora do conteúdo útil não pode ser atribuída integralmente ao banco ou ao TTFB: inclui hidratação, inicialização do shell, menos consultas redundantes e apresentação dos dados.

### Revalidação em segundo plano

Em prova separada, o Dashboard foi aberto, deixado fora da rota por **31,5 s** para expirar seu staleTime e revisitado. Conteúdo em cache apareceu em **403 ms**, e a resposta atualizada terminou em **703 ms**, com refetch real observado. O `Server-Timing` desse refetch registrou aproximadamente **92 ms de app**; métricas de guards/Auth/REST são sobrepostas e não devem ser somadas. Transporte, RSC e render restantes não foram decompostos causalmente nesta coleta.

Esse caso não é uma revisita com cache fresco e não integra as 36 revisitas da tabela. Pedidos continuaram consultando a API nas revisitas, sem cache longo para dados operacionais. A atualização após uma mutation foi verificada independentemente, conforme abaixo.

## Smoke tests publicados

- Nova sessão autorizada com identidade migrada; refresh, logout e rejeição do refresh revogado aprovados. Pela interface, Sair da conta levou a `/login`, removeu tenant/loja do armazenamento e o acesso subsequente ao catálogo protegido voltou ao login.
- Dashboard, Produtos, Categorias, Complementos, Combos e navegação entre páginas aprovados, além de gestor de pedidos, PDV e KDS. Storefront/cardápio/imagem Self-Hosted e Platform Admin com MFA AAL2 aprovados. Nenhuma requisição ao Supabase Cloud apareceu no smoke de navegador.
- Tenant A→B→A com usuário de homologação já associado aos dois tenants: novas leituras com os headers autorizados corretos e ausência do produto exclusivo do tenant anterior. A troca de tenant redireciona ao Dashboard; o roteiro voltou ao catálogo pelo fluxo normal.
- Loja A→B→A com outra conta de homologação já autorizada nas duas lojas: leituras novas no contexto selecionado e UI na loja correta. O catálogo dessas lojas contém itens compartilhados; não se afirma exclusividade de conteúdo entre lojas quando ela não existe. Nenhuma membership foi criada ou ampliada.
- Categoria temporária **inativa**, sem produtos: criada para homologação, editada pela interface, valor novo apresentado imediatamente e na revisita; nome anterior ausente. Somente esse registro temporário foi removido ao final, com verificação de ausência. O catálogo de negócio não foi editado.

Uma primeira tentativa do roteiro de troca aguardava a resposta do catálogo sem acompanhar o redirecionamento normal ao Dashboard; o roteiro foi corrigido e reexecutado sem mudar produto ou permissões. O teste de logout também passou a aceitar a querystring normal de redirecionamento para login. Não foram correções de código da aplicação.

Após os testes: **318 usuários, 322 tenants, 572 lojas, 984 pedidos, 80 objetos Storage e 57 migrations**. Backup R2 `infra-dev01_20261206T072412Z.tar.gz.gpg`, 4.600.899 bytes, SHA-256 `0a686155cb3d197145492eaea06c081467afacb80d12b882ba7bda0c0d811b27`, verificação externa preservada e monitor `BACKUP_HEARTBEAT_VERIFIED`. Nenhuma restauração/benchmark de infraestrutura foi repetido.

## Metas, limites e próximo gate

A meta de revisita válida ≤300 ms foi atingida na amostra de cache fresco: p95 conjunto 55 ms. A meta de primeiro conteúdo comum ≤1,5 s **não foi atingida no Dashboard**: mediana 1.825 ms, p95 2.129 ms. Os outros cinco primeiros acessos ficaram abaixo de 1,5 s nas amostras coletadas. A revisita do Dashboard com TTL expirado levou 403 ms e também excede 300 ms se a meta for aplicada a esse cenário. Feedback inicial ≤100 ms não teve instrumentação separada e não é certificado.

O gargalo remanescente é o caminho de entrada/retorno com bootstrap/RSC/transporte/render do Dashboard, com sua decomposição causal ainda não isolada. Sem novo incremento de otimização, sem remover validações de segurança, sem repetir medições para excluir outliers. Não houve teste móvel real nesta rodada, carga concorrente ou sessão assistida publicada; essas limitações não são resultados sintéticos convertidos em comprovação real.

Código publicado e homologação técnica concluídos. **Aguardar o proprietário homologar humanamente a navegação antes de iniciar MVP-17.2.** A documentação de encerramento é registrada na branch de entrega e na PR #64; main e serviços permanecem no SHA integrado acima, sem outra publicação motivada apenas pelo relatório.

Evidência sanitizada: [published-comparison.json](evidence/mvp17.1.2/published-comparison.json). Histórico de implementação e ensaios sintéticos: [MVP17D1_2_PERFORMANCE.md](MVP17D1_2_PERFORMANCE.md).

# Estabilização do Storefront — checkout e UX mobile-first

## Escopo e implementação candidata

Base Git: `main@a1e219299d509472ab87e3f0991b3330937c2b2e`. Nenhuma migration nova. Sem merge, deploy, escrita no DEV, alteração de segredos ou flags comerciais.

- Identidade compacta, sem logo/nome/status duplicados, sem capa artificial, capa real opcional, informações secundárias em disclosure.
- Vitrines por unidade: auto (rolagem horizontal com snap no mobile, grade no desktop), carrossel manual, grade e lista. O gestor escolhe em Configurações > Loja. Reutiliza JSON settings e PATCH com CAS/tenant/store; a API pública só expõe a configuração allowlisted.
- Checkout: modo de entrega explícito na resposta pública, preservando precedência de zonas legadas e indisponibilidade quando não configuradas; não retira validação transacional do servidor.
- CEP, autocomplete e cotação: aborta e invalida respostas antigas por revisão do endereço, impede uso de cotação vencida ou de endereço diferente; busca livre não herda contexto de outro endereço.
- Geoapify: prioriza município/UF da loja, filtra resultados incompatíveis, confirma rua, cidade, UF e número, nunca promove localização aproximada. Se não houver correspondência com CEP informado, tenta uma vez sem filtro postal quando há UF; mantém os mesmos critérios de precisão. Preserva CEP informado para a mesma rua/localidade; divergência de CEP exige conferência pelo cliente.
- Provedor atual preservado; Google Places do legado é referência, não integração habilitada. Upload de banners promocionais independentes com agenda/ordenação e novo checkout por etapas não fazem parte desta candidata.

## Evidências locais

- Builds de contratos, API, Storefront e Merchant Web aprovados.
- Contratos: 131/131 testes aprovados.
- API: 18/18 regressões finais de pedidos, CEP e relevância aprovadas. Na execução ampla inicial: 531/535 passaram; três testes WebPush falharam em resolução de rede e um HTTP de settings fechou o socket. Reexecução direcionada com settings: 31/32, mesmo erro de socket. Não afirmar CI verde enquanto não comprovada.
- Smoke local browser incluído em `scripts/storefront-presentation-smoke.cjs`: tenta testar 320/360/390/430/768/1024/1440 px, modos e capa, mas o binário Chromium não existe no ambiente. Executar com Chromium funcional e build apontando para fixture local na porta 3101.
- E2E real PostgreSQL/checkout não realizado neste ambiente (sem Docker/PostgreSQL disponível); sem pedido real de teste e sem confirmar a causa específica do erro reportado.

## Correção da CI da PR #104

- Execução `50512155656`: classificação, monorepo, testes offline e validações DB anteriores ao E2E passaram; builds Android de gestor e entregador também passaram. O job falhou no E2E MVP-16D ao procurar o nome acessível histórico `Compartilhar / QR Code`; o redesign mudou o nome, embora o acionador único continuasse no cabeçalho.
- Restaurado o nome acessível histórico sem reinserir botão duplicado. Regressão SSR e Playwright agora exige exatamente um acionador no cabeçalho e mantém a abertura do QR e fechamento do modal.
- Build local Storefront, verificação de sintaxe e SSR com fixture local aprovados. E2E local completo ainda bloqueado pela ausência do executável Chromium. Nova CI precisa confirmar todos os passos (inclusive os anteriormente pulados).

## Gates pendentes

1. Revisar PR em draft e CI; rodar smoke e E2E descartável para entrega/retirada, CEP antigo/atual, endereço fora da área, cotação alterada, pagamento e idempotência.
2. Após autorização de merge e deploy DEV, homologar na loja de teste real, com endereço e erro reportados pelo proprietário. Confirmar precisamente a origem da falha antes de declarar resolvida.
3. Avaliar provedor Google Places e custo/credenciais com autorização; trabalhar banner independente e evolução por etapas sem misturar gates comerciais ou interferir na sequência de MVP-15 + MVP-13D, MVP-24A, INFRA-PROD e MVP-16C.

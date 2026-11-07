# Inventário UX/UI

| Tela | Tarefa principal | Lacunas/prioridade | Estados e responsividade | Permissão/aceite |
| --- | --- | --- | --- | --- |
| Dashboard | entender a operação e agir | cartões informativos ainda não são métricas reais; priorizar fila e situação da loja | skeleton; vazio explicativo; desktop em grade, celular em ações empilhadas | `store:view`; números devem ter definição e origem |
| Produtos | criar/manter cardápio | jornada fragmentada entre produto, variação e complemento | lista com busca/filtro; formulário em modal/full-screen mobile | `catalog:create/update`; publicação não pode ocultar erro de validação |
| Categorias | organizar vitrine | criação fora do contexto do produto | empty state com CTA; modal compacto | `catalog:create`; categoria recém-criada selecionável no produto |
| Complementos | criar regras reutilizáveis | relação produto-grupo pouco descoberta | resumo de mínimo/máximo; erro por regra inválida | `catalog:manage_modifiers`; compatibilidade por loja visível |
| Manutenção | tratar imagens | ação técnica não deve competir com operação | estados de fila/falha/retry; celular com ações explícitas | `catalog:storage_maintain` |
| Pedidos/Kanban | aceitar e concluir | densidade, alertas e filtros precisam preservar foco | colunas desktop; etapas em tabs no celular; loading sem apagar cartões | `orders:view`, status/cancelamento separados; atualização 200/409 clara |
| Atendimento/entrega | modalidades, pagamentos e zonas simples | zonas atuais são taxa nominal, não cobertura geográfica | modais acessíveis; vazio orienta primeiro cadastro | `store:settings_manage`; mudanças só na loja ativa |
| Cardápio/carrinho | escolher e revisar | precisa continuar simples com catálogos maiores | categoria, modal de personalização e resumo fixo; carrinho por loja | público; preço sempre confirmado no servidor |
| Checkout/rastreio | concluir e acompanhar | endereçamento e cobertura ainda são básicos | etapas curtas, erro recuperável, token sem PII desnecessária | público; carrinho limpa somente após sucesso |
| Auth/onboarding | entrar e criar negócio | callback PKCE específico segue pendência histórica não bloqueante | campos com validação, links inválidos explicados | Auth; sessão/cookies SSR |

## Critérios comuns

Toda tela terá título, ação primária única, loading com layout preservado, empty state acionável, mensagem de sucesso não bloqueante e erro com próximo passo. Formulários usam label persistente, erro associado ao campo, foco no primeiro erro e confirmação para ação irreversível. Contraste AA, navegação por teclado, foco visível, `aria-live` para feedback e áreas de toque de pelo menos 44px são obrigatórios.

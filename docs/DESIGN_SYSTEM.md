# GUIA DO DESIGN SYSTEM & UI/UX

> **11/12/2026 - MVP-21B:** [Draft PR #75](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/75) em correcao apos revisao independente. Alteracoes locais e migration #64 aguardam validacao completa; DEV remoto permanece inalterado. Jornada completa do novo Owner segue como requisito antes do piloto.

---

## 1. PRINCÍPIOS FUNDAMENTAIS DE DESIGN

1. **Eficiência Operacional em Horários de Pico:** O operador de restaurante não pode perder tempo esperando transições de página ou rolando formulários quilométricos. A interface deve ser direta, limpa e responsiva.
2. **Tokens Semânticos Universais:** Nenhuma cor fixa ou arbitrária hardcoded (ex: nada de `#ff0000` solto no CSS). Todas as cores usam tokens semânticos baseados no sistema HSL de CSS variables (`--background`, `--foreground`, `--primary`, `--muted`, `--border`, `--destructive`).
3. **Light e Dark Mode Nativos:** Desde a fundação, toda a interface é projetada para funcionar impecavelmente em ambos os modos, respeitando a preferência do usuário ou do sistema operacional via `next-themes`.
4. **Padrão Estrito: Modais como Padrão de Cadastro:**
   - **Regra:** Todos os botões de adicionar/cadastrar informações devem abrir um modal (`ModalForm`) por padrão (ex: Adicionar Categoria, Adicionar Produto, Criar Loja, Convidar Usuário).
   - Não criar páginas inteiras desconexas para formulários rápidos.
   - Modais devem incluir: título, descrição, validação de campos em tempo real, botões de ação ('Cancelar' e 'Salvar'), estado de loading durante envio e prevenção de submissão duplicada.

---

## 2. ESQUEMA DE CORES E TOKENS SEMÂNTICOS

O Design System baseia-se na convenção shadcn/ui + Tailwind CSS:

```css
:root {
  --background: 0 0% 100%;
  --foreground: 222.2 84% 4.9%;
  --card: 0 0% 100%;
  --card-foreground: 222.2 84% 4.9%;
  --popover: 0 0% 100%;
  --popover-foreground: 222.2 84% 4.9%;
  --primary: 24.6 95% 53.1%;       /* Laranja gastronômico vibrante */
  --primary-foreground: 60 9.1% 97.8%;
  --secondary: 210 40% 96.1%;
  --secondary-foreground: 222.2 47.4% 11.2%;
  --muted: 210 40% 96.1%;
  --muted-foreground: 215.4 16.3% 46.9%;
  --accent: 210 40% 96.1%;
  --accent-foreground: 222.2 47.4% 11.2%;
  --destructive: 0 84.2% 60.2%;
  --destructive-foreground: 210 40% 98%;
  --border: 214.3 31.8% 91.4%;
  --input: 214.3 31.8% 91.4%;
  --ring: 24.6 95% 53.1%;
  --radius: 0.5rem;
}

.dark {
  --background: 222.2 84% 4.9%;
  --foreground: 210 40% 98%;
  --card: 222.2 84% 4.9%;
  --card-foreground: 210 40% 98%;
  --popover: 222.2 84% 4.9%;
  --popover-foreground: 210 40% 98%;
  --primary: 24.6 95% 53.1%;
  --primary-foreground: 60 9.1% 97.8%;
  --secondary: 217.2 32.6% 17.5%;
  --secondary-foreground: 210 40% 98%;
  --muted: 217.2 32.6% 17.5%;
  --muted-foreground: 215 20.2% 65.1%;
  --accent: 217.2 32.6% 17.5%;
  --accent-foreground: 210 40% 98%;
  --destructive: 0 62.8% 30.6%;
  --destructive-foreground: 210 40% 98%;
  --border: 217.2 32.6% 17.5%;
  --input: 217.2 32.6% 17.5%;
  --ring: 24.6 95% 53.1%;
}
```

---

## 3. COMPONENTES ESSENCIAIS DO PACOTE `@saas/ui`

- **Layout Base:**
  - `AppShell`: Container principal com suporte a tema, sidebar e header.
  - `Sidebar`: Navegação lateral colapsável com itens agrupados por contexto.
  - `Header`: Barra superior contendo alternador de loja (`StoreSwitcher`), seletor de tema (`ThemeToggle`) e menu do usuário.
  - `PageHeader`: Cabeçalho de página padronizado com título, subtítulo e área de ações (botões primários).

- **Modais e Diálogos:**
  - `ModalForm`: Modal pré-estruturado com header, body com scroll e footer com botões de Cancelar/Confirmar e spinner de carregamento.
  - `ConfirmDialog`: Diálogo para confirmações destrutivas (ex: excluir item, cancelar pedido).

- **Estados Visuais (Feedback Loop):**
  - `LoadingState`: Indicador de carregamento suave com skeletons ou spinner temático.
  - `EmptyState`: Apresentação amigável quando uma listagem não possui registros, contendo ícone ilustrativo, mensagem explicativa e botão de ação direta (que abre o modal de cadastro).
  - `ErrorState`: Feedback de erro amigável com opção de retry ('Tentar novamente').

- **Controles de Formulário e Dados:**
  - `Button`, `Input`, `Label`, `Select`, `Textarea`, `Switch`, `Badge`.

## Padrões do painel administrativo (02A.2)

O `MerchantAdminShell` reúne navegação, seleção de empresa e loja, tema e sessão. A sidebar é recolhível em desktop, compacta em tablet e abre como drawer em celular; a navegação respeita permissões e módulos ativos. Listagens usam busca, filtros compactos e ações contextuais. Cadastros e edições usam `ModalForm`; tamanhos, imagens e complementos partem do produto correspondente. Os componentes reutilizam tokens semânticos e controles compartilhados.

A troca de loja invalida a visualização anterior até a nova consulta terminar. A manutenção técnica fica em área própria e depende de permissão no servidor.
## Storefront 02B

A vitrine de consumo possui navegação por categoria, personalização em modal responsivo e carrinho separado por loja. Temas claro e escuro são independentes do layout administrativo; imagens e preços reais substituem dados demonstrativos. Não há checkout nesta fase.

## Workspaces Financeiros e Separação por Padrão Visual (MVP-10.6)

- **Central resumida + subpáginas especializadas:** módulos financeiros extensos não devem ser empilhados verticalmente numa única tela (`reconciliation`); cards de navegação levam a workspaces dedicados com abas (`Visão geral`, `Pedidos e lançamentos`, `Repasses`, `Extratos e comparação`, `Divergências`, `Histórico`), carregando apenas a aba ativa.
- **Modais vs Drawers vs Páginas:** ações rápidas (criar conta, transferência, movimentação, conciliação de saldo, regra de roteamento) usam `ModalForm`; auditorias extensas (extrato individual de conta, composição do repasse, 15 fatos econômicos por pedido) usam drawers laterais; tabelas paginadas e filtros persistentes ficam diretamente na página com suporte nativo a Light/Dark e viewports `390px`/`768px`/`1280px`.

# MVP-16G — Importação de Cardápio

> **Estado atual:** Implementado e validado localmente na branch `feat/mvp16g-menu-import` (estágio **3 — Implementada**).  
> **Gates independentes pendentes:** revisão/CI e merge na `main`, aplicação da migration `#85` (`20261223120000_mvp16g_catalog_menu_imports.sql`) no Supabase Self-Hosted DEV (após backup lógico testado por restauração e pré-check), publicação coordenada (API + Merchant Web) e homologação humana.

---

## 1. Objetivo e Escopo da Primeira Entrega

Reduzir o esforço inicial do lojista para cadastrar seu cardápio, oferecendo um fluxo guiado de **importação por arquivo CSV** com conferência, correção inline e confirmação explícita antes de salvar qualquer produto.

### Formatos e Limites Suportados
- **Formato inicial:** CSV UTF-8 (`.csv`), com detecção automática de delimitador (`;` ou `,`) e suporte a BOM UTF-8 (compatível com Excel pt-BR e Google Sheets).
- **Planilha-modelo:** disponível para download direto na tela (`/catalog/import`) e via `GET /api/catalog/import/template`, com exemplos realistas e proteção contra CSV Formula Injection (`escapeCsvCell`).
- **XLSX:** não incluído nesta versão para evitar novas dependências de parsing de planilha sem necessidade; a interface orienta claramente como salvar a planilha em `.csv` (UTF-8).
- **Limites no servidor:** máximo **2 MB** por arquivo, **500 produtos** e **40 colunas** por importação; arquivos binários (NUL bytes), extensões inválidas ou codificação UTF-8 quebrada são rejeitados com mensagem amigável.

### Campos Suportados
| Campo | Obrigatório | Comportamento |
| --- | --- | --- |
| **Categoria** | Sim | 2 a 120 caracteres. Reutiliza categoria existente pelo nome normalizado ou cria nova automaticamente (`default_product_kind = 'simple'`). |
| **Nome do produto** | Sim | 2 a 120 caracteres. |
| **Preço** | Sim | Aceita `29,90`, `29.90`, `R$ 29,90`, `1.250,50` etc.; convertido para centavos inteiros (`0..100.000.000`). |
| **Descrição** | Não | Até 4.000 caracteres. |
| **Disponibilidade na loja** | Não | Padrão `Sim` (`true`). Aceita `Sim/Não`, `Ativo/Pausado`, `Disponível/Indisponível`, `1/0`, `true/false`. Aplicada à loja ativa em `catalog_store_variants`. |
| **Código / SKU** | Não | Até 100 caracteres. Validado contra códigos/SKUs já existentes na empresa e dentro do próprio arquivo. |

### Limitações Declaradas Explicitamente na Interface
- Esta versão importa **categorias e produtos simples** (preço único via variação `Padrão`).
- **Variações múltiplas, grupos de complementos, combos, pizzas fracionadas e fotos** não são importados automaticamente nesta entrega; caso o CSV contenha colunas extras com esses temas, a interface avisa explicitamente antes da confirmação quais colunas não serão importadas (nenhum dado é descartado silenciosamente).
- **Alcance mobile:** a primeira entrega está disponível no **Gestor Web responsivo** (`/catalog/import`), utilizável pelo navegador do celular e do computador. O aplicativo Android nativo (`apps/merchant-mobile`) foi preservado sem alterações nesta etapa para manter intactos os APKs já homologados.

---

## 2. Segurança, Integridade e Multi-Tenant

- **Autenticação e permissões:** todos os endpoints ficam sob `AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard` e `EntitlementsGuard` (`@RequireModule('catalog')`), exigindo `catalog:create` + `catalog:update` para prévia/execução e `catalog:view` para modelo/histórico.
- **Contexto autoritativo no servidor:** `tenantId`, `storeId` e `userId` vêm exclusivamente dos guards autenticados; nunca de campos enviados pelo navegador.
- **Reutilização do domínio existente:** toda gravação reutiliza `CatalogService` (`create`, `createProduct`, `createVariant`, `availability` e `publishProduct` via RPC `publish_catalog_product`).
- **Idempotência durável:** migration `20261223120000_mvp16g_catalog_menu_imports.sql` cria `public.catalog_menu_imports` com `UNIQUE (tenant_id, idempotency_key)`, RLS ativo e acesso exclusivo de `service_role`. Reenvios com a mesma chave (ex.: queda de rede ou clique duplo) retornam o resultado salvo (`idempotentReplay: true`) sem duplicar produtos; reuso da chave com outro arquivo ou outra loja retorna `409 Conflict`.
- **Duplicados sem sobrescrita:** produtos existentes **nunca são sobrescritos**. O padrão seguro é `skip` (ignorar duplicados), com opção explícita por item ou global de criar como novo produto separado (`create_copy`, omitindo código/SKU conflitante).
- **Publicação explícita:** o padrão seguro é `draft` (salvar como rascunho). Somente quando o lojista marca explicitamente **"Publicar produtos disponíveis"** os itens com `available = true` passam pela rota oficial `publishProduct`.
- **Importação linha a linha (parcial segura):** cada linha válida é salva individualmente; se uma linha falhar por conflito inesperado, as demais permanecem salvas e o resultado exibe contadores exatos e orientações amigáveis por linha, sem expor detalhes internos.
- **Auditoria:** cada importação registra resumo em `audit_logs` (`action = 'catalog_menu_import'`).

---

## 3. Arquitetura Preparada para Fontes Futuras

A tabela `catalog_menu_imports` e os contratos em `@saas/contracts` já preveem o campo `source_type` com suporte futuro a:
- `ifood_file` e `nine9food_file`: importação de arquivos exportados oficialmente quando houver formato suportado e autorizado.
- `photo_ocr` e `pdf_ocr`: leitura assistida de cardápio físico por foto ou PDF, sempre passando pela mesma etapa obrigatória de revisão humana e confirmação antes de salvar.
- `website`: importação estruturada apenas quando houver forma permitida e tecnicamente confiável.

Nenhum dado de cardápio é enviado a serviços externos ou provedores de IA nesta versão, nem há scraping ou uso de credenciais de terceiros.

---

## 4. Roteiro Simples de Homologação (Celular e Computador)

### MVP-16G.2 — Evolução: Excel (.xlsx), Variações, Complementos, Foto/PDF Opt-in e App Gestor Android
> **Estado atual (MVP-16G.2):** Implementado e validado localmente na branch `feat/mvp16g2-menu-import-v2` (sobre PR #120 + `main@225e685`). Migration `#86` (`20261224120000_mvp16g2_menu_import_xlsx_source.sql`) validada apenas em PostgreSQL 17.11 descartável; **não aplicada** em bancos remotos.

- **Planilhas CSV e Excel (.xlsx):** leitor e gerador OOXML/XLSX puro em Node.js (`node:zlib`, sem dependências npm externas), com proteção contra ZIP-bomb, XXE, fórmulas sem valor salvo e limites (5 MB / 500 linhas / 40 colunas). Suporte a **múltiplas abas** com seletor na tela e modelo `.xlsx` com 3 abas (`Cardapio`, `Complementos`, `Instrucoes`).
- **Variações (tamanhos/preços) e Grupos de complementos:** coluna opcional `Tamanho / Variação` agrupa automaticamente múltiplas variações no mesmo produto; aba `Complementos` cria/reutiliza grupos, opções, obrigatoriedade e limites mínimo/máximo/grátis sem sobrescrever opções existentes.
- **Migração de outras plataformas (iFood / 99Food):** sem arquivos oficiais de cardápio validados no repositório, nenhum selo de compatibilidade específica é anunciado; a interface orienta a exportar em Excel/CSV e importar com mapeamento assistido.
- **Foto e PDF do cardápio físico (opt-in, desligado por padrão):** implementado via `MenuMediaExtractorService` atrás de `MENU_IMPORT_AI_EXTRACTION_ENABLED=false` (API Gemini `gemini-2.5-flash` via `fetch` nativo, ~US\$ 0,002–0,01/cardápio somente se ativado). Exige consentimento explícito do lojista, não grava arquivo nem PII em logs, valida assinatura mágica e páginas (≤ 10 MB / ≤ 10 páginas), destaca campos incertos e exige revisão humana. Enquanto desligada, a interface informa honestamente a indisponibilidade sem simular leitura.
- **Aplicativo Android do Gestor (`apps/merchant-mobile`):** tela integrada `/catalog/import` acessível em **Catálogo → Novo item → Importar cardápio (Excel / CSV)**, reutilizando Design System Light/Dark, `useSession`, `epoch`, `useCan` e `useOnline`. APKs homologados preservados intactos; geração de novo APK de teste permanece gate separado.

### MVP-16G.3 — Evolução: Importação Estruturada de Pizzas Fracionadas e Combos
> **Estado atual (MVP-16G.3):** Implementado e validado localmente na branch `feat/mvp16g2-menu-import-v2` (PR #121, sem merge na `main` por solicitação do proprietário até homologação completa). Sem nova migration de banco (reutiliza `catalog_menu_imports.result_payload` + RPCs reais de pizzas e combos). Migration `#86` (`20261224120000_mvp16g2_menu_import_xlsx_source.sql`, `source_type='xlsx'`) aplicada e sincronizada no Supabase Self-Hosted DEV (`86/86` via `migration-gate.cjs`, backup `/var/backups/pedehub-supabase-dev/pre-m86-20261224T035120Z`).

- **Excel 5 abas e CSVs dedicados:** modelo Excel (`.xlsx`) expandido para 5 abas (`Cardapio`, `Complementos`, `Pizzas`, `Combos`, `Instrucoes`) e download de modelos CSV separados (`CSV Produtos`, `CSV Pizzas`, `CSV Combos`) com detecção automática pelo cabeçalho no servidor e proteção contra CSV Formula Injection.
- **Pizzas fracionadas (reutilizando `PizzasService`):** importa categoria (`default_product_kind='pizza'`), regra de cobrança (*Cobrar o sabor mais caro* ou *Cobrar a média dos sabores*), tamanhos (fatias, diâmetro, divisões 1–4 sabores) e biblioteca de sabores **reutilizando sabores existentes sem sobrescrever**. Revisão com matriz editável **Sabores × Tamanhos** no Gestor Web e cartões empilhados no app Android.
- **Combos (reutilizando `CombosService`):** importa preço fixo, preço fixo + acréscimos ou soma com desconto, etapas fixas e de escolha, vinculando automaticamente produtos simples importados no mesmo lote ou já cadastrados no catálogo.
- **Espaço organizado para combos com pizza (evolução futura):** como o motor de combos atual aceita apenas produtos simples como componentes, referências a pizzas em combos são marcadas explicitamente (`componentKind='pizza'`, `resolutionStatus='unsupported_pizza'`) e exibem aviso claro de ajuste manual depois no catálogo — sem descartar dados silenciosamente.
- **Banner inteligente para pizzarias:** quando uma planilha simples contém itens com "pizza" sem usar a estrutura de Pizzas, a tela orienta o lojista a baixar o modelo Excel completo ou o CSV de Pizzas para habilitar a escolha de sabores pelo cliente.
- **Foto e PDF:** modelo padrão atualizado para `gemini-3.5-flash-lite` (sem cobrança quando desligado); prompt estendido para identificar também pizzas fracionadas e combos sem inventar preços, tamanhos ou regras.
- **Segurança e permissões:** pizzas e combos exigem `catalog:commercial_manage` + escopo multi-loja (`CommercialScopeService.hasTenantWideScope`); usuários sem esse escopo (ex.: `manager`) recebem aviso claro na prévia e continuam podendo importar produtos simples normalmente. Tudo entra como **rascunho** por padrão, com publicação apenas mediante escolha explícita (combos com componentes em rascunho permanecem rascunho com orientação amigável).

### Pré-requisitos
- Conta de teste com permissão de gerenciamento de catálogo (`owner`, `admin` ou `manager`) em ambiente de homologação (não usar cardápio real de produção).

### Cenários no Computador (Desktop)
1. **Acesso pelo catálogo:** abra **Cardápio → Produtos** e clique em **Importar cardápio** (ou acesse pelo menu lateral **Cardápio → Importar cardápio**).
2. **Download do modelo:** clique em **Baixar planilha-modelo**, abra no Excel ou Google Sheets e verifique os 4 produtos de exemplo com acentos corretos.
3. **Teste de erro e correção inline:** altere o preço de uma linha para um texto inválido (ex.: `abc`), salve como **CSV UTF-8** e envie o arquivo. Confira se o sistema destaca a linha com erro, clique em **Corrigir**, informe `19,90` e salve.
4. **Teste de coluna extra:** adicione uma coluna `Complementos` no CSV e reenvie. Confirme que aparece o aviso claro de que essa coluna não será importada nesta versão.
5. **Confirmação segura (rascunho):** mantenha **Ignorar duplicados** e **Salvar como rascunho** marcados e clique em **Confirmar e importar**. Verifique o resumo final e abra **Ver meu cardápio** para confirmar que os produtos entraram como **Rascunho** e não foram publicados automaticamente.
6. **Teste de duplicado:** reenvie a mesma planilha e confirme que os itens já criados aparecem como **Possível duplicado** e são ignorados sem alterar os produtos existentes.
7. **Publicação explícita:** envie um CSV com 2 produtos novos (um com `Disponível = Sim` e outro com `Não`), marque **Publicar produtos disponíveis** e confirme. Verifique que apenas o produto disponível foi publicado na unidade ativa.

### Cenários no Celular (Navegador Responsivo)
8. **Fluxo mobile:** acesse o Gestor Web pelo celular, abra **Cardápio → Importar cardápio**, selecione o CSV pelo seletor de arquivos do aparelho, revise os cartões sem rolagem horizontal, corrija uma linha e confirme a importação.
9. **Atalho pós-onboarding (opcional):** ao concluir um novo cadastro de loja no onboarding, confirme que o painel exibe o cartão de boas-vindas com o atalho **Importar cardápio (CSV)**.

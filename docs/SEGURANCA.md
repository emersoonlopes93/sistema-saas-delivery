# DIRETRIZES DE SEGURANÇA E CONFIABILIDADE

No catálogo 02A.1, tabelas e fila de limpeza têm RLS habilitada e privilégios diretos negados a `anon`/`authenticated`. A API usa credencial administrativa depois dos guards de sessão, tenant, loja, permissão e entitlement `catalog`, e filtra registros por tenant. Não há policy genérica criada para suprimir avisos. A futura vitrine pública precisará de acesso próprio, limitado a itens publicados e disponíveis. A fila só remove via Storage API depois de conferir referências e tem limite de cinco tentativas; a API a processa periodicamente enquanto estiver ativa, com opção de reprocessamento manual.

---

## 1. PRINCÍPIOS FUNDAMENTAIS DE SEGURANÇA

A integridade e o isolamento de dados são prioridades absolutas na plataforma. Uma falha de isolamento multi-tenant (expor dados de um restaurante para outro) representa um risco operacional e jurídico inaceitável.

---

## 2. ISOLAMENTO MULTI-TENANT EM CAMADAS

A plataforma adota a estratégia de **Defesa em Profundidade**:

```mermaid
flowchart TD
    CLIENT["Cliente (Web / Mobile)"] -->|1. JWT Token| GATEWAY["Next.js / API Gateway"]
    GATEWAY -->|2. Validação Criptográfica| GUARDS["Guards NestJS (AuthGuard)"]
    GUARDS -->|3. Validação de Vínculo| MEMBERSHIP["TenantGuard (tenant_memberships)"]
    MEMBERSHIP -->|4. Injeção de tenant_id| REPO["Repository / Query Context"]
    REPO -->|5. PostgreSQL RLS Policies| DB[(PostgreSQL Supabase)]
    DB -->|6. Retorno Apenas de Dados Autorizados| CLIENT
```

### 2.1. Políticas de Row Level Security (RLS) no PostgreSQL
1. **Ativação Obrigatória:** `ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;` em todas as tabelas.
2. **Prevenção de Recursão:** As políticas não fazem consultas circulares em tabelas que possuem suas próprias políticas RLS ativas. São utilizadas funções auxiliares `SECURITY DEFINER` protegidas:
   ```sql
   -- Função para verificar se o usuário autenticado é membro ativo de um tenant
   CREATE OR REPLACE FUNCTION public.is_tenant_member(target_tenant_id UUID)
   RETURNS BOOLEAN
   LANGUAGE plpgsql
   SECURITY DEFINER
   SET search_path = public
   STABLE
   AS $$
   BEGIN
     RETURN EXISTS (
       SELECT 1 FROM tenant_memberships
       WHERE tenant_id = target_tenant_id
         AND user_id = auth.uid()
         AND status = 'active'
     );
   END;
   $$;
   ```
3. **Regra de Escrita:** Nenhuma operação de `INSERT`, `UPDATE` ou `DELETE` pode manipular registros cujo `tenant_id` não pertença à lista de tenants onde o usuário possui papel ativo e permissão compatível.

---

## 3. PROTEÇÃO DE CREDENCIAIS E CHAVES

- **Chaves de Frontend:** O frontend Next.js recebe exclusivamente `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- **Service Role Key:** A chave `SUPABASE_SERVICE_ROLE_KEY` tem privilégio de superusuário e bypassa RLS. **Ela nunca é exposta no frontend.** É de uso exclusivo do backend NestJS para rotas administrativas auditadas ou tarefas em background controladas.

---

## 4. AUDITORIA E LOGS DE OPERAÇÕES SENSÍVEIS

Todas as alterações em entidades críticas geram registros imutáveis na tabela `audit_logs`:
- Troca de papel de usuário ou convite de novos membros.
- Alteração de status de pedidos (cancelamentos e estornos com justificativa).
- Modificação de dados bancários, regras de preços ou taxas de entrega.
- Transações financeiras e sangrias de caixa.

---

## 5. CONFORMIDADE COM A LGPD (LEI GERAL DE PROTEÇÃO DE DADOS)

- **Minimização de Dados:** Coleta estritamente do necessário para a entrega do pedido (nome, telefone, endereço).
- **Direito ao Esquecimento:** Suporte a anonimização de clientes sem quebrar a integridade referencial dos pedidos históricos e da contabilidade fiscal.

---

## 6. Fase 01 — onboarding e chaves Supabase

- O browser recebe somente a URL e a publishable key (`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`). O nome legado `NEXT_PUBLIC_SUPABASE_ANON_KEY` existe somente como fallback temporário.
- O backend prefere `SUPABASE_SECRET_KEY`; `SUPABASE_SERVICE_ROLE_KEY` é fallback temporário e jamais pode ser exposto ao navegador.
- `complete_onboarding(payload jsonb)` é uma função `SECURITY DEFINER` com `search_path` restrito. Ela usa `auth.uid()` e os claims do JWT, e não aceita `user_id` ou `role_id` do cliente.
- A migration 00004 revoga execução pública da função e concede execução apenas a `authenticated`. Clientes autenticados não podem inserir diretamente tenants, lojas, memberships ou logs de auditoria.
- A validação obrigatória em ambiente conectado deve usar sessões normais de dois usuários, confirmando leitura e escrita cruzadas bloqueadas tanto na API quanto por RLS. O client administrativo não é evidência válida de RLS.

### Revisão de 05/11/2026

Atualização: as três funções auxiliares de RLS foram movidas ao schema `private` pela migration `20261105043933` e a regressão conectada posterior passou com sessões comuns. O Security Advisor mantém o alerta da RPC pública de onboarding e o de proteção contra senhas vazadas; o fluxo geral de cadastro até onboarding foi validado manualmente pelo proprietário, enquanto a validação específica do callback PKCE permanece pendente e não bloqueante para a evolução por sua decisão.

O Security Advisor sinalizou a RPC `complete_onboarding` e três auxiliares RLS porque são `SECURITY DEFINER` executáveis por usuários autenticados. A RPC precisa continuar exposta para o onboarding; sua aceitação depende de revisão contínua das checagens de identidade, validação do payload, bloqueio transacional e permissões. A implementação interna permanece sem EXECUTE para `anon` e `authenticated`.

Uma migration foi preparada para mover as auxiliares ao schema não exposto `private`, mantendo execução para as policies; seu estado de aplicação e regressão deve ser conferido em `STATUS_DO_PROJETO.md`. O Supabase também reportou a proteção contra senhas vazadas desativada; verificar disponibilidade e habilitá-la nas configurações de Auth antes de produção.

O callback de confirmação utiliza PKCE e troca um código de uso único por sessão. A confirmação deve ocorrer no mesmo navegador que iniciou o fluxo, pois ele guarda o verificador; o destino de `next` é restrito a rotas internas conhecidas. O endpoint público `complete_onboarding` é uma exceção intencional ao alerta de `SECURITY DEFINER`: ele valida a identidade fornecida por Auth, escolhe o papel proprietário no servidor e serializa repetições. Isso não substitui limites contra abuso; aplicar rate limiting e observabilidade antes de produção.

A organização de desenvolvimento está no plano Free. A proteção nativa contra senhas vazadas é disponibilizada pelo Supabase nos planos Pro e superiores e, por isso, não foi ativada. Avaliar a ativação antes de produção conforme plano e política de segurança escolhidos.

## Acesso anônimo da vitrine 02B

A API pública resolve slugs e aplica filtros de publicação e disponibilidade antes de projetar campos de consumo. A precificação revalida a seleção contra o catálogo e a unidade; caminhos de imagens só são assinados se pertencerem ao tenant e ao produto. As tabelas permanecem protegidas e o bucket continua privado. O limitador de 120 requisições por minuto por endereço é local a cada processo e não substitui proteção distribuída de borda nem configuração adequada de proxy confiável em implantação escalada.
# Atualização 03A

As tabelas de pedidos permanecem sob RLS, sem acesso direto de usuários comuns. A API pública divulga somente o resumo necessário para rastreio; consultas administrativas exigem contexto autorizado de tenant e loja.

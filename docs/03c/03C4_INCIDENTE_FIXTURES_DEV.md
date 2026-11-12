# Incidente: testes conectados e inventário para revisão — 03C.4

Projeto DEV `zuysaglsyixtxszmrlex`; consultas somente de leitura realizadas em 09/11/2026. Escopo das empresas identificado pelo proprietário: nonce `de298e85e798`, tenants `02c2a145-64d9-45bc-8daa-d378797fdf77` e `e824660e-4095-44f5-87f5-e18289628466`. A suíte interrompida cria esses IDs, lojas, categorias e produtos aleatórios e emprega o nonce nos slugs; as relações abaixo foram lidas diretamente no banco. Nenhuma exclusão foi realizada. Os UUIDs compostos identificam registros sem coluna `id`.

### catalog_categories (2)

- id: `4ffba0ca-7813-4817-8e85-6fe23e28923c`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`
- id: `4935cdd9-dd55-4562-9df9-f32d960c5032`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`

### catalog_products (8)

- id: `c843aae2-fff7-40f1-857c-27ec056aabef`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4935cdd9-dd55-4562-9df9-f32d960c5032`
- id: `67492323-1e49-4c4e-82ce-bff2208c2cd0`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4935cdd9-dd55-4562-9df9-f32d960c5032`
- id: `052ff0b0-2284-4419-bf71-0e38740f8675`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4ffba0ca-7813-4817-8e85-6fe23e28923c`
- id: `045fe38d-b3d8-48db-8fc2-550f05b6c3b7`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4ffba0ca-7813-4817-8e85-6fe23e28923c`
- id: `c326607b-ad2a-4ae1-9ad6-b448c970db27`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4ffba0ca-7813-4817-8e85-6fe23e28923c`
- id: `81db673f-07ab-4147-9ee8-70f4a0b90d19`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4ffba0ca-7813-4817-8e85-6fe23e28923c`
- id: `05ba1b27-a20e-4b85-a78f-f4bb7686692a`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4ffba0ca-7813-4817-8e85-6fe23e28923c`
- id: `e63d3e98-7ed3-441b-b3a4-22360f839b02`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; category_id: `4ffba0ca-7813-4817-8e85-6fe23e28923c`

### catalog_store_variants (2)

- store_id: `0aa6df45-a3b7-422b-9329-4c93fddd8cf3`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `052ff0b0-2284-4419-bf71-0e38740f8675`; variant_id: `ba7b351d-c9aa-4c2a-a079-5f5dde30c345`
- store_id: `0aa6df45-a3b7-422b-9329-4c93fddd8cf3`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `e63d3e98-7ed3-441b-b3a4-22360f839b02`; variant_id: `62378c11-7a1e-4145-b2a8-b1605f1c7c3d`

### catalog_variants (7)

- id: `ba7b351d-c9aa-4c2a-a079-5f5dde30c345`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `052ff0b0-2284-4419-bf71-0e38740f8675`
- id: `5d885981-5488-492d-ae00-9bca40d51543`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `05ba1b27-a20e-4b85-a78f-f4bb7686692a`
- id: `fa6ebb54-096b-477d-ad55-32e968f169f7`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `67492323-1e49-4c4e-82ce-bff2208c2cd0`
- id: `85bd5f97-6c3b-47af-8d6c-ab8892f443a2`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `81db673f-07ab-4147-9ee8-70f4a0b90d19`
- id: `908e952a-fc82-4d36-971e-3967148bf6e8`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `c326607b-ad2a-4ae1-9ad6-b448c970db27`
- id: `bf7531c9-22d0-45b9-a244-d948af39a74a`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `c843aae2-fff7-40f1-857c-27ec056aabef`
- id: `62378c11-7a1e-4145-b2a8-b1605f1c7c3d`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`; product_id: `e63d3e98-7ed3-441b-b3a4-22360f839b02`

### store_order_settings (3)

- store_id: `0aa6df45-a3b7-422b-9329-4c93fddd8cf3`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`
- store_id: `d0365c16-27f7-4b6b-a303-9424c8484a5a`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`
- store_id: `5863596d-9948-4367-8071-12fbf8976d20`; tenant_id: `e824660e-4095-44f5-87f5-e18289628466`

### stores (3)

- id: `0aa6df45-a3b7-422b-9329-4c93fddd8cf3`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`
- id: `d0365c16-27f7-4b6b-a303-9424c8484a5a`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`
- id: `5863596d-9948-4367-8071-12fbf8976d20`; tenant_id: `e824660e-4095-44f5-87f5-e18289628466`

### subscriptions (1)

- id: `f38144e7-7d71-43ba-a298-57791aa21dbd`; plan_id: `c0000000-0000-0000-0000-000000000001`; tenant_id: `02c2a145-64d9-45bc-8daa-d378797fdf77`

### tenants (2)

- id: `02c2a145-64d9-45bc-8daa-d378797fdf77`
- id: `e824660e-4095-44f5-87f5-e18289628466`


Consultadas por `tenant_id`, sem registros nesse escopo: `audit_logs`, `catalog_image_cleanup`, `catalog_modifier_groups`, `catalog_modifier_options`, `catalog_product_groups`, `customers`, `delivery_area_audit`, `delivery_area_modes`, `delivery_areas`, `delivery_zones`, `order_item_modifiers`, `order_items`, `order_status_history`, `orders`, `payment_records`, `store_order_counters`, `tenant_memberships`. Também não há memberships nas três lojas; não foram encontrados objetos Storage pelo proprietário do usuário confirmado nem por caminhos contendo os UUIDs dos tenants. Ausência de referências por caminhos arbitrários não está comprovada; reexaminar imagens e objetos antes de qualquer alteração. A consulta de pedidos e zonas retornou zero nas duas empresas.

## Auth: origem precisa, sem dados pessoais

A suíte de catálogo contém apenas uma chamada `auth.admin.createUser`; seu endereço sintético contém exatamente o nonce. O usuário `158b2ac0-3063-4a8c-9147-ee9a61b512be` corresponde a esse padrão. Possui identidade `634f79ed-aadf-410a-b0e8-38871feb2e27`, sessão `1ebbd8ab-c995-4d77-baa7-d82775564369` e refresh token de ID numérico `580`; não tem profile, memberships, fatores MFA ou objetos Storage por proprietário. Não publicar valor do token. Exclusão por Admin API e revogação de sessão devem ser analisadas separadamente.

Para esse usuário, as contagens de one-time tokens, conjuntos de recuperação MFA, autorizações e consentimentos OAuth, credenciais e desafios WebAuthn, estados de fluxo, áreas geográficas, suas auditorias e buckets próprios também foram zero.

Outros usuários criados na janela: `2c31cc8d-66ec-45d3-82b4-3a64838332ef`, `454cab9f-d754-445f-ba2e-a830bdc8612e` e `e6338447-1f74-4201-b332-e4a79f66879f`. Cada um possui profile, identidade e sessão, sem memberships ou objetos Storage por proprietário. A origem na suíte interrompida **não foi comprovada**; não são candidatos à remoção. Horário não é evidência de autoria. Não incluímos nomes, endereços ou segredos.

| Usuário / profile | Identidade | Sessão | ID numérico do refresh token |
| --- | --- | --- | --- |
| `2c31cc8d-66ec-45d3-82b4-3a64838332ef` | `c487c849-4759-4550-8bb6-1e76ebc75821` | `9a78cbeb-ecbd-4540-813d-1dd62253aa38` | 583 |
| `454cab9f-d754-445f-ba2e-a830bdc8612e` | `3751be23-0367-4786-b950-1846b89d8eb7` | `9bd667e9-1a58-47ca-89f2-eafc6a7fea87` | 582 |
| `e6338447-1f74-4201-b332-e4a79f66879f` | `26d8913a-3b5c-42bb-942c-f3650db358f1` | `cfa43293-ce88-4f92-8b03-ace904710ac4` | 581 |

## Plano proposto, não executado

1. Solicitar autorização explícita separada, apresentar os IDs acima e repetir inventário com snapshot transacional e verificações de propriedade, histórico, usuários, objetos e referências cruzadas. Interromper diante de divergências.
2. Antes de autorizar, produzir backup atual e testar restauração em ambiente isolado. Existe [backup anterior](03C4_BACKUP_RESTAURACAO_DEV.md), restaurado duas vezes, mas precede o incidente e não comprova recuperação integral da plataforma ou binários Storage; não é backup atual das fixtures.
3. Com aprovação específica, resolver referências restritivas em ordem de filhos para pais: disponibilidades por chave composta; variações; produtos; categorias; configurações de pedido por chave composta; assinatura por UUID; lojas por UUID; tenants por UUID. Conferir também as tabelas consultadas vazias, pois podem mudar. Não usar padrões, TRUNCATE, DROP, exclusão ampla ou restaurar integralmente o DEV.
4. O usuário Auth comprovado requer decisão específica: checar dependências RESTRICT em áreas/auditoria e Storage, invalidar sessões conforme APIs suportadas e considerar que JWTs já emitidos podem permanecer válidos até expirar; depois usar o mecanismo administrativo oficial, não SQL direto em Auth. As outras três contas ficam fora do plano de remoção.
5. FKs de catálogo e configurações usam RESTRICT; stores/subscriptions/memberships incluem CASCADE; auditoria de tenant usa SET NULL. Examinar cada cascade/trigger no snapshot imediatamente anterior, registrar exatamente os UUIDs realmente afetados e abortar se surgirem dados comerciais ou dependências inesperadas.
6. Contagens neste levantamento: tenants 321, lojas 571, usuários Auth 316, pedidos 597, zonas 154. Se — e somente se — todos os candidatos comprovados forem autorizados e não houver mudanças concorrentes, espera-se 319 tenants, 568 lojas e 315 usuários; pedidos 597 e zonas 154. Estas são projeções, não pré-condições estáveis. Se Auth não for autorizado, esperar 316 usuários. Revisar contagens e IDs antes/depois por transação/etapa e preservar evidência sanitizada.

## Limites

A consulta cobre tabelas públicas com `tenant_id`, memberships das lojas, os vínculos Auth descritos e busca Storage por proprietário/caminho de tenant. Chaves estrangeiras e outros caminhos de Storage devem ser reinspecionados no momento de um eventual plano executável; não se afirma inventário global imutável nem origem dos três usuários não comprovados.

## Correção do roteiro remoto — 10/11/2026

O roteiro conectado passou a gravar, antes de cada criação, um ledger local privado em `apps/api/test-results/remote-fixtures/`. Ele contém somente o project ID, run ID, UUIDs exatos de usuários, tenants, lojas e plano temporário da execução, além dos eventos de rastreamento. O arquivo é ignorado pelo Git e é atualizado por substituição atômica. Em `SIGINT` ou `SIGTERM`, ele é marcado como `interrupted`; não há alegação de cleanup concluído.

Uma execução remota exige confirmação de escrita, destino e cleanup. No término normal ou erro capturado, o cleanup remove exclusivamente os UUIDs presentes no ledger, em ordem de dependências, e verifica resíduos em tenants, lojas, catálogo, pedidos, zonas e usuários Auth. Uma falha de remoção ou resíduo mantém o ledger como `cleanup_failed`, retorna erro e nunca imprime confirmação de limpeza. Interrupções forçadas usam o comando de recuperação dedicado, com confirmação adicional do run ID do próprio ledger. O comando não aceita os registros deste incidente sem que estejam em um ledger novo e autorizado; esta mudança não removeu, alterou ou marcou como aprovadas as fixtures existentes.

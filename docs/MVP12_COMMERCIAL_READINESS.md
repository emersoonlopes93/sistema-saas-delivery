# MVP-12 — estabilização comercial e preparação para venda

Checkpoint local: 17/11/2026 (reconciliação com `origin/main` após merge do PR #19 e endurecimento fail-closed em 18/11/2026). Branch: `feat/mvp12-commercial-readiness`, reconciliada localmente (sem commit/push) com `origin/main` no SHA `8ee17b6843245a079ce80f193fcb3ddc002f8cef`. Publicação autorizada apenas como PR Draft contra `main` (vinculado ao Issue #22), sem merge, deploy Production, migration remota ou alteração de variáveis remotas.

## Decisões e implementação

### Gate 99Food

O aceite funcional do MVP-10.4 foi preservado em `docs/MVP10_4_ENCERRAMENTO.md`. O PR #19 segue Draft e sem merge: faltam provas conclusivas para webhook oficial/legado, worker multi-instância, documentação/CI e ausência de acionamento Production. O PR #20 segue Draft, dependente e intocado.

### Mapa de áreas de entrega

A causa foi confirmada na configuração Vercel: `NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL` apontava para um endpoint de busca/geocodificação com credencial, não para uma especificação MapLibre. Por isso a resposta não continha `layers`.

`area-map.tsx` agora busca e valida somente estilos HTTPS aprovados com `version: 8`, `sources` e `layers`. Configuração inválida ou indisponível gera aviso explícito e inicializa um estilo local neutro, sem tiles nem transmissão de coordenadas a um provedor alternativo. Navegação, desenho, edição, seleção de ponto e persistência continuam disponíveis; cálculo e cobertura permanecem autoritativos no servidor, e o modo `GEOGRAPHIC` não é ativado.

### Horários e autoridade de checkout

A migration local `20261117213853_store_operating_hours_and_status.sql` (SHA-256 `673DD995290BD70A7C0E41620475F08FE08FA27E5710161D9105FE3A187CDCC9`) substitui a proposta histórica sem removê-la. Ela adiciona:

- status por tenant/store com versão, política por delivery/retirada, override manual e pausa;
- múltiplos turnos semanais, virada de meia-noite e múltiplas pausas;
- exceções/feriados com turnos próprios e consistência de data por chave estrangeira;
- avaliação no fuso IANA da loja, com precedência exceção → grade e override/pausa explícitos;
- RPCs transacionais `SECURITY DEFINER`, grants somente a `service_role`, RLS e auditoria;
- advisory lock por loja e `expectedVersion`, impedindo atualização perdida e pedido concorrente durante troca de configuração;
- trigger final em `orders` para pedidos `storefront`, com bloqueio fail-closed para níveis de isolamento diferentes de `read committed` (`operating_state_requires_read_committed` antes de qualquer persistência); POS e marketplaces permanecem fora desta política;
- compatibilidade retroativa: lojas existentes começam com `schedule_enforced=false`.

A API exige Auth, tenant, store e `STORE_SETTINGS_MANAGE`. O checkout público expõe somente o estado necessário e transforma rejeição no banco em 409. A tela `/settings/hours` permite configurar todos os casos suportados. Agendamento futuro é declarado como não suportado; nenhuma promessa é criada silenciosamente.

## Evidências executadas

| Verificação | Resultado |
| --- | --- |
| Build monorepo (11 projetos) | Exit 0; API, storefront e merchant-web, incluindo `/settings/hours` |
| Testes offline | Exit 0: utils 5/5, contracts 41/41, permissions 11/11, API 204/204 |
| PostgreSQL 17.11 descartável | Exit 0 (`MAIN_33` — 33 migrations da `main` + MVP-12); precedência manual/pausa/exceção/intervalo, `scheduled_break` incondicional (24h, sem dependência do relógio), pausas overnight (`23:30–00:15`, `00:30–01:00`, rejeição de `00:30–00:15` e sobreposição pós-meia-noite), concorrência bidirecional pedido × fechamento, idempotência, `create_public_order` pós-lock sob `READ COMMITTED` e rejeição fail-closed sob `REPEATABLE READ` (`operating_state_requires_read_committed`, `PERSISTED_AFTER_ROLLBACK=0`) |
| E2E horários com Auth/API/PostgREST reais | `E2E_MVP12_HOURS=1`: 2/2 (`exit 0`); turnos/fencing/viewports 390/768/1280 + isolamento multi-loja com respostas HTTP atrasadas |
| E2E 99Food preservado (MVP-10) | `E2E_MVP10_INTEGRATIONS=1`: 4/4 (`exit 0`); Hub 99Food, bind, RBAC financeiro/temas/responsividade e alertas operacionais |
| E2E checkout comercial | 1/1; configuração estável e autoridade do backend |
| E2E mapa com Auth/PostGIS reais | áreas 2/2, auth guard 1/1, idempotência 1/1, geometria/segurança 2/2; hosts externos bloqueados |
| `git diff --check` | Exit 0 |

Mocks não foram a única evidência: os E2E utilizaram autenticação, PostgREST e PostgreSQL descartáveis reais; o mapa utilizou PostGIS real e bloqueou rede externa para comprovar o fallback seguro.

## Lacunas comerciais e retomada

| Frente | Classificação | Responsável/dependência | Bloqueio e critério de retomada |
| --- | --- | --- | --- |
| Configuração/branding | Parcial | Produto + Storage/domínios | Cadastro existe; identidade, assets e domínio precisam de modelo isolado e homologação. Retomar após priorização e política de Storage/CDN. |
| Checkout/disponibilidade | Parcial, testado localmente | Backend/DB + publicação MVP-12 | Horários estão locais; agendamento ausente. Retomar com revisão, migration controlada, deploy e homologação. |
| Pix/gateway | Ausente como pagamento online | MVP-13 + fornecedor | Selecionar provedor e homologar QR, webhook assinado, idempotência, expiração e reembolso. |
| ESC/POS | Somente planejado | MVP-14 + hardware | Definir agente/spooler, conectividade, templates e retry; validar em impressoras reais. |
| Super Admin/assinaturas | Parcial na fundação de papéis/entitlements | MVP-15 + billing | Construir administração global, recorrência, inadimplência, suporte e auditoria sem bypass tenant. |
| Monitoramento/backup/segurança | Parcial | Plataforma/DevOps | Há health checks e procedimento de backup; faltam alertas/SLO, restore recorrente, DR e rotação comprovada antes do MVP-16. |
| Mobile/desktop | Dependente de homologação | QA/proprietário | E2E responsivo passou; executar UAT comercial em dispositivos/navegadores e acessibilidade antes do lançamento. |
| 99Food | Homologação funcional parcial; fornecedor pendente | PR #19 + 99Food | Gates descritos no encerramento; retomar sem alterar precedência financeira. |
| iFood | Bloqueada por fornecedor/titularidade | PR #20 + iFood | Prova tenant/store → merchant, credenciais de teste, migration #34 auditada e contratos oficiais. |

## Decisão

**APTO para auditoria independente em PR Draft; BLOQUEADO para Production.** Próximo passo seguro: auditoria independente do PR Draft, seguida de gate separado para migration controlada (compatível com as 28 migrations da `main` e com as 33 migrations da 99Food no DEV; `20261117213853` é cronologicamente posterior à #33 e à #34 do iFood), publicação e homologação comercial (incluindo Style JSON comercial aprovado na Vercel para mapa real de ruas/bairros). MVP-13, 14 e 15 não foram implementados.

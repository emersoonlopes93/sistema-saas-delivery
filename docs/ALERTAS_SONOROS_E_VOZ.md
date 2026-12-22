# Catálogo de Alertas Sonoros e por Voz (Web + Mobile)

Este documento lista todos os eventos operacionais do PedeHub (`apps/merchant-web` e `apps/merchant-mobile`), indicando quais já utilizam arquivos de áudio dedicados (`.wav` / `.mp3`) e quais mantêm **fallback automático via Web Audio / `speechSynthesis` / Android `TextToSpeech`**, servindo como guia para futuras substituições por arquivos `.mp3` ou `.wav`.

---

## 1. Onde ficam os arquivos de áudio

| Plataforma | Diretório |
| --- | --- |
| **Android Nativo (`merchant-mobile`)** | `apps/merchant-mobile/android/app/src/main/res/raw/` |
| **Mobile Web / Capacitor (`merchant-mobile`)** | `apps/merchant-mobile/public/sounds/` |
| **Painel Web (`merchant-web`)** | `apps/merchant-web/public/sounds/` |

---

## 2. Eventos já com arquivos de áudio dedicados (Web + Mobile)

| Evento (`eventType`) | Bip / Som | Voz (MP3) | Fallback automático (se áudio falhar ou indisponível) |
| --- | --- | --- | --- |
| `order.created` *(Novo pedido)* | `new_order.wav` | `merchant_audio_new_order.mp3` | Web Audio (`PROFILE_ORDER_CREATED_TONES` / oscillator `880Hz`) + `speechSynthesis` / Android TTS: *"Novo pedido recebido."* |
| `order.acceptance_delayed` *(Pedido aguardando aceite)* | Web Audio (`EVENT_SPECIFIC_TONES`) / Android `new_order.wav` | `merchant_audio_new_order_need_confirm.mp3` | `speechSynthesis` / Android TTS: *"Atenção: pedido aguardando aceite além do limite."* |
| `courier.arrived_at_store` *(Entregador chegou à loja)* | Web Audio (`EVENT_SPECIFIC_TONES`) / Android `new_order.wav` | `merchant_audio_courier_arrived_online_payment.mp3` | `speechSynthesis` / Android TTS: *"Entregador chegou."* *(ou "Entregador da 99Food chegou." / "Entregador do iFood chegou.")* |

---

## 3. Eventos mantidos com fallback automático (candidatos a substituição por `.mp3` / `.wav`)

### 3.1 Alertas por Voz ainda sintetizados (`speechSynthesis` no Web / `TextToSpeech` no Android)

Todos os eventos abaixo são resolvidos em `packages/contracts/src/notifications.ts` (`getOperationalVoiceAnnouncement`) e hoje falam via síntese de voz (sem arquivo `.mp3` próprio):

| Evento (`eventType`) | Frase atual sintetizada (`pt-BR`) | Sugestão de nome de arquivo futuro |
| --- | --- | --- |
| `order.canceled` | *"Pedido cancelado."* | `merchant_audio_order_canceled.mp3` |
| `order.ready` | *"Pedido pronto."* | `merchant_audio_order_ready.mp3` |
| `order.preparation_delayed` | *"Atenção: preparo em atraso."* | `merchant_audio_order_preparation_delayed.mp3` |
| `courier.waiting_pickup_delayed` | *"Entregador aguardando retirada."* | `merchant_audio_courier_waiting_pickup_delayed.mp3` |
| `printing.job_failed` | *"Atenção: falha na impressão de pedido."* | `merchant_audio_printing_job_failed.mp3` |
| `integration.degraded` | *"Atenção: integração precisa de verificação."* | `merchant_audio_integration_degraded.mp3` |
| `integration.recovered` | *"Integração recuperada."* | `merchant_audio_integration_recovered.mp3` |
| `inventory.negative_stock` | *"Alerta crítico de saldo negativo no estoque."* | `merchant_audio_inventory_negative_stock.mp3` |
| `inventory.out_of_stock` | *"Alerta: item de estoque zerado."* | `merchant_audio_inventory_out_of_stock.mp3` |
| `inventory.low_stock` | *"Alerta de estoque baixo."* | `merchant_audio_inventory_low_stock.mp3` |
| `inventory.production_needed` | *"Necessidade de produção no estoque."* | `merchant_audio_inventory_production_needed.mp3` |
| `pricing.margin_below_target` | *"Atenção: margem estimada abaixo da meta."* | `merchant_audio_pricing_margin_below_target.mp3` |
| `pricing.negative_contribution` | *"Atenção: produto com contribuição estimada negativa."* | `merchant_audio_pricing_negative_contribution.mp3` |

*(Observação: `delivery.assigned` e `delivery.unassigned` possuem tom Web Audio, mas retornam `null` na voz — não falam.)*

### 3.2 Sons / Bips ainda sintetizados via Web Audio (`apps/merchant-web/src/app/orders/order-alerts.ts`)

No Painel Web, apenas `order.created` usa arquivo `.wav` (`new_order.wav`). Os demais eventos abaixo mantêm tons sintetizados em `EVENT_SPECIFIC_TONES` (e os perfis `classic_chime`, `bell_double`, etc. permanecem como fallback de `order.created` se `Audio` falhar):

- `courier.arrived_at_store`
- `order.canceled`
- `order.ready`
- `delivery.assigned`
- `delivery.unassigned`
- `integration.degraded`
- `integration.recovered`
- `order.acceptance_delayed`
- `order.preparation_delayed`
- `courier.waiting_pickup_delayed`
- `printing.job_failed`
- `inventory.low_stock`
- `inventory.out_of_stock`
- `inventory.negative_stock`
- `inventory.production_needed`
- `pricing.margin_below_target`
- `pricing.negative_contribution`

*(No Android nativo, todos os eventos com `sound=true` tocam `R.raw.new_order` antes do MP3/TTS; em modo de teste sintético do navegador `VITE_MOBILE_BROWSER_TEST=true`, o mobile mantém o oscillator Web Audio de `880Hz` e `speechSynthesis` para os testes E2E.)*

---

## 4. Como substituir mais eventos no futuro

1. Adicione o arquivo `.mp3` (ou `.wav`) nos 3 diretórios listados na Seção 1 (nomes em `res/raw/` do Android devem usar apenas letras minúsculas, números e `_`).
2. Cadastre o mapeamento do `eventType` em:
   - **Web:** `ALERT_VOICE_ASSETS` / `ALERT_SOUND_ASSETS` em `apps/merchant-web/src/app/orders/order-alerts.ts`
   - **Mobile Web:** `MOBILE_VOICE_AUDIO_FILES` em `apps/merchant-mobile/src/alerts.tsx`
   - **Android Nativo:** `voiceRawResForEvent(...)` em `apps/merchant-mobile/android/app/src/main/java/com/pedehub/gestor/PedeHubSecurePlugin.java`
3. Rode `cap sync android`, testes e builds de `merchant-web` e `merchant-mobile`.

import { z } from 'zod';

export const whatsappConsentVersion = 'order-updates-v1';
export const whatsappEvents = [
  'received', 'accepted', 'preparing', 'ready_for_pickup', 'dispatched',
  'delivered', 'canceled', 'payment_confirmed',
] as const;
export const whatsappEventSchema = z.enum(whatsappEvents);
export type WhatsappEvent = z.infer<typeof whatsappEventSchema>;
export const whatsappPreferencesSchema = z.object({
  enabled: z.boolean(),
  events: z.array(whatsappEventSchema).max(whatsappEvents.length)
    .refine(events => new Set(events).size === events.length),
}).strict();
export type WhatsappPreferences = z.infer<typeof whatsappPreferencesSchema>;
export const defaultWhatsappPreferences: WhatsappPreferences = {
  enabled: false,
  events: ['received', 'accepted', 'ready_for_pickup', 'dispatched', 'delivered', 'canceled'],
};
export const whatsappEventLabels: Record<WhatsappEvent, string> = {
  received: 'Pedido recebido', accepted: 'Pedido confirmado',
  preparing: 'Em preparo', ready_for_pickup: 'Pronto para retirada',
  dispatched: 'Saiu para entrega', delivered: 'Pedido concluído',
  canceled: 'Pedido cancelado', payment_confirmed: 'Pagamento confirmado',
};
export const whatsappConsentSchema = z.literal(whatsappConsentVersion).optional();
export type WhatsappHistoryItem = {
  id: string; orderNumber: number; event: WhatsappEvent;
  state: 'pending' | 'sending' | 'accepted' | 'failed' | 'uncertain' | 'suppressed';
  createdAt: string;
};
export type WhatsappConnectionState = 'unavailable' | 'disconnected' | 'connecting' | 'connected' | 'needs_attention' | 'passkey_required';
export type WhatsappConnectionView = { connection: WhatsappConnectionState; qrDataUrl?: string; pairingCode?: string };
export type WhatsappSettingsView = WhatsappPreferences & {
  activationAvailable: boolean;
  connection: WhatsappConnectionState;
  history: WhatsappHistoryItem[];
};

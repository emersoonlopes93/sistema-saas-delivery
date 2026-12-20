export type PublicOperationalStatus =
  | 'pending'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'dispatched'
  | 'delivered'
  | 'canceled';

export type PublicFulfillmentType = 'delivery' | 'pickup';

export interface PublicOrderStatusHistoryItem {
  status: PublicOperationalStatus;
  previousStatus: PublicOperationalStatus | null;
  timestamp: string;
  reason: string | null;
}

export interface PublicOrderDeliveryInfo {
  driverAssigned: boolean;
  driverDisplayName: string | null;
  assignedAt: string | null;
  zoneName: string | null;
}

export interface PublicOrderTrackingItem {
  product_name: string;
  variant_name: string;
  quantity: number;
  total_cents: number;
  item_kind?: 'simple' | 'combo';
  comboComponents?: Array<{
    productName: string;
    variantName: string;
    modifiers?: Array<{
      optionName: string;
      quantity: number;
    }>;
  }>;
  modifiers?: Array<{
    option_name: string;
    quantity: number;
  }>;
}

export interface PublicOrderTrackingData {
  publicToken: string;
  orderNumber: number;
  fulfillmentType: PublicFulfillmentType;
  subtotalCents?: number;
  deliveryFeeCents?: number;
  totalCents: number;
  paymentMethod: string;
  paymentStatus: string;
  operationalStatus: PublicOperationalStatus;
  createdAt: string;
  updatedAt?: string;
  storeName: string;
  storePhone?: string | null;
  items: PublicOrderTrackingItem[];
  delivery?: PublicOrderDeliveryInfo | null;
  statusHistory?: PublicOrderStatusHistoryItem[];
  deliveryLocation?: {
    latitude: number;
    longitude: number;
    capturedAt: string;
    ageSeconds: number;
    approximate: true;
  } | null;
  deliveryMap?: { store:{latitude:number;longitude:number}|null; destination:{latitude:number;longitude:number}|null } | null;
  etaAvailable?: false;
}

export function isPublicLocationFresh(capturedAt:string, now=Date.now()):boolean {
  const captured=Date.parse(capturedAt);
  return Number.isFinite(captured)&&captured<=now+30000&&now-captured<120000;
}
export function getPublicDeliveryLocationDisplay(data: PublicOrderTrackingData): {
  latitude: number;
  longitude: number;
  ageSeconds: number;
  capturedAt: string;
} | null {
  if (data.fulfillmentType !== 'delivery' || data.operationalStatus !== 'dispatched') {
    return null;
  }
  const loc = data.deliveryLocation;
  if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) {
    return null;
  }
  return {
    latitude: loc.latitude,
    longitude: loc.longitude,
    ageSeconds: Math.max(0, Math.round(loc.ageSeconds || 0)),
    capturedAt: loc.capturedAt,
  };
}

export type TrackingErrorKind = 'not_found' | 'transient';

export function classifyTrackingHttpError(status?: number | null): TrackingErrorKind {
  if (status === 404 || status === 400) {
    return 'not_found';
  }
  return 'transient';
}

export function isTerminalTrackingStatus(status?: string | null): boolean {
  return status === 'delivered' || status === 'canceled';
}

export function shouldPollTracking(params: {
  operationalStatus?: string | null;
  errorKind?: TrackingErrorKind | null;
  isDocumentHidden?: boolean;
}): boolean {
  if (params.errorKind === 'not_found') return false;
  if (isTerminalTrackingStatus(params.operationalStatus)) return false;
  if (params.isDocumentHidden) return false;
  return true;
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  pix: 'PIX',
  card: 'Cartão',
  cash: 'Dinheiro',
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  paid: 'Pago',
  canceled: 'Cancelado',
  refunded: 'Estornado',
};

export function getPublicStatusLabel(
  status: PublicOperationalStatus | string,
  fulfillmentType: PublicFulfillmentType | string,
): string {
  switch (status) {
    case 'pending':
      return 'Pedido recebido';
    case 'accepted':
      return 'Pedido confirmado';
    case 'preparing':
      return 'Em preparo';
    case 'ready':
      return fulfillmentType === 'pickup' ? 'Pronto para retirada' : 'Pronto';
    case 'dispatched':
      return 'Saiu para entrega';
    case 'delivered':
      return 'Pedido concluído';
    case 'canceled':
      return 'Pedido cancelado';
    default:
      return String(status);
  }
}

export function getPublicStatusPresentation(data: PublicOrderTrackingData): {
  label: string;
  headline: string;
  description: string;
  deliveryNote: string | null;
  cancellationReason: string | null;
} {
  const isPickup = data.fulfillmentType === 'pickup';
  const label = getPublicStatusLabel(data.operationalStatus, data.fulfillmentType);
  const driverName = data.delivery?.driverDisplayName || 'Entregador da loja';
  const driverAssigned = Boolean(data.delivery?.driverAssigned);

  const canceledEntry = (data.statusHistory ?? []).find(
    (entry) => entry.status === 'canceled' && entry.reason,
  );
  const cancellationReason = canceledEntry?.reason ?? null;

  let deliveryNote: string | null = null;
  if (!isPickup && data.operationalStatus !== 'canceled') {
    if (data.operationalStatus === 'dispatched') {
      deliveryNote = `Em rota de entrega com ${driverName}. O acompanhamento é atualizado por etapa operacional até a conclusão da entrega.`;
    } else if (data.operationalStatus === 'delivered') {
      deliveryNote = driverAssigned
        ? `Entrega finalizada por ${driverName}.`
        : 'Entrega finalizada no endereço informado.';
    } else if (driverAssigned) {
      deliveryNote = `Entregador vinculado: ${driverName}. Seu pedido já tem entregador definido pela loja.`;
    } else {
      deliveryNote = 'O entregador será vinculado pela loja assim que o pedido estiver pronto para saída.';
    }
  }

  switch (data.operationalStatus) {
    case 'pending':
      return {
        label,
        headline: 'Recebemos seu pedido!',
        description: isPickup
          ? 'Aguardando confirmação da loja para preparo e retirada no balcão.'
          : 'Aguardando confirmação da loja para iniciar o preparo da sua entrega.',
        deliveryNote,
        cancellationReason: null,
      };
    case 'accepted':
      return {
        label,
        headline: 'Pedido confirmado pela loja',
        description: isPickup
          ? 'A loja confirmou seu pedido para retirada na unidade.'
          : 'A loja confirmou seu pedido e em instantes iniciará o preparo.',
        deliveryNote,
        cancellationReason: null,
      };
    case 'preparing':
      return {
        label,
        headline: 'Seu pedido está em preparo',
        description: isPickup
          ? 'Estamos preparando tudo. Avisaremos nesta tela assim que estiver pronto para retirada.'
          : 'A cozinha está preparando seu pedido para envio.',
        deliveryNote,
        cancellationReason: null,
      };
    case 'ready':
      return {
        label,
        headline: isPickup ? 'Pronto para retirada na loja!' : 'Pedido pronto para envio',
        description: isPickup
          ? 'Dirija-se ao balcão da loja e informe o número do seu pedido para retirá-lo.'
          : driverAssigned
            ? `Pedido pronto e atribuído a ${driverName}, aguardando saída para entrega.`
            : 'Seu pedido está pronto e aguarda saída para entrega.',
        deliveryNote,
        cancellationReason: null,
      };
    case 'dispatched':
      return {
        label,
        headline: 'Seu pedido saiu para entrega!',
        description: `Entregador: ${driverName}. Seu pedido está a caminho do endereço informado.`,
        deliveryNote,
        cancellationReason: null,
      };
    case 'delivered':
      return {
        label,
        headline: isPickup ? 'Pedido retirado com sucesso' : 'Pedido entregue com sucesso',
        description: isPickup
          ? 'Retirada concluída na loja. Bom apetite!'
          : 'Sua entrega foi concluída. Bom apetite!',
        deliveryNote,
        cancellationReason: null,
      };
    case 'canceled':
      return {
        label,
        headline: 'Pedido cancelado',
        description: cancellationReason
          ? `Este pedido foi cancelado pela loja. Motivo: ${cancellationReason}`
          : 'Este pedido foi cancelado pela loja.',
        deliveryNote: null,
        cancellationReason,
      };
  }
}

export interface TrackingTimelineStep {
  key: PublicOperationalStatus;
  label: string;
  description: string;
  state: 'completed' | 'current' | 'upcoming' | 'canceled';
  timestamp: string | null;
}

export function buildTrackingTimeline(data: PublicOrderTrackingData): TrackingTimelineStep[] {
  const isPickup = data.fulfillmentType === 'pickup';
  const driverName = data.delivery?.driverDisplayName || 'Entregador da loja';
  const driverAssigned = Boolean(data.delivery?.driverAssigned);

  const stages: Array<{
    key: PublicOperationalStatus;
    label: string;
    description: string;
  }> = isPickup
    ? [
        {
          key: 'pending',
          label: 'Pedido recebido',
          description: 'Pedido registrado na loja',
        },
        {
          key: 'accepted',
          label: 'Pedido confirmado',
          description: 'Confirmado para preparo',
        },
        {
          key: 'preparing',
          label: 'Em preparo',
          description: 'Sendo preparado na cozinha',
        },
        {
          key: 'ready',
          label: 'Pronto para retirada',
          description: 'Disponível para retirada no balcão',
        },
        {
          key: 'delivered',
          label: 'Pedido concluído',
          description: 'Retirado pelo cliente',
        },
      ]
    : [
        {
          key: 'pending',
          label: 'Pedido recebido',
          description: 'Pedido registrado na loja',
        },
        {
          key: 'accepted',
          label: 'Pedido confirmado',
          description: 'Confirmado pela loja',
        },
        {
          key: 'preparing',
          label: 'Em preparo',
          description: 'Sendo preparado na cozinha',
        },
        {
          key: 'ready',
          label: 'Pronto',
          description: driverAssigned
            ? `Pronto · entregador vinculado (${driverName})`
            : 'Pronto para envio',
        },
        {
          key: 'dispatched',
          label: 'Saiu para entrega',
          description: driverAssigned
            ? `Em rota com ${driverName}`
            : 'Em rota para o endereço de entrega',
        },
        {
          key: 'delivered',
          label: 'Pedido concluído',
          description: 'Entregue no endereço informado',
        },
      ];

  const historyMap = new Map<PublicOperationalStatus, string>();
  historyMap.set('pending', data.createdAt);
  for (const item of data.statusHistory ?? []) {
    if (item.status && item.timestamp) {
      historyMap.set(item.status, item.timestamp);
    }
  }

  const currentIdx = stages.findIndex((s) => s.key === data.operationalStatus);

  return stages.map((stage, index) => {
    const timestamp = historyMap.get(stage.key) ?? null;
    if (data.operationalStatus === 'canceled') {
      return {
        ...stage,
        state: timestamp ? 'completed' : 'canceled',
        timestamp,
      };
    }
    if (currentIdx === -1) {
      return { ...stage, state: 'upcoming', timestamp };
    }
    if (index < currentIdx || data.operationalStatus === 'delivered') {
      return { ...stage, state: 'completed', timestamp };
    }
    if (index === currentIdx) {
      return { ...stage, state: 'current', timestamp };
    }
    return { ...stage, state: 'upcoming', timestamp: null };
  });
}


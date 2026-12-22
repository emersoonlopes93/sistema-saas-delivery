export type PublicStoreOperatingState = {
  status: "open" | "closed" | "paused";
  reason: string;
  timezone: string;
  scheduleEnforced: boolean;
  deliveryOutsideHoursPolicy: "reject" | "accept";
  pickupOutsideHoursPolicy: "reject" | "accept";
  version: number;
  manualOverride: "none" | "open" | "closed";
  isPaused: boolean;
};

const HARD_BLOCK_REASONS = new Set([
  "manual_closed",
  "manual_pause",
  "exception_closed",
  "scheduled_break",
  "schedule_not_configured",
]);

export function describeStoreOperatingState(
  operating: Pick<
    PublicStoreOperatingState,
    | "status"
    | "reason"
    | "deliveryOutsideHoursPolicy"
    | "pickupOutsideHoursPolicy"
  >,
): {
  badgeLabel: "Aberta" | "Fechada" | "Em pausa";
  reasonText: string;
} {
  const badgeLabel =
    operating.status === "open"
      ? "Aberta"
      : operating.status === "paused"
        ? "Em pausa"
        : "Fechada";

  const reasonMap: Record<string, string> = {
    manual_closed: "A loja foi fechada manualmente no momento.",
    manual_pause: "A loja está em pausa temporária no momento.",
    exception_closed:
      "A loja está fechada hoje por horário especial ou feriado.",
    scheduled_break: "A loja está em intervalo programado no momento.",
    schedule_not_configured: "Horário de funcionamento não configurado.",
    manual_open: "Loja aberta manualmente no momento.",
    schedule_not_enforced: "Atendendo normalmente.",
    exception: "Aberta em horário especial.",
    weekly: "Dentro do horário de funcionamento.",
    schedule: "Dentro do horário de funcionamento.",
  };

  let reasonText = reasonMap[operating.reason];
  if (!reasonText) {
    if (operating.status === "open") {
      reasonText = "Atendendo normalmente.";
    } else if (operating.status === "paused") {
      reasonText = "A loja está em pausa temporária no momento.";
    } else {
      const acceptsDelivery = operating.deliveryOutsideHoursPolicy === "accept";
      const acceptsPickup = operating.pickupOutsideHoursPolicy === "accept";
      if (acceptsDelivery && acceptsPickup) {
        reasonText =
          "Fora do horário regular, mas aceitando pedidos para entrega e retirada.";
      } else if (acceptsDelivery) {
        reasonText = "Fora do horário regular (entrega continua disponível).";
      } else if (acceptsPickup) {
        reasonText =
          "Fora do horário regular (retirada na loja continua disponível).";
      } else {
        reasonText = "Fora do horário de funcionamento no momento.";
      }
    }
  }

  return { badgeLabel, reasonText };
}

export function evaluateStorefrontCheckoutAvailability(
  operating: PublicStoreOperatingState | null | undefined,
  fulfillmentType: "delivery" | "pickup",
): {
  state: "unknown" | "open" | "blocked" | "outside_hours_accepted";
  canConfirm: boolean;
  badgeLabel: "Aberta" | "Fechada" | "Em pausa" | "Indisponível";
  reasonText: string;
} {
  if (!operating) {
    return {
      state: "unknown",
      canConfirm: false,
      badgeLabel: "Indisponível",
      reasonText:
        "Não foi possível confirmar a disponibilidade da loja no momento.",
    };
  }

  const described = describeStoreOperatingState(operating);
  if (operating.status === "open") {
    return {
      state: "open",
      canConfirm: true,
      badgeLabel: described.badgeLabel,
      reasonText: described.reasonText,
    };
  }

  if (HARD_BLOCK_REASONS.has(operating.reason)) {
    return {
      state: "blocked",
      canConfirm: false,
      badgeLabel: described.badgeLabel,
      reasonText: described.reasonText,
    };
  }

  const policy =
    fulfillmentType === "delivery"
      ? operating.deliveryOutsideHoursPolicy
      : operating.pickupOutsideHoursPolicy;

  if (policy === "accept") {
    return {
      state: "outside_hours_accepted",
      canConfirm: true,
      badgeLabel: described.badgeLabel,
      reasonText:
        fulfillmentType === "delivery"
          ? "Fora do horário regular, mas a loja aceita pedidos para entrega no momento."
          : "Fora do horário regular, mas a loja aceita pedidos para retirada no momento.",
    };
  }

  return {
    state: "blocked",
    canConfirm: false,
    badgeLabel: described.badgeLabel,
    reasonText: described.reasonText,
  };
}

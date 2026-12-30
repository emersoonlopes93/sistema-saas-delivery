import {
  PAPER_WIDTH_DEFAULT_COLUMNS,
  type PrintDestination,
  type PrintDocumentType,
  type PrinterPaperWidth,
} from './printing.js';

export const ESC = 0x1b;
export const GS = 0x1d;
export const DLE = 0x10;
export const EOT = 0x04;
export const LF = 0x0a;

export const ESC_POS_COMMANDS = {
  INIT: [ESC, 0x40] as const,
  ALIGN_LEFT: [ESC, 0x61, 0x00] as const,
  ALIGN_CENTER: [ESC, 0x61, 0x01] as const,
  ALIGN_RIGHT: [ESC, 0x61, 0x02] as const,
  BOLD_ON: [ESC, 0x45, 0x01] as const,
  BOLD_OFF: [ESC, 0x45, 0x00] as const,
  SIZE_NORMAL: [GS, 0x21, 0x00] as const,
  SIZE_DOUBLE: [GS, 0x21, 0x11] as const,
  SIZE_DOUBLE_HEIGHT: [GS, 0x21, 0x01] as const,
  CUT_PARTIAL: [GS, 0x56, 0x42, 0x00] as const,
  BEEP: [ESC, 0x42, 0x02, 0x02] as const,
  STATUS_REALTIME_ONLINE: [DLE, EOT, 0x01] as const,
} as const;

export type PrintableOrderModifier = {
  groupName: string;
  optionName: string;
  quantity: number;
  unitPriceCents?: number;
};

export type PrintableOrderComboComponent = {
  groupName: string;
  productName: string;
  variantName?: string | null;
  pizzaFlavors?: string[];
  modifiers?: Array<{ optionName: string; quantity: number }>;
};

export type PrintableOrderItem = {
  productName: string;
  variantName?: string | null;
  quantity: number;
  unitPriceCents: number;
  totalPriceCents: number;
  notes?: string | null;
  modifiers?: PrintableOrderModifier[];
  itemKind?: 'simple' | 'combo' | 'pizza';
  comboComponents?: PrintableOrderComboComponent[];
};

export type PrintableOrderPayload = {
  storeName: string;
  orderNumber: number;
  externalDisplayId?: string | null;
  source: string;
  fulfillmentType: 'delivery' | 'pickup';
  customerName: string;
  customerPhone?: string | null;
  deliveryAddressLine?: string | null;
  deliveryZoneName?: string | null;
  notes?: string | null;
  paymentMethod: string;
  paymentStatus: string;
  collectionResponsibility?: string | null;
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  totalCents: number;
  changeForCents?: number | null;
  createdAtIso: string;
  items: PrintableOrderItem[];
};

export type PrintableCashClosurePayload = {
  storeName: string;
  sessionId: string;
  openedAtIso: string;
  closedAtIso?: string | null;
  openingBalanceCents: number;
  closingBalanceCents?: number | null;
  expectedBalanceCents?: number | null;
  differenceCents?: number | null;
  differenceReason?: string | null;
  cashSalesCents?: number;
  depositsCents?: number;
  withdrawalsCents?: number;
  notes?: string | null;
};

export type RenderPrintTemplateOptions = {
  documentType: PrintDocumentType;
  destination: PrintDestination;
  paperWidth: PrinterPaperWidth;
  charactersPerLine?: number;
  cutPaper?: boolean;
  beepOnPrint?: boolean;
  copies?: number;
  isReprint?: boolean;
  reprintSequence?: number;
  editRevision?: number | null;
  editSummaryLines?: string[] | null;
  templateHeader?: string | null;
  templateFooter?: string | null;
  order?: PrintableOrderPayload;
  cashClosure?: PrintableCashClosurePayload;
};

export type RenderedPrintDocument = {
  renderedText: string;
  escposBytes: Uint8Array;
  escposBase64: string;
  columns: number;
  copies: number;
};

/**
 * Normaliza texto UTF-8 para saída ASCII segura em impressoras térmicas ESC/POS
 * sem depender de codepages proprietários entre fabricantes.
 */
export function normalizeEscPosText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function formatBRL(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const reais = Math.floor(abs / 100);
  const dec = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}R$ ${reais},${dec}`;
}

function formatDateTimePtBr(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function wrapLine(text: string, width: number, indent = ''): string[] {
  const clean = normalizeEscPosText(text).replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const effectiveWidth = Math.max(8, width - indent.length);
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > effectiveWidth) {
      if (current) {
        lines.push(`${indent}${current}`);
        current = '';
      }
      for (let i = 0; i < word.length; i += effectiveWidth) {
        lines.push(`${indent}${word.slice(i, i + effectiveWidth)}`);
      }
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= effectiveWidth) {
      current = candidate;
    } else {
      lines.push(`${indent}${current}`);
      current = word;
    }
  }
  if (current) lines.push(`${indent}${current}`);
  return lines;
}

function formatTwoColumnLine(left: string, right: string, width: number): string[] {
  const cleanLeft = normalizeEscPosText(left).trim();
  const cleanRight = normalizeEscPosText(right).trim();
  if (cleanLeft.length + cleanRight.length + 1 <= width) {
    const spaces = ' '.repeat(width - cleanLeft.length - cleanRight.length);
    return [`${cleanLeft}${spaces}${cleanRight}`];
  }
  const wrapped = wrapLine(cleanLeft, width);
  if (wrapped.length === 0) return [cleanRight.padStart(width, ' ')];
  const last = wrapped[wrapped.length - 1] ?? '';
  if (last.length + cleanRight.length + 1 <= width) {
    wrapped[wrapped.length - 1] = `${last}${' '.repeat(width - last.length - cleanRight.length)}${cleanRight}`;
    return wrapped;
  }
  return [...wrapped, cleanRight.padStart(width, ' ')];
}

function centerText(text: string, width: number): string {
  const clean = normalizeEscPosText(text).trim().slice(0, width);
  const pad = Math.max(0, Math.floor((width - clean.length) / 2));
  return `${' '.repeat(pad)}${clean}`;
}

function paymentMethodLabel(method: string): string {
  const map: Record<string, string> = {
    pix: 'Pix',
    cash: 'Dinheiro',
    card_on_delivery: 'Cartao na entrega',
    credit_card: 'Credito',
    debit_card: 'Debito',
    voucher: 'Vale',
  };
  return map[method] ?? method.toUpperCase();
}

function sourceLabel(source: string): string {
  const map: Record<string, string> = {
    storefront: 'Cardapio Online',
    pos: 'PDV Balcao',
    '99food': '99Food',
    ifood: 'iFood',
  };
  return map[source] ?? source.toUpperCase();
}

type StyledSegment = {
  text: string;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  doubleSize?: boolean;
};

function buildDocumentSegments(options: RenderPrintTemplateOptions): {
  segments: StyledSegment[];
  columns: number;
} {
  const columns =
    options.charactersPerLine && options.charactersPerLine >= 24 && options.charactersPerLine <= 64
      ? options.charactersPerLine
      : PAPER_WIDTH_DEFAULT_COLUMNS[options.paperWidth];
  const sep = '-'.repeat(columns);
  const eqSep = '='.repeat(columns);
  const segments: StyledSegment[] = [];

  const pushLines = (
    lines: string[],
    style: Omit<StyledSegment, 'text'> = {},
  ) => {
    for (const line of lines) {
      segments.push({ text: line, ...style });
    }
  };

  const isReprint = Boolean(options.isReprint);
  const reprintNumber = Math.max(1, options.reprintSequence ?? 1);

  const editRev = options.editRevision && options.editRevision > 0 ? Math.trunc(options.editRevision) : null;
  if (editRev) {
    pushLines([`*** PEDIDO ALTERADO (REV #${editRev}) ***`], { align: 'center', bold: true });
    if (options.editSummaryLines && options.editSummaryLines.length > 0) {
      for (const sLine of options.editSummaryLines.slice(0, 8)) {
        pushLines(wrapLine(normalizeEscPosText(sLine), columns));
      }
      pushLines([sep]);
    }
  } else if (isReprint) {
    pushLines(
      [
        `*** REIMPRESSAO / 2a VIA (#${reprintNumber}) ***`,
      ],
      { align: 'center', bold: true },
    );
  }

  if (options.documentType === 'cash_closure') {
    const cash = options.cashClosure;
    if (!cash) {
      throw new Error('Dados da sessão de caixa são obrigatórios para template cash_closure');
    }

    pushLines([normalizeEscPosText(cash.storeName)], { align: 'center', bold: true });
    pushLines(['DOCUMENTO NAO FISCAL', 'FECHAMENTO DE CAIXA'], { align: 'center', bold: true });
    if (options.templateHeader) {
      pushLines(wrapLine(options.templateHeader, columns), { align: 'center' });
    }
    pushLines([eqSep]);
    pushLines([
      `Sessao: ${cash.sessionId.slice(0, 8)}`,
      `Abertura: ${formatDateTimePtBr(cash.openedAtIso)}`,
      `Fechamento: ${cash.closedAtIso ? formatDateTimePtBr(cash.closedAtIso) : 'Em aberto'}`,
      sep,
      ...formatTwoColumnLine('Saldo inicial:', formatBRL(cash.openingBalanceCents), columns),
      ...formatTwoColumnLine('Vendas dinheiro:', formatBRL(cash.cashSalesCents ?? 0), columns),
      ...formatTwoColumnLine('Suprimentos:', formatBRL(cash.depositsCents ?? 0), columns),
      ...formatTwoColumnLine('Sangrias:', formatBRL(-(cash.withdrawalsCents ?? 0)), columns),
      sep,
      ...formatTwoColumnLine(
        'Saldo esperado:',
        cash.expectedBalanceCents != null ? formatBRL(cash.expectedBalanceCents) : '-',
        columns,
      ),
      ...formatTwoColumnLine(
        'Saldo contado:',
        cash.closingBalanceCents != null ? formatBRL(cash.closingBalanceCents) : '-',
        columns,
      ),
      ...formatTwoColumnLine(
        'Diferenca:',
        cash.differenceCents != null ? formatBRL(cash.differenceCents) : '-',
        columns,
      ),
    ]);
    if (cash.differenceReason) {
      pushLines(wrapLine(`Motivo dif.: ${cash.differenceReason}`, columns));
    }
    if (cash.notes) {
      pushLines(wrapLine(`Obs.: ${cash.notes}`, columns));
    }
    pushLines([eqSep]);
    pushLines(['SEM VALOR FISCAL'], { align: 'center', bold: true });
    if (options.templateFooter) {
      pushLines(wrapLine(options.templateFooter, columns), { align: 'center' });
    }
    if (isReprint) {
      pushLines([`*** 2a VIA REIMPRESSA (#${reprintNumber}) ***`], { align: 'center', bold: true });
    }
    return { segments, columns };
  }

  const order = options.order;
  if (!order) {
    throw new Error('Dados do pedido são obrigatórios para este tipo de documento');
  }

  const headerTitle =
    options.documentType === 'kitchen_ticket'
      ? '=== COMANDA COZINHA ==='
      : options.documentType === 'order_summary'
        ? '=== EXPEDICAO / ENTREGA ==='
        : 'COMPROVANTE NAO FISCAL';

  pushLines([normalizeEscPosText(order.storeName)], { align: 'center', bold: true });
  pushLines([headerTitle], { align: 'center', bold: true });
  if (options.templateHeader) {
    pushLines(wrapLine(options.templateHeader, columns), { align: 'center' });
  }
  pushLines([eqSep]);

  const displayOrderRef = order.externalDisplayId
    ? `PEDIDO #${order.orderNumber} (${normalizeEscPosText(order.externalDisplayId)})`
    : `PEDIDO #${order.orderNumber}`;
  pushLines([displayOrderRef], { align: 'center', bold: true, doubleSize: true });

  pushLines([
    `${sourceLabel(order.source)} | ${order.fulfillmentType === 'delivery' ? 'ENTREGA' : 'RETIRADA'}`,
    `Data: ${formatDateTimePtBr(order.createdAtIso)}`,
    ...wrapLine(`Cliente: ${order.customerName}`, columns),
  ]);

  if (options.documentType !== 'kitchen_ticket' && order.customerPhone) {
    pushLines(wrapLine(`Tel.: ${order.customerPhone}`, columns));
  }
  if (options.documentType !== 'kitchen_ticket' && order.fulfillmentType === 'delivery') {
    if (order.deliveryZoneName) {
      pushLines(wrapLine(`Zona: ${order.deliveryZoneName}`, columns));
    }
    if (order.deliveryAddressLine) {
      pushLines(wrapLine(`End.: ${order.deliveryAddressLine}`, columns));
    }
  }

  if (order.notes) {
    pushLines([sep]);
    pushLines(wrapLine(`OBS PEDIDO: ${order.notes}`, columns), { bold: true });
  }

  pushLines([eqSep]);
  pushLines(['ITENS DO PEDIDO'], { bold: true });
  pushLines([sep]);

  for (const item of order.items) {
    const title = item.variantName
      ? `${item.quantity}x ${item.productName} (${item.variantName})`
      : `${item.quantity}x ${item.productName}`;

    if (options.documentType === 'kitchen_ticket') {
      pushLines(wrapLine(title, columns), { bold: true });
    } else {
      pushLines(formatTwoColumnLine(title, formatBRL(item.totalPriceCents), columns), { bold: true });
    }

    for (const mod of item.modifiers ?? []) {
      const modText = `+ ${mod.quantity > 1 ? `${mod.quantity}x ` : ''}${mod.optionName}`;
      pushLines(wrapLine(modText, columns, '  '));
    }

    for (const comp of item.comboComponents ?? []) {
      const compTitle = comp.variantName
        ? `- ${comp.productName} (${comp.variantName})`
        : `- ${comp.productName}`;
      pushLines(wrapLine(compTitle, columns, '  '));
      for (const fl of comp.pizzaFlavors ?? []) {
        pushLines(wrapLine(`* ${fl}`, columns, '    '));
      }
      for (const mod of comp.modifiers ?? []) {
        const modText = `+ ${mod.quantity > 1 ? `${mod.quantity}x ` : ''}${mod.optionName}`;
        pushLines(wrapLine(modText, columns, '    '));
      }
    }

    if (item.notes) {
      pushLines(wrapLine(`Obs: ${item.notes}`, columns, '  '));
    }
  }

  if (options.documentType !== 'kitchen_ticket') {
    pushLines([sep]);
    pushLines([
      ...formatTwoColumnLine('Subtotal:', formatBRL(order.subtotalCents), columns),
      ...(order.deliveryFeeCents > 0
        ? formatTwoColumnLine('Taxa entrega:', formatBRL(order.deliveryFeeCents), columns)
        : []),
      ...(order.discountCents > 0
        ? formatTwoColumnLine('Desconto:', formatBRL(-order.discountCents), columns)
        : []),
    ]);
    pushLines(formatTwoColumnLine('TOTAL:', formatBRL(order.totalCents), columns), { bold: true });
    pushLines([sep]);

    const paymentLine =
      order.collectionResponsibility === 'marketplace'
        ? `Pagamento: ${paymentMethodLabel(order.paymentMethod)} (Marketplace)`
        : `Pagamento: ${paymentMethodLabel(order.paymentMethod)} (${order.paymentStatus === 'paid' ? 'PAGO' : 'A COBRAR'})`;
    pushLines(wrapLine(paymentLine, columns));

    if (order.paymentMethod === 'cash' && order.changeForCents && order.changeForCents > order.totalCents) {
      pushLines([
        ...formatTwoColumnLine('Troco p/:', formatBRL(order.changeForCents), columns),
        ...formatTwoColumnLine('Troco:', formatBRL(order.changeForCents - order.totalCents), columns),
      ]);
    }
  }

  pushLines([eqSep]);
  if (options.documentType !== 'kitchen_ticket') {
    pushLines(['DOCUMENTO NAO FISCAL - SEM VALOR FISCAL'], { align: 'center', bold: true });
  } else {
    pushLines(['VIA DE PRODUCAO / COZINHA'], { align: 'center', bold: true });
  }
  if (options.templateFooter) {
    pushLines(wrapLine(options.templateFooter, columns), { align: 'center' });
  }
  if (isReprint) {
    pushLines([`*** REIMPRESSAO / 2a VIA (#${reprintNumber}) ***`], { align: 'center', bold: true });
  }

  return { segments, columns };
}

/**
 * Gera representação legível em texto puro e payload binário ESC/POS completo
 * (incluindo formatação 58mm/80mm, negrito, alinhamento, destaque, beep e corte parcial).
 */
export function renderEscPosDocument(options: RenderPrintTemplateOptions): RenderedPrintDocument {
  const { segments, columns } = buildDocumentSegments(options);
  const copies = Math.min(5, Math.max(1, Math.trunc(options.copies ?? 1)));
  const cutPaper = options.cutPaper !== false;
  const beepOnPrint = Boolean(options.beepOnPrint);

  const textLines: string[] = [];
  for (const seg of segments) {
    textLines.push(seg.align === 'center' ? centerText(seg.text, columns) : normalizeEscPosText(seg.text));
  }
  const singleText = textLines.join('\n');
  const renderedText =
    copies > 1
      ? Array.from({ length: copies }, (_, idx) => `${singleText}\n[Copia ${idx + 1}/${copies}]`).join(
          `\n${'-'.repeat(columns)}\n`,
        )
      : singleText;

  const bytes: number[] = [];
  const pushBytes = (seq: readonly number[]) => {
    for (const b of seq) bytes.push(b);
  };
  const pushAsciiLine = (line: string) => {
    const clean = normalizeEscPosText(line);
    for (let i = 0; i < clean.length; i += 1) {
      bytes.push(clean.charCodeAt(i) & 0x7f);
    }
    bytes.push(LF);
  };

  for (let copy = 0; copy < copies; copy += 1) {
    pushBytes(ESC_POS_COMMANDS.INIT);
    if (beepOnPrint && copy === 0) {
      pushBytes(ESC_POS_COMMANDS.BEEP);
    }

    for (const seg of segments) {
      if (seg.align === 'center') pushBytes(ESC_POS_COMMANDS.ALIGN_CENTER);
      else if (seg.align === 'right') pushBytes(ESC_POS_COMMANDS.ALIGN_RIGHT);
      else pushBytes(ESC_POS_COMMANDS.ALIGN_LEFT);

      pushBytes(seg.bold ? ESC_POS_COMMANDS.BOLD_ON : ESC_POS_COMMANDS.BOLD_OFF);
      pushBytes(seg.doubleSize ? ESC_POS_COMMANDS.SIZE_DOUBLE : ESC_POS_COMMANDS.SIZE_NORMAL);

      pushAsciiLine(seg.text);
    }

    pushBytes(ESC_POS_COMMANDS.SIZE_NORMAL);
    pushBytes(ESC_POS_COMMANDS.BOLD_OFF);
    pushBytes(ESC_POS_COMMANDS.ALIGN_LEFT);
    pushBytes([ESC, 0x64, 0x04]); // Avanca 4 linhas antes do corte

    if (cutPaper) {
      pushBytes(ESC_POS_COMMANDS.CUT_PARTIAL);
    }
  }

  const escposBytes = new Uint8Array(bytes);
  const escposBase64 = Buffer.from(escposBytes).toString('base64');

  return {
    renderedText,
    escposBytes,
    escposBase64,
    columns,
    copies,
  };
}

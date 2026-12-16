import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ESC_POS_COMMANDS,
  renderEscPosDocument,
  validatePrinterConnectionTarget,
  type PrintableOrderPayload,
} from './index.js';

const sampleOrder: PrintableOrderPayload = {
  storeName: 'Pizzaria Central PedeHub',
  orderNumber: 142,
  source: 'pos',
  fulfillmentType: 'delivery',
  customerName: 'João da Silva',
  customerPhone: '(11) 98888-1234',
  deliveryAddressLine: 'Rua das Flores, 123 - Apto 45, Centro',
  deliveryZoneName: 'Centro',
  notes: 'Sem cebola na pizza e campainha quebrada',
  paymentMethod: 'cash',
  paymentStatus: 'pending',
  subtotalCents: 6500,
  deliveryFeeCents: 700,
  discountCents: 500,
  totalCents: 6700,
  changeForCents: 10000,
  createdAtIso: '2026-11-22T01:00:00Z',
  items: [
    {
      productName: 'Pizza Calabresa Especial Grande',
      variantName: '8 Fatias',
      quantity: 1,
      unitPriceCents: 5500,
      totalPriceCents: 6500,
      notes: 'Bem assada',
      modifiers: [{ groupName: 'Borda', optionName: 'Catupiry Original', quantity: 1 }],
    },
  ],
};

test('ESC/POS renders 58mm kitchen ticket wrapping cleanly at 32 columns and excluding totals', () => {
  const rendered = renderEscPosDocument({
    documentType: 'kitchen_ticket',
    destination: 'kitchen',
    paperWidth: '58mm',
    cutPaper: true,
    beepOnPrint: true,
    order: sampleOrder,
  });

  assert.equal(rendered.columns, 32);
  for (const line of rendered.renderedText.split('\n')) {
    assert.ok(line.length <= 32, `Line exceeded 32 chars: "${line}"`);
  }
  assert.match(rendered.renderedText, /COMANDA COZINHA/);
  assert.match(rendered.renderedText, /PEDIDO #142/);
  assert.match(rendered.renderedText, /Catupiry Original/);
  assert.doesNotMatch(rendered.renderedText, /R\$ 67,00/);

  // Verify ESC @ initialization, ESC B beep and GS V partial cut opcodes
  assert.equal(rendered.escposBytes[0], ESC_POS_COMMANDS.INIT[0]);
  assert.equal(rendered.escposBytes[1], ESC_POS_COMMANDS.INIT[1]);
  const bytesArr = Array.from(rendered.escposBytes);
  assert.ok(bytesArr.slice(-4).every((b, idx) => b === ESC_POS_COMMANDS.CUT_PARTIAL[idx]));
});

test('ESC/POS renders 80mm non-fiscal counter receipt with reprint watermark and copies', () => {
  const rendered = renderEscPosDocument({
    documentType: 'counter_receipt',
    destination: 'counter',
    paperWidth: '80mm',
    copies: 2,
    isReprint: true,
    reprintSequence: 2,
    cutPaper: false,
    templateHeader: 'Obrigado pela preferencia!',
    templateFooter: 'Volte sempre!',
    order: sampleOrder,
  });

  assert.equal(rendered.columns, 48);
  assert.equal(rendered.copies, 2);
  assert.match(rendered.renderedText, /REIMPRESSAO \/ 2a VIA \(#2\)/);
  assert.match(rendered.renderedText, /DOCUMENTO NAO FISCAL - SEM VALOR FISCAL/);
  assert.match(rendered.renderedText, /TOTAL:\s+R\$ 67,00/);
  assert.match(rendered.renderedText, /Troco:\s+R\$ 33,00/);
  assert.match(rendered.renderedText, /\[Copia 2\/2\]/);
});

test('Printer connection target validation rejects unsafe shell characters and invalid TCP endpoints', () => {
  assert.equal(validatePrinterConnectionTarget('tcp_raw', '192.168.0.50:9100').valid, true);
  assert.equal(validatePrinterConnectionTarget('tcp_raw', '192.168.0.50').valid, false);
  assert.equal(validatePrinterConnectionTarget('tcp_raw', '192.168.0.50:99999').valid, false);
  assert.equal(validatePrinterConnectionTarget('windows_spooler', 'ELGIN_I9 (Cozinha)').valid, true);
  assert.equal(validatePrinterConnectionTarget('windows_spooler', 'PRN1; calc.exe').valid, false);
  assert.equal(validatePrinterConnectionTarget('windows_spooler', 'PRN1 | whoami').valid, false);

  // Bluetooth Classic MAC validation & normalization
  const btColon = validatePrinterConnectionTarget('bluetooth_classic', 'aa:bb:cc:dd:ee:ff');
  assert.equal(btColon.valid, true);
  assert.equal(btColon.normalized, 'AA:BB:CC:DD:EE:FF');

  const btDash = validatePrinterConnectionTarget('bluetooth_classic', '11-22-33-44-55-66');
  assert.equal(btDash.valid, true);
  assert.equal(btDash.normalized, '11:22:33:44:55:66');

  const btCompact = validatePrinterConnectionTarget('bluetooth_classic', 'a1b2c3d4e5f6');
  assert.equal(btCompact.valid, true);
  assert.equal(btCompact.normalized, 'A1:B2:C3:D4:E5:F6');

  assert.equal(validatePrinterConnectionTarget('bluetooth_classic', '00:00:00:00:00:00').valid, false);
  assert.equal(validatePrinterConnectionTarget('bluetooth_classic', 'FF:FF:FF:FF:FF:FF').valid, false);
  assert.equal(validatePrinterConnectionTarget('bluetooth_classic', '192.168.0.50:9100').valid, false);
  assert.equal(validatePrinterConnectionTarget('bluetooth_classic', 'AA:BB:CC:DD:EE:GG').valid, false);
});

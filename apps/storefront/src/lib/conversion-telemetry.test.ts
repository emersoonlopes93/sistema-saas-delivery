import assert from 'node:assert/strict';
import test from 'node:test';
import {
  flushConversionTelemetry,
  generatePseudonymousHex,
  getCheckoutConversionContext,
  resolveAttributionState,
  resolveSessionState,
  trackConversionEvent,
} from './conversion-telemetry.ts';

test('pseudonymous telemetry generates hex IDs without PII and enforces 30m session + 24h attribution TTL', () => {
  const hex = generatePseudonymousHex(16);
  assert.ok(hex);
  assert.match(hex, /^[a-f0-9]{32}$/);

  const t0 = 1_700_000_000_000;
  const s1 = resolveSessionState(null, t0, () => 'a'.repeat(32));
  assert.ok(s1);
  assert.equal(s1.id, 'a'.repeat(32));

  // Dentro dos 30 minutos mantém a sessão e renova última atividade
  const s2 = resolveSessionState(s1, t0 + 20 * 60_000, () => 'b'.repeat(32));
  assert.ok(s2);
  assert.equal(s2.id, s1.id);
  assert.equal(s2.lastActivityAt, t0 + 20 * 60_000);

  // Após 30 minutos de inatividade abre nova sessão
  const s3 = resolveSessionState(s2, s2.lastActivityAt + 31 * 60_000, () => 'c'.repeat(32));
  assert.ok(s3);
  assert.equal(s3.id, 'c'.repeat(32));

  // Sem gerador criptográfico seguro a telemetria é desativada em vez de usar fallback previsível
  assert.equal(resolveSessionState(null, t0, () => null), null);
  assert.equal(resolveAttributionState(null, t0, true, () => null), null);

  // Token last-touch de 24h
  const a1 = resolveAttributionState(null, t0, true, () => 'd'.repeat(32));
  assert.ok(a1);
  assert.equal(a1.token, 'd'.repeat(32));
  const aValid = resolveAttributionState(a1, t0 + 23 * 3600_000, false);
  assert.equal(aValid?.token, 'd'.repeat(32));
  const aExpired = resolveAttributionState(a1, t0 + 25 * 3600_000, false);
  assert.equal(aExpired, null);
});

test('telemetry tracking swallows network errors and never blocks checkout context', async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('network down');
  };
  try {
    trackConversionEvent('http://localhost:3001/api/public/menu/t/s', 't', 's', {
      eventKey: 'accept-test-1234',
      eventType: 'recommendation_accept',
      placement: 'cart',
      sourceKind: 'manual_rule',
      productId: '55555555-5555-4555-8555-555555555551',
    });
    await flushConversionTelemetry();
    const ctx = getCheckoutConversionContext('t', 's');
    assert.ok(ctx?.sessionHash);
    assert.ok(ctx?.attributionToken);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('checkout flush waits for an already in-flight accept and tolerates HTTP errors', async () => {
  const previous = globalThis.fetch;
  let complete!: (response: Response) => void;
  globalThis.fetch = () => new Promise<Response>((resolve) => { complete = resolve; });
  try {
    trackConversionEvent('/test', 'flight', 'store', {
      eventKey: 'accept-in-flight-123', eventType: 'recommendation_accept',
      placement: 'cart', sourceKind: 'co_purchase',
    });
    let finished = false;
    const waiting = flushConversionTelemetry().then(() => { finished = true; });
    await Promise.resolve();
    assert.equal(finished, false);
    complete(new Response(null, { status: 503 }));
    await waiting;
    assert.equal(finished, true);
  } finally {
    globalThis.fetch = previous;
  }
});

test('checkout flush stops waiting when telemetry does not respond', async () => {
  const previous = globalThis.fetch;
  let complete!: (response: Response) => void;
  globalThis.fetch = () => new Promise<Response>((resolve) => { complete = resolve; });
  try {
    trackConversionEvent('/timeout', 'timeout', 'store', {
      eventKey: 'accept-timeout-123', eventType: 'recommendation_accept',
      placement: 'cart', sourceKind: 'co_purchase',
    });
    const start = Date.now();
    await flushConversionTelemetry();
    assert.ok(Date.now() - start < 3000);
    complete(new Response(null, { status: 200 }));
  } finally {
    globalThis.fetch = previous;
  }
});

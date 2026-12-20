import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTrackingTimeline,
  classifyTrackingHttpError,
  getPublicStatusLabel,
  getPublicStatusPresentation,
  isTerminalTrackingStatus,
  isPublicLocationFresh,
  shouldPollTracking,
} from '../src/app/order/[token]/tracking-model.ts';

test('classifyTrackingHttpError differentiates 404/400 from transient network/5xx errors', () => {
  assert.equal(classifyTrackingHttpError(404), 'not_found');
  assert.equal(classifyTrackingHttpError(400), 'not_found');
  assert.equal(classifyTrackingHttpError(500), 'transient');
  assert.equal(classifyTrackingHttpError(503), 'transient');
  assert.equal(classifyTrackingHttpError(429), 'transient');
  assert.equal(classifyTrackingHttpError(null), 'transient');
  assert.equal(classifyTrackingHttpError(undefined), 'transient');
});

test('shouldPollTracking stops on terminal statuses, 404 errors, or hidden document', () => {
  assert.equal(isTerminalTrackingStatus('pending'), false);
  assert.equal(isTerminalTrackingStatus('dispatched'), false);
  assert.equal(isTerminalTrackingStatus('delivered'), true);
  assert.equal(isTerminalTrackingStatus('canceled'), true);

  assert.equal(
    shouldPollTracking({ operationalStatus: 'preparing', errorKind: null, isDocumentHidden: false }),
    true,
  );
  assert.equal(
    shouldPollTracking({ operationalStatus: 'delivered', errorKind: null, isDocumentHidden: false }),
    false,
  );
  assert.equal(
    shouldPollTracking({ operationalStatus: 'canceled', errorKind: null, isDocumentHidden: false }),
    false,
  );
  assert.equal(
    shouldPollTracking({ operationalStatus: 'preparing', errorKind: 'not_found', isDocumentHidden: false }),
    false,
  );
  assert.equal(
    shouldPollTracking({ operationalStatus: 'preparing', errorKind: 'transient', isDocumentHidden: false }),
    true,
  );
  assert.equal(
    shouldPollTracking({ operationalStatus: 'preparing', errorKind: null, isDocumentHidden: true }),
    false,
  );
});

test('buildTrackingTimeline and getPublicStatusPresentation handle delivery, pickup, driver assignment and cancellation', () => {
  const deliveryOrder = {
    publicToken: '80000000-0000-4000-8000-000000000001',
    orderNumber: 101,
    fulfillmentType: 'delivery',
    totalCents: 3500,
    paymentMethod: 'pix',
    paymentStatus: 'pending',
    operationalStatus: 'ready',
    createdAt: '2026-11-12T10:00:00.000Z',
    storeName: 'Loja Centro',
    items: [{ product_name: 'Pizza', variant_name: 'Média', quantity: 1, total_cents: 3500 }],
    delivery: {
      driverAssigned: true,
      driverDisplayName: 'Carlos',
      assignedAt: '2026-11-12T10:15:00.000Z',
      zoneName: 'Centro',
    },
    statusHistory: [
      { status: 'pending', previousStatus: null, timestamp: '2026-11-12T10:00:00.000Z', reason: null },
      { status: 'accepted', previousStatus: 'pending', timestamp: '2026-11-12T10:02:00.000Z', reason: null },
      { status: 'preparing', previousStatus: 'accepted', timestamp: '2026-11-12T10:05:00.000Z', reason: null },
      { status: 'ready', previousStatus: 'preparing', timestamp: '2026-11-12T10:14:00.000Z', reason: null },
    ],
  };

  const deliveryTimeline = buildTrackingTimeline(deliveryOrder);
  assert.equal(deliveryTimeline.length, 6);
  assert.deepEqual(
    deliveryTimeline.map((s) => [s.key, s.state]),
    [
      ['pending', 'completed'],
      ['accepted', 'completed'],
      ['preparing', 'completed'],
      ['ready', 'current'],
      ['dispatched', 'upcoming'],
      ['delivered', 'upcoming'],
    ],
  );
  const readyStep = deliveryTimeline.find((s) => s.key === 'ready');
  assert.equal(readyStep?.description.includes('Carlos'), true);

  const deliveryPres = getPublicStatusPresentation(deliveryOrder);
  assert.equal(deliveryPres.label, 'Pronto');
  assert.equal(deliveryPres.deliveryNote?.includes('Carlos'), true);

  const pickupOrder = {
    ...deliveryOrder,
    fulfillmentType: 'pickup',
    delivery: null,
  };
  const pickupTimeline = buildTrackingTimeline(pickupOrder);
  assert.equal(pickupTimeline.length, 5);
  assert.equal(pickupTimeline.some((s) => s.key === 'dispatched'), false);
  const pickupPres = getPublicStatusPresentation(pickupOrder);
  assert.equal(pickupPres.label, 'Pronto para retirada');
  assert.equal(pickupPres.deliveryNote, null);

  const canceledOrder = {
    ...deliveryOrder,
    operationalStatus: 'canceled',
    statusHistory: [
      { status: 'pending', previousStatus: null, timestamp: '2026-11-12T10:00:00.000Z', reason: null },
      {
        status: 'canceled',
        previousStatus: 'pending',
        timestamp: '2026-11-12T10:03:00.000Z',
        reason: 'Produto esgotado',
      },
    ],
  };
  const canceledPres = getPublicStatusPresentation(canceledOrder);
  assert.equal(canceledPres.label, getPublicStatusLabel('canceled', 'delivery'));
  assert.equal(canceledPres.cancellationReason, 'Produto esgotado');
  assert.equal(canceledPres.description.includes('Produto esgotado'), true);
});


test('public map expires old, invalid and future GPS without showing stale movement',()=>{
 const now=Date.parse('2026-12-20T12:00:00Z');
 assert.equal(isPublicLocationFresh('2026-12-20T11:59:30Z',now),true);
 assert.equal(isPublicLocationFresh('2026-12-20T11:58:00Z',now),false);
 assert.equal(isPublicLocationFresh('invalid',now),false);
 assert.equal(isPublicLocationFresh('2026-12-20T12:01:00Z',now),false);
});

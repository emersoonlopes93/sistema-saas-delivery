const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';

const localOnly = (route) =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort('blockedbyclient');

const unique = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
const authHeaders = (token, tenant, store, extra = {}) => ({
  authorization: `Bearer ${token}`,
  'x-tenant-id': tenant,
  ...(store ? { 'x-store-id': store } : {}),
  ...extra,
});

async function passwordLogin(request, email, password) {
  const res = await request.post(`${authProxy}/token?grant_type=password`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email, password },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).access_token;
}

async function setupCatalog(request, token, tenantId, storeId, slugSuffix) {
  const headers = authHeaders(token, tenantId, storeId);
  const s = await request.put(`${api}/orders/settings`, {
    headers,
    data: {
      deliveryEnabled: true,
      pickupEnabled: true,
      cashEnabled: true,
      cardEnabled: true,
      pixEnabled: true,
    },
  });
  expect(s.status()).toBe(200);

  const cat = await (
    await request.post(`${api}/catalog/categories`, {
      headers,
      data: { name: `Cat ${slugSuffix}`, slug: unique('cat'), position: 0, active: true },
    })
  ).json();

  const prod = await (
    await request.post(`${api}/catalog/products`, {
      headers,
      data: {
        name: `Combo ${slugSuffix}`,
        category_id: cat.id,
        description: 'Produto 03C.5A',
        status: 'draft',
        position: 0,
      },
    })
  ).json();

  const variant = await (
    await request.post(`${api}/catalog/products/${prod.id}/variants`, {
      headers,
      data: { name: 'Padrão', sku: null, price_cents: 2500, active: true, position: 0 },
    })
  ).json();

  const pub = await request.post(`${api}/catalog/products/${prod.id}/publish`, { headers });
  expect(pub.status()).toBe(201);

  return { product: prod, variant };
}

function rectPolygon(minLon, minLat, maxLon, maxLat) {
  return {
    kind: 'polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [minLon, minLat],
          [maxLon, minLat],
          [maxLon, maxLat],
          [minLon, maxLat],
          [minLon, minLat],
        ],
      ],
    },
  };
}

test('03C.5A Fundação do Checkout Geográfico: LEGACY inalterado, SHADOW comparativo, PostGIS (prioridade, fronteira, exclusão), revalidação transacional, idempotência, isolamento e UI', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const ownerA = users[0];
  const ownerB = users[2];

  const tokenA = await passwordLogin(request, ownerA.email, ownerA.password);
  const tokenB = await passwordLogin(request, ownerB.email, ownerB.password);

  // 1) Setup Tenant A (Store A1: LEGACY/SHADOW with nominal zone; Store A2: SHADOW geographic quote flow)
  const tenantASlug = unique('geo-ta');
  const storeA1Slug = unique('geo-s1');
  const onboardA = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${tokenA}` },
      data: {
        tenant: { name: 'Empresa Geo A', slug: tenantASlug },
        store: {
          name: 'Loja A1 Híbrida',
          slug: storeA1Slug,
          phone: '11999990001',
          address: { city: 'São Paulo', state: 'SP' },
        },
      },
    })
  ).json();
  const tenantAId = onboardA.tenant.id;
  const storeA1Id = onboardA.store.id;

  const storeA2Slug = unique('geo-s2');
  const storeA2 = await (
    await request.post(`${api}/stores`, {
      headers: authHeaders(tokenA, tenantAId),
      data: { name: 'Loja A2 Geo', slug: storeA2Slug, phone: '11999990002' },
    })
  ).json();
  const storeA2Id = storeA2.id;

  // Setup Tenant B (Store B1) for cross-tenant isolation checks
  const tenantBSlug = unique('geo-tb');
  const storeB1Slug = unique('geo-b1');
  const onboardB = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${tokenB}` },
      data: {
        tenant: { name: 'Empresa Geo B', slug: tenantBSlug },
        store: {
          name: 'Loja B1 Isolada',
          slug: storeB1Slug,
          phone: '11999990003',
          address: { city: 'São Paulo', state: 'SP' },
        },
      },
    })
  ).json();
  const tenantBId = onboardB.tenant.id;
  const storeB1Id = onboardB.store.id;

  const catA1 = await setupCatalog(request, tokenA, tenantAId, storeA1Id, 'a1');
  const catA2 = await setupCatalog(request, tokenA, tenantAId, storeA2Id, 'a2');
  const catB1 = await setupCatalog(request, tokenB, tenantBId, storeB1Id, 'b1');

  // Add nominal legacy zone to Store A1 (feeCents = 700)
  const zoneA1 = await (
    await request.post(`${api}/orders/delivery-zones`, {
      headers: authHeaders(tokenA, tenantAId, storeA1Id),
      data: { name: 'Zona Nominal A1', feeCents: 700, position: 0 },
    })
  ).json();

  // Verify commercial activation of GEOGRAPHIC mode is blocked on PUT /delivery-areas/mode
  const blockedGeoMode = await request.put(`${api}/delivery-areas/mode`, {
    headers: authHeaders(tokenA, tenantAId, storeA1Id),
    data: { mode: 'GEOGRAPHIC', confirmed: true },
  });
  expect(blockedGeoMode.status()).toBe(400);

  // 2) Create PostGIS areas on Store A1:
  // Outer area (priority 5, fee 900): [-46.66,-23.57]..[-46.62,-23.53]
  const outerAreaRes = await request.post(`${api}/delivery-areas`, {
    headers: authHeaders(tokenA, tenantAId, storeA1Id, {
      'idempotency-key': crypto.randomUUID(),
    }),
    data: {
      name: 'Faixa Externa',
      description: 'Cobertura ampla',
      effect: 'allow',
      shape: rectPolygon(-46.66, -23.57, -46.62, -23.53),
      feeCents: 900,
      priority: 5,
      active: true,
    },
  });
  expect(outerAreaRes.status()).toBe(201);
  const outerArea = await outerAreaRes.json();

  // Inner area (priority 10, fee 550): [-46.65,-23.56]..[-46.63,-23.54]
  const innerAreaRes = await request.post(`${api}/delivery-areas`, {
    headers: authHeaders(tokenA, tenantAId, storeA1Id, {
      'idempotency-key': crypto.randomUUID(),
    }),
    data: {
      name: 'Centro Expandido',
      description: 'Prioridade alta',
      effect: 'allow',
      shape: rectPolygon(-46.65, -23.56, -46.63, -23.54),
      feeCents: 550,
      priority: 10,
      active: true,
    },
  });
  expect(innerAreaRes.status()).toBe(201);
  const innerArea = await innerAreaRes.json();

  // Exclusion area inside inner area (priority 1, fee 0 -> exclude wins over priority 10 allow!)
  const exclAreaRes = await request.post(`${api}/delivery-areas`, {
    headers: authHeaders(tokenA, tenantAId, storeA1Id, {
      'idempotency-key': crypto.randomUUID(),
    }),
    data: {
      name: 'Quadra Restrita',
      description: 'Exclusão operacional',
      effect: 'exclude',
      shape: rectPolygon(-46.643, -23.553, -46.641, -23.551),
      feeCents: 0,
      priority: 1,
      active: true,
      exclusionConfirmed: true,
    },
  });
  expect(exclAreaRes.status()).toBe(201);
  const exclArea = await exclAreaRes.json();

  // 3) Test quotes on Store A1 (still in LEGACY mode):
  // 3a) Overlapping point (-46.64, -23.55) -> resolves to higher-priority innerArea (550 cents)
  const qAllowedRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
        },
      },
    },
  );
  expect(qAllowedRes.status()).toBe(201);
  const qAllowed = await qAllowedRes.json();
  expect(qAllowed.covered).toBe(true);
  expect(qAllowed.decision).toBe('allowed');
  expect(qAllowed.areaId).toBe(innerArea.id);
  expect(qAllowed.feeCents).toBe(550);
  expect(qAllowed.ruleVersion).toBe(1);

  // 3b) Outer band point (-46.625, -23.55) -> resolves to outerArea (900 cents)
  const qOuter = await (
    await request.post(`${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`, {
      data: {
        address: {
          zipCode: '01311-000',
          street: 'Rua Secundaria',
          number: '200',
          neighborhood: 'Paraíso',
          city: 'São Paulo',
        },
      },
    })
  ).json();
  expect(qOuter.covered).toBe(true);
  expect(qOuter.areaId).toBe(outerArea.id);
  expect(qOuter.feeCents).toBe(900);

  // 3c) Exact boundary point (-46.63, -23.55) -> covered by innerArea (ST_Covers includes boundary)
  const qBoundary = await (
    await request.post(`${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`, {
      data: {
        address: {
          zipCode: '01310-100',
          street: 'Rua Fronteira',
          number: '10',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
      },
    })
  ).json();
  expect(qBoundary.covered).toBe(true);
  expect(qBoundary.areaId).toBe(innerArea.id);
  expect(qBoundary.feeCents).toBe(550);

  // 3d) Exclusion point (-46.642, -23.552) -> excluded despite lower priority number
  const qExcluded = await (
    await request.post(`${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`, {
      data: {
        address: {
          zipCode: '01310-100',
          street: 'Rua Bloqueada',
          number: '50',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
      },
    })
  ).json();
  expect(qExcluded.covered).toBe(false);
  expect(qExcluded.decision).toBe('excluded');
  expect(qExcluded.exclusionId).toBe(exclArea.id);

  // 3e) Outside point (-46.85, -23.75) -> outside
  const qOutside = await (
    await request.post(`${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`, {
      data: {
        address: {
          zipCode: '99999-000',
          street: 'Rua Fora',
          number: '999',
          neighborhood: 'Distante',
          city: 'São Paulo',
        },
      },
    })
  ).json();
  expect(qOutside.covered).toBe(false);
  expect(qOutside.decision).toBe('outside');

  // 3f) Tampering attempts on quote endpoint (coordinates, feeCents, CEP-only street) -> 400
  const tamperCoords = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        coordinates: { longitude: -46.64, latitude: -23.55 },
      },
    },
  );
  expect(tamperCoords.status()).toBe(400);

  const cepOnlyStreet = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01310-100',
          street: '01310100',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(cepOnlyStreet.status()).toBe(400);

  // 3g) Geocoder unavailable simulation -> 503 Service Unavailable (never approves artificially)
  const unavailableQuote = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA1Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01310-100',
          street: 'Rua Indisponivel',
          number: '10',
          neighborhood: 'Centro',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(unavailableQuote.status()).toBe(503);

  // 4) LEGACY mode order on Store A1:
  // Confirming without deliveryZoneId in LEGACY mode is blocked (503)
  const blockedLegacyGeoOrder = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA1Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        expectedDeliveryFeeCents: 550,
        customer: { name: 'Cliente Legacy Block', phone: '11999990001' },
        fulfillmentType: 'delivery',
        deliveryQuoteId: qAllowed.quoteId,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
        },
        paymentMethod: 'pix',
        items: [{ productId: catA1.product.id, variantId: catA1.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(blockedLegacyGeoOrder.status()).toBe(503);

  // Normal LEGACY order with deliveryZoneId succeeds with legacy fee 700
  const legacyOrderRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA1Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        customer: { name: 'Cliente Legacy', phone: '11999990001' },
        fulfillmentType: 'delivery',
        deliveryZoneId: zoneA1.id,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        paymentMethod: 'pix',
        items: [{ productId: catA1.product.id, variantId: catA1.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(legacyOrderRes.status()).toBe(201);
  const legacyOrder = await legacyOrderRes.json();
  expect(legacyOrder.deliveryFeeCents).toBe(700);
  expect(legacyOrder.totalCents).toBe(3200);

  // 5) Switch Store A1 to SHADOW mode:
  // Commercial price MUST stay 700 (from zoneA1) even when deliveryQuoteId (550) is attached,
  // while persisting the SHADOW comparison snapshot in orders.delivery_coverage_snapshot!
  const setShadowA1 = await request.put(`${api}/delivery-areas/mode`, {
    headers: authHeaders(tokenA, tenantAId, storeA1Id),
    data: { mode: 'SHADOW', confirmed: true },
  });
  expect(setShadowA1.status()).toBe(200);

  const shadowOrderRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA1Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        customer: { name: 'Cliente Shadow', phone: '11999990001' },
        fulfillmentType: 'delivery',
        deliveryZoneId: zoneA1.id,
        deliveryQuoteId: qAllowed.quoteId,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
        },
        paymentMethod: 'pix',
        items: [{ productId: catA1.product.id, variantId: catA1.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(shadowOrderRes.status()).toBe(201);
  const shadowOrder = await shadowOrderRes.json();
  expect(shadowOrder.deliveryFeeCents).toBe(700);
  expect(shadowOrder.totalCents).toBe(3200);

  const shadowDetail = await (
    await request.get(`${api}/orders/${shadowOrder.id}`, {
      headers: authHeaders(tokenA, tenantAId, storeA1Id),
    })
  ).json();
  expect(shadowDetail.delivery_coverage_snapshot.mode).toBe('SHADOW');
  expect(shadowDetail.delivery_coverage_snapshot.priceAuthority).toBe('LEGACY_ZONE');
  expect(shadowDetail.delivery_coverage_snapshot.appliedFeeCents).toBe(700);
  expect(shadowDetail.delivery_coverage_snapshot.quotedFeeCents).toBe(550);
  expect(shadowDetail.delivery_coverage_snapshot.shadowLiveEvaluation.feeCents).toBe(550);

  // 6) Store A2 in SHADOW mode with PostGIS areas (transactional quote-to-order foundation):
  await request.put(`${api}/delivery-areas/mode`, {
    headers: authHeaders(tokenA, tenantAId, storeA2Id),
    data: { mode: 'SHADOW', confirmed: true },
  });
  const areaA2Res = await request.post(`${api}/delivery-areas`, {
    headers: authHeaders(tokenA, tenantAId, storeA2Id, {
      'idempotency-key': crypto.randomUUID(),
    }),
    data: {
      name: 'Área Comercial A2',
      description: 'Cobertura A2',
      effect: 'allow',
      shape: rectPolygon(-46.66, -23.57, -46.62, -23.53),
      feeCents: 600,
      priority: 10,
      active: true,
    },
  });
  expect(areaA2Res.status()).toBe(201);
  const areaA2 = await areaA2Res.json();

  // Quote on Store A2 (feeCents = 600, ruleVersion = 1)
  const quoteA2v1 = await (
    await request.post(`${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`, {
      data: {
        address: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
      },
    })
  ).json();
  expect(quoteA2v1.feeCents).toBe(600);
  expect(quoteA2v1.ruleVersion).toBe(1);

  // 6a) Cross-tenant / cross-store isolation: cannot use Store A2's quote on Tenant B / Store B1
  const crossTenantOrder = await request.post(
    `${api}/public/menu/${tenantBSlug}/${storeB1Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        expectedDeliveryFeeCents: 600,
        customer: { name: 'Cross Tenant', phone: '11999990009' },
        fulfillmentType: 'delivery',
        deliveryQuoteId: quoteA2v1.quoteId,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        paymentMethod: 'pix',
        items: [{ productId: catB1.product.id, variantId: catB1.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(crossTenantOrder.status()).toBeGreaterThanOrEqual(400);

  // 6b) Address tampering after quote (quoted number 1000, submitting number 2000) -> 400
  const tamperedAddressOrder = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        expectedDeliveryFeeCents: 600,
        customer: { name: 'Tamper Addr', phone: '11999990009' },
        fulfillmentType: 'delivery',
        deliveryQuoteId: quoteA2v1.quoteId,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '2000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        paymentMethod: 'pix',
        items: [{ productId: catA2.product.id, variantId: catA2.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(tamperedAddressOrder.status()).toBe(400);

  // 6c) Fee tampering (quoted 600, submitting expectedDeliveryFeeCents: 100) -> 409
  const tamperedFeeOrder = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        expectedDeliveryFeeCents: 100,
        customer: { name: 'Tamper Fee', phone: '11999990009' },
        fulfillmentType: 'delivery',
        deliveryQuoteId: quoteA2v1.quoteId,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        paymentMethod: 'pix',
        items: [{ productId: catA2.product.id, variantId: catA2.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(tamperedFeeOrder.status()).toBe(409);

  // 6d) Area fee changes between quote (600, v1) and order confirmation (updated to 850, v2) -> 409 Conflict!
  const patchArea = await request.patch(`${api}/delivery-areas/${areaA2.id}`, {
    headers: authHeaders(tokenA, tenantAId, storeA2Id),
    data: {
      expectedVersion: 1,
      area: {
        name: 'Área Comercial A2',
        description: 'Cobertura A2 atualizada',
        effect: 'allow',
        shape: rectPolygon(-46.66, -23.57, -46.62, -23.53),
        feeCents: 850,
        priority: 10,
        active: true,
      },
    },
  });
  expect(patchArea.status()).toBe(200);

  const staleQuoteOrder = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        expectedDeliveryFeeCents: 600,
        customer: { name: 'Stale Quote', phone: '11999990009' },
        fulfillmentType: 'delivery',
        deliveryQuoteId: quoteA2v1.quoteId,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        paymentMethod: 'pix',
        items: [{ productId: catA2.product.id, variantId: catA2.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(staleQuoteOrder.status()).toBe(409);

  // 7) Pickup order on Store A2 remains 100% preserved (no address, fee 0)
  const pickupRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/orders`,
    {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
        customer: { name: 'Cliente Retirada', phone: '11999990008' },
        fulfillmentType: 'pickup',
        paymentMethod: 'cash',
        changeForCents: 5000,
        items: [{ productId: catA2.product.id, variantId: catA2.variant.id, quantity: 1, selections: [] }],
      },
    },
  );
  expect(pickupRes.status()).toBe(201);
  const pickupOrder = await pickupRes.json();
  expect(pickupOrder.deliveryFeeCents).toBe(0);
  expect(pickupOrder.totalCents).toBe(2500);

  // 7b) 03C.5B Geoapify API scenarios: autocomplete, approximate vs building, ambiguity, not_found, timeout, 429, 5xx & API key secrecy
  const autoRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/address-autocomplete`,
    {
      data: {
        text: 'Avenida Paulista 1000',
        city: 'São Paulo',
        state: 'SP',
      },
    },
  );
  expect(autoRes.status()).toBe(201);
  const autoBody = await autoRes.json();
  expect(autoBody.attribution).toContain('Geoapify');
  expect(Array.isArray(autoBody.suggestions)).toBe(true);
  expect(autoBody.suggestions.length).toBe(2);
  expect(autoBody.suggestions[0].isConfirmableBuildingLevel).toBe(true);
  expect(autoBody.suggestions[1].isConfirmableBuildingLevel).toBe(false);
  expect(JSON.stringify(autoBody)).not.toContain('geoapify-harness-test-key-secret-03c5b');

  // Approximate postcode centroid -> 422
  const approxQuoteRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01310-100',
          street: 'Rua Apenas-CEP',
          number: '100',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(approxQuoteRes.status()).toBe(422);
  expect((await approxQuoteRes.json()).code).toBe('location_confirmation_required');

  const pinAddress = { zipCode:'01310-999',street:'Rua Apenas-CEP',number:'100',neighborhood:'Bela Vista',city:'São Paulo',state:'SP' };
  const pinUrl = `${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`;
  const rejectedPin = await request.post(pinUrl,{data:{address:pinAddress,confirmedLocation:{longitude:-46.85,latitude:-23.75}}});
  expect(rejectedPin.status()).toBe(422);
  expect((await rejectedPin.json()).code).toBe('location_mismatch');
  const postalMismatch = await request.post(pinUrl,{data:{address:{...pinAddress,street:'Rua Outra'},confirmedLocation:{longitude:-46.64,latitude:-23.55}}});
  expect(postalMismatch.status()).toBe(422);
  expect((await postalMismatch.json()).code).toBe('postal_address_mismatch');
  const confirmedPin = await request.post(pinUrl,{data:{address:pinAddress,confirmedLocation:{longitude:-46.64,latitude:-23.55}}});
  expect(confirmedPin.status()).toBe(201);
  expect((await confirmedPin.json()).decision).toBe('allowed');


  // Ambiguous matches -> 422
  const ambigQuoteRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01001-000',
          street: 'Rua Ambigua',
          number: '100',
          neighborhood: 'Centro',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(ambigQuoteRes.status()).toBe(422);

  // Not found -> 422
  const notFoundQuoteRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01001-000',
          street: 'Rua Inexistente',
          number: '100',
          neighborhood: 'Centro',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(notFoundQuoteRes.status()).toBe(422);

  // Upstream timeout -> 503 (fail-closed)
  const timeoutQuoteRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01001-000',
          street: 'Rua Timeout',
          number: '100',
          neighborhood: 'Centro',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(timeoutQuoteRes.status()).toBe(503);

  // Upstream HTTP 429 -> 503 (fail-closed)
  const rateLimitQuoteRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01001-000',
          street: 'Rua Rate-Limit',
          number: '100',
          neighborhood: 'Centro',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(rateLimitQuoteRes.status()).toBe(503);

  // Upstream HTTP 5xx -> 503 (fail-closed)
  const error500QuoteRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/delivery-quote`,
    {
      data: {
        address: {
          zipCode: '01001-000',
          street: 'Rua HTTP-500',
          number: '100',
          neighborhood: 'Centro',
          city: 'São Paulo',
        },
      },
    },
  );
  expect(error500QuoteRes.status()).toBe(503);

  // 8) Full Storefront UI journey on Store A2 (Autocomplete -> Precisão -> Cotação -> Revisão -> Confirmação) + Idempotency
  await page.goto(`http://127.0.0.1:3002/menu/${tenantASlug}/${storeA2Slug}`);
  await page.getByRole('button', { name: new RegExp(catA2.product.name) }).click();
  await expect(page.locator('.sheet-footer .primary')).toBeEnabled();
  await page.locator('.sheet-footer .primary').click();
  await page.getByRole('button', { name: /Ver carrinho/ }).click();
  await page.getByRole('button', { name: 'Finalizar pedido' }).click();

  await page.getByLabel('Nome', { exact: true }).fill('Cliente Geo UI');
  await page.getByLabel('Telefone').fill('11999990007');
  await page.getByLabel('Entrega', { exact: true }).check();

  // Verify Geoapify attribution is rendered and never exposes the API key
  await expect(page.getByTestId('geoapify-attribution')).toContainText('Geoapify');
  await expect(page.locator('body')).not.toContainText('geoapify-harness-test-key-secret-03c5b');

  // Confirmar pedido is disabled before calculating quote
  const confirmBtn = page.getByRole('button', { name: 'Confirmar pedido' });
  await expect(confirmBtn).toBeDisabled();

  // Fill outside address first -> quote shows outside notice and keeps Confirmar pedido disabled
  let unsolicitedSearches = 0;
  page.on('request', r => { if (r.url().endsWith('/address-autocomplete')) unsolicitedSearches++; });
  await page.getByLabel('CEP', { exact: true }).fill('99999-000');
  await page.getByLabel('Número', { exact: true }).fill('999');
  await page.getByLabel('Rua', { exact: true }).fill('Rua Fora');
  await page.getByLabel('Bairro', { exact: true }).fill('Distante');
  await page.getByLabel('Cidade', { exact: true }).fill('São Paulo');
  await page.getByRole('button', { name: 'Calcular cobertura e frete' }).click();
  await expect(page.getByTestId('delivery-quote-notice')).toContainText(
    'Endereço fora da área de cobertura',
  );
  await expect(confirmBtn).toBeDisabled();

  expect(unsolicitedSearches).toBe(0);
  // Use autocomplete search & select approximate suggestion -> shows precision guidance and keeps Confirmar pedido disabled
  await page.getByTestId('address-autocomplete-input').fill('Avenida Paulista');
  await page.getByTestId('address-autocomplete-btn').click();
  await expect(page.getByTestId('address-suggestions-list')).toBeVisible();
  await page.getByTestId('address-suggestion-geoapify-paulista-approx').click();
  await expect(page.getByTestId('address-precision-warning')).toContainText(
    'Sugestão aproximada selecionada',
  );
  await expect(confirmBtn).toBeDisabled();

  // Now search and select confirmable building-level suggestion -> populates fields and allows coverage calculation
  await page.getByTestId('address-autocomplete-input').fill('Avenida Paulista 1000');
  await page.getByTestId('address-autocomplete-btn').click();
  await expect(page.getByTestId('address-suggestions-list')).toBeVisible();
  await page.getByTestId('address-suggestion-geoapify-paulista-1000').click();
  await expect(page.getByTestId('selected-address-confirmation')).toContainText(
    'Avenida Paulista, 1000',
  );
  // Geographic suggestions no longer assert an unverified CEP.
  if (!(await page.getByLabel('CEP', { exact: true }).inputValue())) {
    await page.getByLabel('CEP', { exact: true }).fill('01310-100');
    await expect(page.getByRole('button', { name: 'Buscar CEP' })).toBeEnabled();
  }
  await page.getByRole('button', { name: 'Calcular cobertura e frete' }).click();
  await expect(page.getByTestId('delivery-quote-notice')).toContainText('Área Comercial A2');
  await expect(confirmBtn).toBeEnabled();

  const orderResponsePromise = page.waitForResponse(
    (r) => r.url().endsWith('/orders') && r.request().method() === 'POST',
  );
  await confirmBtn.click();
  const orderResponse = await orderResponsePromise;
  expect(orderResponse.status()).toBe(201);
  const geoOrder = await orderResponse.json();
  const sentPayload = orderResponse.request().postDataJSON();
  expect(geoOrder.deliveryFeeCents).toBe(850);
  expect(geoOrder.totalCents).toBe(3350);
  await expect(page.getByText(/Seu pedido foi enviado/)).toBeVisible();

  // Verify idempotency replay and key reuse protection
  const replayRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/orders`,
    { data: sentPayload },
  );
  expect(replayRes.status()).toBe(201);
  const replayed = await replayRes.json();
  expect(replayed.id).toBe(geoOrder.id);
  expect(replayed.replayed).toBe(true);

  const reuseConflictRes = await request.post(
    `${api}/public/menu/${tenantASlug}/${storeA2Slug}/orders`,
    { data: { ...sentPayload, notes: 'Tentativa de reutilizar chave com payload diferente' } },
  );
  expect(reuseConflictRes.status()).toBe(409);

  // Verify persisted audit snapshot on order detail
  const geoDetail = await (
    await request.get(`${api}/orders/${geoOrder.id}`, {
      headers: authHeaders(tokenA, tenantAId, storeA2Id),
    })
  ).json();
  expect(geoDetail.delivery_area_id).toBe(areaA2.id);
  expect(geoDetail.delivery_quote_id).toBe(sentPayload.deliveryQuoteId);
  expect(geoDetail.delivery_coverage_snapshot.mode).toBe('GEOGRAPHIC_FOUNDATION');
  expect(geoDetail.delivery_coverage_snapshot.geocodeProvider).toBe('geoapify');
  expect(geoDetail.delivery_coverage_snapshot.appliedFeeCents).toBe(850);
  expect(geoDetail.delivery_coverage_snapshot.ruleVersion).toBe(2);
});


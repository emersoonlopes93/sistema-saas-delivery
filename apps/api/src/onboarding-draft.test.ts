import test from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ForbiddenException, ConflictException } from '@nestjs/common';
import { OnboardingController } from './modules/onboarding/onboarding.controller.js';
import { OnboardingService } from './modules/onboarding/onboarding.service.js';
import { PlatformTenantsService } from './modules/platform-admin/platform-tenants.service.js';

const draft = {step: 2, tenantName: 'Teste', tenantSlug: 'teste', storeName: 'Matriz', storeSlug: 'matriz', storeCity: 'Santos', storeState: 'SP'};

test('draft controller uses authenticated identity and rejects unknown or oversized fields', async () => {
  let saved: any;
  const ctrl = new OnboardingController({saveDraft: async (id: string, data: unknown) => { saved = { id, data }; return {saved:true}; }} as any);
  await ctrl.saveDraft({id:'verified-user'}, draft);
  assert.deepEqual(saved, {id:'verified-user', data:draft});
  await assert.rejects(() => ctrl.saveDraft({id:'verified-user'}, {...draft, userId:'other'}), BadRequestException);
  await assert.rejects(() => ctrl.saveDraft({id:'verified-user'}, {...draft, tenantName:'x'.repeat(121)}), BadRequestException);
});

test('drafts are scoped to authenticated users and denied to ineligible users', async () => {
  const records = new Map<string, unknown>();
  let eligible = true;
  const db = {
    rpc: async (name: string, args:any) => {
      if (name === 'is_operational_user_eligible') return {data:eligible,error:null};
      assert.equal(name,'save_merchant_onboarding_draft');
      if (records.has(args.p_user_id) && args.p_expected === null) return {data:null,error:{code:'40001'}};
      records.set(args.p_user_id,args.p_draft);
      return {data:'2026-12-22T12:00:00+00:00',error:null};
    },
    from(table:string) {
      if(table === 'platform_users') return { select: () => ({eq: () => ({neq: () => ({maybeSingle: async () => ({data:null,error:null})})})}) };
      assert.equal(table,'merchant_onboarding_drafts');
      return {
        select: () => ({eq: (_column:string,id:string) => ({maybeSingle: async () => ({data:records.has(id)?{draft:records.get(id),updated_at:'2026-12-22'}:null,error:null})})}),
      };
    },
  };
  const service = new OnboardingService({getAdminClient:()=>db} as any);
  await service.saveDraft('user-a',draft);
  assert.deepEqual((await service.getDraft('user-a')).draft,draft);
  assert.equal((await service.getDraft('user-b')).draft,null);
  await assert.rejects(()=>service.saveDraft('user-a',draft),ConflictException);
  eligible=false;
  await assert.rejects(()=>service.getDraft('user-a'),ForbiddenException);
  await assert.rejects(()=>service.saveDraft('user-a',draft),ForbiddenException);
});

test('wizard requires valid fulfillment, payment, hours and delivery area', async () => {
  const ctrl = new OnboardingController({ executeOnboarding: async (_token:string,input:unknown) => input } as any);
  const payload = {tenant:{name:'Loja A',slug:'loja-a'},store:{name:'Loja A',slug:'loja-a',phone:'11999999999'},setup:{delivery:true,pickup:false,cash:true,card:false,pix:false,days:[1],opening:'18:00',closing:'02:00',neighborhood:'Centro',feeCents:500}};
  assert.deepEqual((await ctrl.setup({id:'a',accessToken:'jwt'},payload) as any).setup,payload.setup);
  for(const setup of [{...payload.setup,neighborhood:''},{...payload.setup,days:[]},{...payload.setup,cash:false},{...payload.setup,opening:'25:00'}]) {
    await assert.rejects(()=>ctrl.setup({id:'a',accessToken:'jwt'},{...payload,setup}),BadRequestException);
  }
  // Pickup-only setup must be accepted without neighborhood or fee
  const pickupSetup = { delivery: false, pickup: true, cash: true, card: true, pix: true, days: [1, 2, 3], opening: '08:00', closing: '18:00', neighborhood: '', feeCents: 0 };
  assert.deepEqual((await ctrl.setup({ id: 'a', accessToken: 'jwt' }, { ...payload, setup: pickupSetup }) as any).setup, pickupSetup);
});

test('signup leads service validates offset and computes hasMore pagination', async () => {
  const rows21 = Array.from({ length: 21 }, (_, idx) => ({
    id: `lead-${idx}`,
    created_at: '2026-12-22T10:00:00Z',
    stage: 'awaiting_setup',
    email: null,
    business_name: `Loja ${idx}`,
    updated_at: null,
  }));
  let lastOffset = -1;
  const service = new PlatformTenantsService({
    getAdminClient: () => ({
      rpc: async (name: string, args: { p_offset: number }) => {
        assert.equal(name, 'list_merchant_signup_leads');
        lastOffset = args.p_offset;
        return { data: args.p_offset === 0 ? rows21 : rows21.slice(0, 3), error: null };
      },
    }),
  } as any);

  const page1 = await service.listSignupLeads('0');
  assert.equal(lastOffset, 0);
  assert.equal(page1.items.length, 20);
  assert.equal(page1.hasMore, true);

  const page2 = await service.listSignupLeads('20');
  assert.equal(lastOffset, 20);
  assert.equal(page2.items.length, 3);
  assert.equal(page2.hasMore, false);

  for (const invalid of ['-1', '1.5', 'abc', '100001']) {
    await assert.rejects(() => service.listSignupLeads(invalid), BadRequestException);
  }
});

test('onboarding CEP lookup rejects malformed CEP before external call', async () => {
  const service = new OnboardingService({ getAdminClient: () => ({}) } as any);
  for (const bad of ['', '123', 'abcdefgh', '123456789']) {
    await assert.rejects(() => service.lookupCep(bad), BadRequestException);
  }
});

test('wizard accepts multiple non-overlapping shifts and distance bands, and rejects overlaps or missing coordinates', async () => {
  const ctrl = new OnboardingController({ executeOnboarding: async (_token: string, input: unknown) => input } as any);
  const basePayload = {
    tenant: { name: 'Loja Distancia', slug: 'loja-distancia' },
    store: {
      name: 'Loja Distancia',
      slug: 'loja-distancia',
      phone: '11999999999',
      address: { city: 'Santos', state: 'SP', latitude: -23.9608, longitude: -46.3336 },
    },
    setup: {
      delivery: true,
      pickup: true,
      cash: true,
      card: true,
      pix: true,
      days: [1, 2, 3, 4, 5],
      opening: '11:00',
      closing: '15:00',
      shifts: [
        { opening: '11:00', closing: '15:00' },
        { opening: '18:00', closing: '23:00' },
      ],
      deliveryMode: 'distance_band',
      neighborhood: '',
      feeCents: 0,
      storeCoordinates: { latitude: -23.9608, longitude: -46.3336 },
      distanceBands: [
        { minDistanceMeters: 0, maxDistanceMeters: 3000, feeCents: 500 },
        { minDistanceMeters: 3000, maxDistanceMeters: 6000, feeCents: 900 },
      ],
    },
  };

  const accepted = (await ctrl.setup({ id: 'a', accessToken: 'jwt' }, basePayload)) as any;
  assert.equal(accepted.setup.shifts.length, 2);
  assert.equal(accepted.setup.deliveryMode, 'distance_band');
  assert.equal(accepted.setup.distanceBands.length, 2);

  // Overlapping shifts rejected
  await assert.rejects(
    () =>
      ctrl.setup(
        { id: 'a', accessToken: 'jwt' },
        {
          ...basePayload,
          setup: {
            ...basePayload.setup,
            shifts: [
              { opening: '11:00', closing: '15:00' },
              { opening: '14:30', closing: '18:00' },
            ],
          },
        },
      ),
    BadRequestException,
  );

  // Distance band without storeCoordinates rejected
  const { storeCoordinates: _omit, ...withoutCoords } = basePayload.setup;
  await assert.rejects(
    () => ctrl.setup({ id: 'a', accessToken: 'jwt' }, { ...basePayload, setup: withoutCoords }),
    BadRequestException,
  );

  // Overlapping distance bands rejected
  await assert.rejects(
    () =>
      ctrl.setup(
        { id: 'a', accessToken: 'jwt' },
        {
          ...basePayload,
          setup: {
            ...basePayload.setup,
            distanceBands: [
              { minDistanceMeters: 0, maxDistanceMeters: 4000, feeCents: 500 },
              { minDistanceMeters: 3000, maxDistanceMeters: 6000, feeCents: 900 },
            ],
          },
        },
      ),
    BadRequestException,
  );
});

test('onboarding autocomplete and geocode degrade gracefully when geocoding provider is unavailable', async () => {
  const service = new OnboardingService({ getAdminClient: () => ({}) } as any);
  const auto = await service.autocompleteAddress('user-1', { q: 'Av Ana Costa' });
  assert.equal(auto.status, 'unavailable');
  assert.deepEqual(auto.suggestions, []);

  const geo = await service.geocodeAddress('user-1', { street: 'Av Ana Costa', city: 'Santos', state: 'SP' });
  assert.equal(geo.status, 'unavailable');
  assert.equal(geo.coordinates, null);
});

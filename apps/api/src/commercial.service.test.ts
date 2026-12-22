import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateMonthlyInvoice, computeDetailedEligibleRevenue, DEFAULT_ELIGIBLE_REVENUE_RULE } from '@saas/contracts';
import { projectPublicPlans, PublicCommercialService } from './modules/commercial/public-commercial.service.js';

const now = Date.parse('2026-12-21T12:00:00Z');
const row = {
  plan_code: 'test', version: 2, model: 'revenue_tier_hybrid', currency: 'BRL',
  billing_cycle: 'monthly', base_fee_cents: 0, tiers: [
    { fromCents: 0, upToCents: 100000, monthlyFeeCents: 9900 },
    { fromCents: 100000, upToCents: null, monthlyFeeCents: 19900 },
  ],
  addons: [], usage_rules: [], module_keys: ['catalog', 'orders'],
  limits: { stores: 1 }, eligible_revenue_rule: { ...DEFAULT_ELIGIBLE_REVENUE_RULE, originSemantics: 'independent' },
  trial_days: 7, grace_days: null, is_public: true, status: 'active',
  effective_from: '2026-12-01T00:00:00Z', effective_until: null,
  plans: {name: 'Plano de teste', description: null, is_active: true, internal_value: 'private'},
  created_by_platform_user_id: 'secret', change_reason: 'internal',
};
test('public projection only includes public active monthly effective plans and explicit terms', () => {
  const result = projectPublicPlans([row,
    {...row,is_public:false}, {...row,status:'draft'}, {...row,status:'scheduled'}, {...row,status:'retired'},
    {...row,effective_from:'2026-12-22T00:00:00Z'}, {...row,effective_until:'2026-12-21T12:00:00Z'},
    {...row,billing_cycle:'yearly'}, {...row,plans:{...row.plans,is_active:false}},
    {...row,effective_from:'bad'}, {...row,effective_until:'bad'},
  ],now);
  assert.equal(result.plans.length,1);
  assert.deepEqual(result.plans[0].terms.moduleKeys,['catalog','orders']);
  assert.equal(result.plans[0].terms.trialDays,7);
  assert.doesNotMatch(JSON.stringify(result), /secret|private|internal|change_reason|created_by/);
});
test('public calculation agrees with invoice engine on exact tier boundary and independent channels', () => {
  const plan = projectPublicPlans([row],now).plans[0].terms;
  const make = (subtotalCents:number, origin:'storefront'|'99food') => ({orderId:origin,storeId:'example',origin,status:'delivered' as const, subtotalCents,deliveryFeeCents:0,discountCents:0,totalCents:subtotalCents,refundedCents:0});
  for(const [sales,expected] of [[99999,9900],[100000,19900]]) {
    const eligibleRevenueCents=computeDetailedEligibleRevenue([make(sales,'storefront'),make(500000,'99food')],plan.eligibleRevenueRule).eligibleCents;
    assert.equal(eligibleRevenueCents,sales);
    assert.equal(calculateMonthlyInvoice({tenantId:'test',competence:'2026-12',plan,eligibleRevenueCents}).subtotalCents,expected);
  }
});
test('malformed public plan fails closed; private malformed plan ignored', () => {
  assert.throws(()=>projectPublicPlans([{...row,tiers:[]}],now));
  assert.deepEqual(projectPublicPlans([{...row,tiers:[],is_public:false}],now),{plans:[]});
});
test('service queries current public terms without passing user context or writes', async () => {
  const filters: unknown[][]=[];
  const chain:any={select:(...args:unknown[])=>{filters.push(['select',...args]);return chain;},eq:(...args:unknown[])=>{filters.push(['eq',...args]);return chain;},lte:(...args:unknown[])=>{filters.push(['lte',...args]);return chain;},or:(...args:unknown[])=>{filters.push(['or',...args]);return Promise.resolve({data:[{...row,effective_from:'2020-01-01T00:00:00Z'}],error:null});}};
  const service=new PublicCommercialService({getAdminClient:()=>({from:(table:string)=>{assert.equal(table,'plan_versions');return chain;}})} as any);
  const result=await service.list();
  assert.equal(result.plans.length,1);
  for(const key of ['is_public','status','billing_cycle','plans.is_active','effective_from']) assert.ok(filters.some(f=>f[1]===key));
});

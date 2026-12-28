import assert from 'node:assert/strict';
import test from 'node:test';
import {
  approveSettlementSchema,
  createCompensationRuleSchema,
  createEmployeeAdvanceSchema,
  createEmployeeEntrySchema,
  createEmployeeSchema,
  inviteEmployeeAccessSchema,
  linkEmployeeAccessSchema,
  listEmployeesQuerySchema,
  offboardEmployeeSchema,
  paySettlementSchema,
  updateEmployeeAccessSchema,
} from './employees.js';

const STORE_ID = '11111111-1111-4111-8111-111111111111';
const EMP_ID = '22222222-2222-4222-8222-222222222222';
const ENTRY_ID = '33333333-3333-4333-8333-333333333333';
const ADV_ID = '44444444-4444-4444-8444-444444444444';
const IDEMP_KEY = '55555555-5555-4555-8555-555555555555';

test('createEmployeeSchema allows registration without email or login user', () => {
  const parsed = createEmployeeSchema.parse({
    fullName: 'Maria Silva',
    roleTitle: 'Cozinheira',
    employmentType: 'daily',
    hiredAt: '2026-12-01',
    storeIds: [STORE_ID],
    initialRule: {
      ruleType: 'daily_rate',
      amountCents: 10000,
      validFrom: '2026-12-01',
    },
  });
  assert.equal(parsed.fullName, 'Maria Silva');
  assert.equal(parsed.email, undefined);
  assert.equal(parsed.linkedUserId, undefined);
});

test('createEmployeeSchema rejects empty store list and invalid cpfLast4', () => {
  assert.throws(() =>
    createEmployeeSchema.parse({
      fullName: 'João',
      roleTitle: 'Auxiliar',
      hiredAt: '2026-12-01',
      storeIds: [],
    }),
  );
  assert.throws(() =>
    createEmployeeSchema.parse({
      fullName: 'João',
      roleTitle: 'Auxiliar',
      hiredAt: '2026-12-01',
      storeIds: [STORE_ID],
      cpfLast4: '12AB',
    }),
  );
});

test('createCompensationRuleSchema validates amount or commission rate and date range', () => {
  assert.throws(() =>
    createCompensationRuleSchema.parse({
      ruleType: 'daily_rate',
      amountCents: 0,
      validFrom: '2026-12-01',
    }),
  );
  assert.throws(() =>
    createCompensationRuleSchema.parse({
      ruleType: 'commission_pct',
      rateBps: 0,
      validFrom: '2026-12-01',
    }),
  );
  assert.throws(() =>
    createCompensationRuleSchema.parse({
      ruleType: 'monthly_salary',
      amountCents: 200000,
      validFrom: '2026-12-10',
      validTo: '2026-12-01',
    }),
  );
  const ok = createCompensationRuleSchema.parse({
    ruleType: 'commission_pct',
    rateBps: 500,
    validFrom: '2026-12-01',
  });
  assert.equal(ok.rateBps, 500);
});

test('MVP-27A.1 employee access schemas validate invite, link, update, filter and offboard', () => {
  const withInvite = createEmployeeSchema.parse({
    fullName: 'Beatriz Lima',
    roleTitle: 'Caixa',
    employmentType: 'monthly',
    hiredAt: '2026-12-28',
    storeIds: [STORE_ID],
    access: {
      mode: 'invite',
      email: 'beatriz@exemplo.com',
      roleCode: 'cashier',
      storeIds: [STORE_ID],
    },
  });
  assert.equal(withInvite.access?.mode, 'invite');

  assert.throws(() =>
    inviteEmployeeAccessSchema.parse({
      email: 'sem-loja@exemplo.com',
      roleCode: 'attendant',
      storeIds: [],
    }),
  );

  const userLink = linkEmployeeAccessSchema.parse({ userId: EMP_ID });
  assert.equal('userId' in userLink && userLink.userId, EMP_ID);
  const invLink = linkEmployeeAccessSchema.parse({ invitationId: ADV_ID });
  assert.equal('invitationId' in invLink && invLink.invitationId, ADV_ID);

  assert.equal(
    updateEmployeeAccessSchema.parse({
      roleCode: 'attendant',
      storeIds: [],
      status: 'revoked',
    }).status,
    'revoked',
  );

  assert.equal(
    offboardEmployeeSchema.parse({ terminatedAt: '2026-12-28' }).revokeAccess,
    true,
  );

  assert.equal(
    listEmployeesQuerySchema.parse({ accessStatus: 'invite_pending' }).accessStatus,
    'invite_pending',
  );
});

test('createEmployeeEntrySchema rejects inverted reference dates and zero amounts', () => {
  assert.throws(() =>
    createEmployeeEntrySchema.parse({
      employeeId: EMP_ID,
      entryType: 'daily_work',
      competenceDate: '2026-12-15',
      referenceStart: '2026-12-16',
      referenceEnd: '2026-12-15',
      unitAmountCents: 10000,
      description: 'Diária sábado',
      idempotencyKey: IDEMP_KEY,
    }),
  );
  assert.throws(() =>
    createEmployeeEntrySchema.parse({
      employeeId: EMP_ID,
      entryType: 'bonus',
      competenceDate: '2026-12-15',
      unitAmountCents: 0,
      description: 'Bônus',
      idempotencyKey: IDEMP_KEY,
    }),
  );
});

test('createEmployeeAdvanceSchema and approveSettlementSchema enforce positive values and idempotency', () => {
  const adv = createEmployeeAdvanceSchema.parse({
    employeeId: EMP_ID,
    amountCents: 10000,
    competenceDate: '2026-12-15',
    dueDate: '2026-12-15',
    description: 'Vale adiantamento',
    idempotencyKey: IDEMP_KEY,
  });
  assert.equal(adv.advanceType, 'advance');

  const settlement = approveSettlementSchema.parse({
    employeeId: EMP_ID,
    periodType: 'weekly',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-14',
    competenceDate: '2026-12-14',
    dueDate: '2026-12-16',
    entryIds: [ENTRY_ID],
    advanceOffsets: [{ advanceId: ADV_ID, amountCents: 10000 }],
    idempotencyKey: IDEMP_KEY,
  });
  assert.equal(settlement.advanceOffsets.length, 1);

  assert.throws(() =>
    approveSettlementSchema.parse({
      employeeId: EMP_ID,
      periodType: 'weekly',
      periodStart: '2026-12-20',
      periodEnd: '2026-12-14',
      competenceDate: '2026-12-14',
      dueDate: '2026-12-16',
      entryIds: [ENTRY_ID],
      idempotencyKey: IDEMP_KEY,
    }),
  );

  assert.throws(() =>
    paySettlementSchema.parse({
      amountCents: -100,
      paymentMethod: 'pix',
      idempotencyKey: IDEMP_KEY,
    }),
  );
});

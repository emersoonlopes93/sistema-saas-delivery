import test from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ConflictException, NotFoundException, InternalServerErrorException } from '@nestjs/common';
import { TenantsService } from './modules/tenants/tenants.service.js';
import { StoresService, mergeAddress, assertValidMergedAddress } from './modules/stores/stores.service.js';
import {
  updateTenantInputSchema,
  updateStoreInputSchema,
  isValidCPF,
  isValidCNPJ,
  normalizeBrazilianPhone,
  normalizeCEP,
} from '@saas/contracts';

const VALID_CNPJ_1 = '11.222.333/0001-81';
const VALID_CNPJ_2 = '12.345.678/0001-95';
const VALID_CPF = '529.982.247-25';
const VALID_TS = '2026-11-08T12:00:00.000000+00:00';

test('TenantsService.getDetails: company fields do not depend on ambiguous billing relationships', async () => {
  const tenant = { id: 'tenant', name: 'Empresa', slug: 'empresa', document: null, status: 'active', created_at: VALID_TS, updated_at: VALID_TS };
  let embedded = false;
  const chain: any = { select: (columns: string) => { embedded = columns.includes('('); return chain; }, eq: () => chain,
    maybeSingle: async () => embedded ? { data: null, error: { code: 'PGRST201' } } : { data: tenant, error: null } };
  const service = new TenantsService({ getAdminClient: () => ({ from: () => chain }) } as any);
  assert.deepEqual(await service.getDetails(tenant.id), tenant);
});

test('TenantsService.getDetails: only absent tenant is 404; database failures are sanitized 500', async () => {
  let result: any = { data: null, error: null };
  const chain: any = { select: () => chain, eq: () => chain, maybeSingle: async () => result };
  const service = new TenantsService({ getAdminClient: () => ({ from: () => chain }) } as any);
  const logged: string[] = [];
  (service as any).logger.error = (message: string) => logged.push(message);
  await assert.rejects(service.getDetails('absent'), NotFoundException);
  result = { data: null, error: { code: 'PGRST201', message: 'sensitive diagnostic', details: 'private payload' } };
  await assert.rejects(service.getDetails('existing'), (err: any) => err instanceof InternalServerErrorException && err.message === 'Erro ao consultar empresa');
  assert.deepEqual(logged, ['Falha ao consultar empresa (PGRST201)']);
});

test('BR Validators: CPF, CNPJ, Phone and CEP validate and normalize accurately', () => {
  assert.equal(isValidCNPJ(VALID_CNPJ_1), true);
  assert.equal(isValidCNPJ(VALID_CNPJ_2), true);
  assert.equal(isValidCNPJ('11.111.111/1111-11'), false);
  assert.equal(isValidCNPJ('11.222.333/0001-99'), false);

  assert.equal(isValidCPF(VALID_CPF), true);
  assert.equal(isValidCPF('000.000.000-00'), false);
  assert.equal(isValidCPF('529.982.247-00'), false);

  assert.equal(normalizeBrazilianPhone('(11) 98765-4321'), '11987654321');
  assert.equal(normalizeBrazilianPhone('+55 11 3333-4444'), '1133334444');
  assert.equal(normalizeBrazilianPhone('12345'), null);
  assert.equal(normalizeBrazilianPhone('01198765432'), null);

  assert.equal(normalizeCEP('01310100'), '01310-100');
  assert.equal(normalizeCEP('01310-100'), '01310-100');
  assert.equal(normalizeCEP('123'), null);
});

test('Zod Contracts: updateTenantInputSchema enforces partial semantics, expectedUpdatedAt and strict keys', () => {
  // Full valid payload
  const valid = updateTenantInputSchema.safeParse({
    name: 'Restaurante Exemplo Ltda',
    document: VALID_CNPJ_1,
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.equal(valid.data.name, 'Restaurante Exemplo Ltda');
    assert.equal(valid.data.document, '11222333000181');
    assert.equal(valid.data.expectedUpdatedAt, VALID_TS);
  }

  // Partial: only name (document omitted -> undefined, preserving current DB value)
  const onlyName = updateTenantInputSchema.safeParse({
    name: 'Apenas Nome',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(onlyName.success, true);
  if (onlyName.success) {
    assert.equal(onlyName.data.name, 'Apenas Nome');
    assert.equal(onlyName.data.document, undefined);
  }

  // Partial: only document=null (explicit clear, name omitted -> undefined)
  const clearDoc = updateTenantInputSchema.safeParse({
    document: null,
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(clearDoc.success, true);
  if (clearDoc.success) {
    assert.equal(clearDoc.data.name, undefined);
    assert.equal(clearDoc.data.document, null);
  }

  // Missing expectedUpdatedAt -> rejected
  const missingVersion = updateTenantInputSchema.safeParse({
    name: 'Empresa Sem Versao',
  });
  assert.equal(missingVersion.success, false);

  // Invalid document check digits -> rejected
  const badDoc = updateTenantInputSchema.safeParse({
    name: 'Empresa Doc Invalido',
    document: '11.222.333/0001-00',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(badDoc.success, false);

  // Unknown / forbidden fields (slug, status) -> strictly rejected
  const forbiddenSlug = updateTenantInputSchema.safeParse({
    name: 'Empresa Hack',
    slug: 'novo-slug-proibido',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(forbiddenSlug.success, false);

  const forbiddenStatus = updateTenantInputSchema.safeParse({
    name: 'Empresa Hack',
    status: 'suspended',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(forbiddenStatus.success, false);

  // Empty patch (no mutable field provided) -> rejected
  const emptyPatch = updateTenantInputSchema.safeParse({
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(emptyPatch.success, false);
});

test('Zod Contracts: updateStoreInputSchema enforces partial semantics, never invents city/state and rejects unknown keys', () => {
  // Full valid payload
  const valid = updateStoreInputSchema.safeParse({
    name: 'Filial Centro',
    phone: '(11) 98765-4321',
    document: VALID_CNPJ_2,
    address: {
      street: 'Av. Paulista',
      number: '1000',
      complement: 'Sala 101',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
      state: 'sp',
      zipCode: '01310100',
    },
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.equal(valid.data.name, 'Filial Centro');
    assert.equal(valid.data.phone, '11987654321');
    assert.equal(valid.data.document, '12345678000195');
    assert.equal(valid.data.address?.city, 'São Paulo');
    assert.equal(valid.data.address?.state, 'SP');
    assert.equal(valid.data.address?.zipCode, '01310-100');
  }

  // Partial: only street in address (does NOT require or invent city or state)
  const partialAddress = updateStoreInputSchema.safeParse({
    address: { street: 'Rua Augusta' },
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(partialAddress.success, true);
  if (partialAddress.success) {
    assert.equal(partialAddress.data.name, undefined);
    assert.equal(partialAddress.data.phone, undefined);
    assert.equal(partialAddress.data.document, undefined);
    assert.equal(partialAddress.data.address?.street, 'Rua Augusta');
    assert.equal(partialAddress.data.address?.city, undefined);
    assert.equal(partialAddress.data.address?.state, undefined);
  }

  // Missing expectedUpdatedAt -> rejected
  const noVersion = updateStoreInputSchema.safeParse({
    name: 'Filial Sem Versao',
  });
  assert.equal(noVersion.success, false);

  // Forbidden fields (slug, status, tenant_id) -> rejected
  const forbiddenStoreField = updateStoreInputSchema.safeParse({
    name: 'Filial',
    slug: 'slug-hack',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(forbiddenStoreField.success, false);

  // Invalid UF -> rejected
  const badUf = updateStoreInputSchema.safeParse({
    address: { state: 'XX' },
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(badUf.success, false);
});

test('store settings accept bounded minimum and preparation without unrelated fields', () => {
  const parse = (settings: unknown) => updateStoreInputSchema.safeParse({ expectedUpdatedAt: VALID_TS, settings });
  assert.equal(parse({ minOrderAmount: 0, defaultPrepTimeMinutes: 30 }).success, true);
  assert.equal(parse({ minOrderAmount: 12.34 }).success, true);
  for (const settings of [{ minOrderAmount: -1 }, { minOrderAmount: 1.001 }, { defaultPrepTimeMinutes: 0 }, { defaultPrepTimeMinutes: 1441 }, { timezone: 'UTC' }, {}]) {
    assert.equal(parse(settings).success, false);
  }
});

test('TenantsService.updateTenant: partial update preserves existing document and masks PII in audit log', async () => {
  const auditLogs: any[] = [];
  let capturedPatch: any = null;
  const currentTenant = {
    id: 't-123',
    name: 'Nome Antigo',
    slug: 'slug-antigo',
    document: '11222333000181',
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: VALID_TS,
  };

  const fakeAdmin = {
    from(table: string) {
      if (table === 'tenants') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: currentTenant, error: null }),
            }),
          }),
          update: (payload: any) => {
            capturedPatch = payload;
            return {
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({
                      data: {
                        ...currentTenant,
                        ...payload,
                        updated_at: '2026-11-08T12:05:00.000000+00:00',
                      },
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          },
        };
      }
      if (table === 'audit_logs') {
        return {
          insert: async (entry: any) => {
            auditLogs.push(entry);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (fnName: string) =>
      fnName === 'is_operational_user_eligible' ? { data: true, error: null } : { data: null, error: null },
  };

  const service = new TenantsService({ getAdminClient: () => fakeAdmin } as any);
  const result = await service.updateTenant('t-123', 'user-abc', {
    name: 'Nome Novo Preservando Doc',
    expectedUpdatedAt: VALID_TS,
  });

  // Document was omitted in input, so patch must NOT contain document
  assert.deepEqual(capturedPatch, { name: 'Nome Novo Preservando Doc' });
  assert.equal(result.name, 'Nome Novo Preservando Doc');
  assert.equal(result.document, '11222333000181');
  assert.deepEqual(result.audit, { recorded: true });
  assert.equal(auditLogs.length, 1);
  assert.deepEqual(auditLogs[0].new_values.changed_fields, ['name']);
  assert.equal(auditLogs[0].old_values.document, undefined);
});

test('TenantsService.updateTenant: audit insertion failure does not fail the already committed update and reports audit.recorded=false', async () => {
  const currentTenant = {
    id: 't-123',
    name: 'Empresa A',
    slug: 'empresa-a',
    document: '11222333000181',
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: VALID_TS,
  };

  const fakeAdmin = {
    from(table: string) {
      if (table === 'tenants') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: currentTenant, error: null }),
            }),
          }),
          update: (payload: any) => ({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  maybeSingle: async () => ({
                    data: { ...currentTenant, ...payload, updated_at: '2026-11-08T13:00:00Z' },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'audit_logs') {
        return {
          insert: async () => ({ error: { code: '23503', message: 'audit failure simulated' } }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (fnName: string) =>
      fnName === 'is_operational_user_eligible' ? { data: true, error: null } : { data: null, error: null },
  };

  const service = new TenantsService({ getAdminClient: () => fakeAdmin } as any);
  const result = await service.updateTenant('t-123', 'user-abc', {
    document: '12345678000195',
    expectedUpdatedAt: VALID_TS,
  });

  assert.equal(result.document, '12345678000195');
  assert.deepEqual(result.audit, { recorded: false });
});

test('TenantsService.updateTenant: throws NotFoundException when tenant does not exist', async () => {
  const fakeAdmin = {
    from() {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      };
    },
  };

  const service = new TenantsService({ getAdminClient: () => fakeAdmin } as any);
  await assert.rejects(
    () => service.updateTenant('t-missing', 'user-abc', { name: 'Teste', expectedUpdatedAt: VALID_TS }),
    NotFoundException
  );
});

test('TenantsService.updateTenant: throws ConflictException when expectedUpdatedAt differs or concurrent race occurs', async () => {
  const currentTenant = {
    id: 't-123',
    name: 'Nome Antigo',
    slug: 'slug-antigo',
    document: null,
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-05T10:00:00.000000+00:00',
  };

  let simulateConcurrentZeroRows = false;

  const fakeAdmin = {
    from() {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: currentTenant, error: null }),
          }),
        }),
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: simulateConcurrentZeroRows ? null : currentTenant,
                  error: null,
                }),
              }),
            }),
          }),
        }),
      };
    },
  };

  const service = new TenantsService({ getAdminClient: () => fakeAdmin } as any);

  // 1. Stale version on pre-check
  await assert.rejects(
    () =>
      service.updateTenant('t-123', 'user-abc', {
        name: 'Nome Novo',
        expectedUpdatedAt: '2026-11-01T00:00:00.000000+00:00',
      }),
    (err: any) => err instanceof ConflictException && err.message.includes('alterada por outro operador')
  );

  // 2. Concurrent update between SELECT and conditional UPDATE
  simulateConcurrentZeroRows = true;
  await assert.rejects(
    () =>
      service.updateTenant('t-123', 'user-abc', {
        name: 'Nome Novo',
        expectedUpdatedAt: '2026-11-05T10:00:00.000000+00:00',
      }),
    (err: any) => err instanceof ConflictException && err.message.includes('alterada por outro operador')
  );
});

test('StoresService.update & mergeAddress: partial update preserves untouched fields and merges address keys safely', async () => {
  // Direct unit check on mergeAddress
  const existingAddr = {
    street: 'Rua A',
    number: '10',
    complement: 'Fundos',
    neighborhood: 'Centro',
    city: 'Curitiba',
    state: 'PR',
    zipCode: '80000-000',
  };
  const merged = mergeAddress(existingAddr, { number: '25', complement: null });
  assert.deepEqual(merged, {
    street: 'Rua A',
    number: '25',
    neighborhood: 'Centro',
    city: 'Curitiba',
    state: 'PR',
    zipCode: '80000-000',
  });
  assert.equal(mergeAddress(existingAddr, null), null);

  const auditLogs: any[] = [];
  let capturedPatch: any = null;
  const currentStore = {
    id: 's-123',
    tenant_id: 't-123',
    name: 'Loja Antiga',
    slug: 'loja-antiga',
    phone: '11999990000',
    document: '12345678000195',
    address: existingAddr,
    settings: {},
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: VALID_TS,
  };

  const fakeAdmin = {
    from(table: string) {
      if (table === 'stores') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: currentStore, error: null }),
              }),
            }),
          }),
          update: (payload: any) => {
            capturedPatch = payload;
            return {
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      maybeSingle: async () => ({
                        data: { ...currentStore, ...payload, updated_at: '2026-11-08T14:00:00Z' },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          },
        };
      }
      if (table === 'audit_logs') {
        return {
          insert: async (entry: any) => {
            auditLogs.push(entry);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (fnName: string) =>
      fnName === 'is_operational_user_eligible' ? { data: true, error: null } : { data: null, error: null },
  };

  const service = new StoresService({ getAdminClient: () => fakeAdmin } as any);
  const result = await service.update('t-123', 's-123', 'user-abc', {
    address: { number: '99' },
    expectedUpdatedAt: VALID_TS,
  });

  // Only address was sent; name, phone and document must not be touched in patch
  assert.deepEqual(Object.keys(capturedPatch), ['address']);
  assert.equal(result.name, 'Loja Antiga');
  assert.equal(result.phone, '11999990000');
  assert.equal(result.document, '12345678000195');
  assert.equal(result.address.street, 'Rua A');
  assert.equal(result.address.number, '99');
  assert.equal(result.address.city, 'Curitiba');
  assert.deepEqual(result.audit, { recorded: true });
  assert.equal(auditLogs.length, 1);
  // Audit minimizes PII: only logs changed keys for address, not full street/number values
  assert.deepEqual(auditLogs[0].new_values.address_changed_keys, ['number']);
  assert.equal(auditLogs[0].new_values.address, undefined);

  // Merged address integrity check: removing city or state when other address keys remain -> BadRequestException
  assert.throws(
    () => assertValidMergedAddress(mergeAddress(existingAddr, { city: null })),
    (err: any) => err instanceof BadRequestException && err.message.includes('cidade e UF')
  );
  assert.throws(
    () => assertValidMergedAddress(mergeAddress(existingAddr, { state: null })),
    (err: any) => err instanceof BadRequestException && err.message.includes('cidade e UF')
  );
  // Clearing the entire address to null is valid
  assert.doesNotThrow(() => assertValidMergedAddress(null));

  await assert.rejects(
    () =>
      service.update('t-123', 's-123', 'user-abc', {
        address: { city: null },
        expectedUpdatedAt: VALID_TS,
      }),
    BadRequestException
  );
});

test('StoresService.update: legacy 8- or 9-digit phone is preserved when updating only name or address, while explicit invalid phone is rejected', async () => {
  const storeWithLegacy8DigitPhone = {
    id: 's-legacy-8',
    tenant_id: 't-123',
    name: 'Loja Legada 8 Digitos',
    slug: 'loja-legada-8',
    phone: '33334444', // legacy 8-digit phone without DDD
    document: '12345678000195',
    address: { city: 'Campinas', state: 'SP' },
    settings: {},
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: VALID_TS,
  };

  let capturedPatch: any = null;
  const fakeAdmin = {
    from(table: string) {
      if (table === 'stores') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: storeWithLegacy8DigitPhone, error: null }),
              }),
            }),
          }),
          update: (payload: any) => {
            capturedPatch = payload;
            return {
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      maybeSingle: async () => ({
                        data: { ...storeWithLegacy8DigitPhone, ...payload, updated_at: '2026-11-08T14:30:00Z' },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          },
        };
      }
      if (table === 'audit_logs') {
        return { insert: async () => ({ error: null }) };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (fnName: string) =>
      fnName === 'is_operational_user_eligible' ? { data: true, error: null } : { data: null, error: null },
  };

  const service = new StoresService({ getAdminClient: () => fakeAdmin } as any);

  // 1. Store with legacy 8-digit phone updating ONLY name -> succeeds and preserves legacy phone
  const parsedNameOnly = updateStoreInputSchema.safeParse({
    name: 'Loja Legada Renomeada',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(parsedNameOnly.success, true);
  if (parsedNameOnly.success) {
    const res1 = await service.update('t-123', 's-legacy-8', 'user-abc', parsedNameOnly.data);
    assert.deepEqual(capturedPatch, { name: 'Loja Legada Renomeada' });
    assert.equal(res1.name, 'Loja Legada Renomeada');
    assert.equal(res1.phone, '33334444');
    assert.equal(res1.document, '12345678000195');
  }

  // 2. Explicit modification of phone to an invalid value (8 or 9 digits without DDD) -> rejected
  const invalid8DigitPhone = updateStoreInputSchema.safeParse({
    phone: '33334444',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(invalid8DigitPhone.success, false);

  const invalid9DigitPhone = updateStoreInputSchema.safeParse({
    phone: '988887777',
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(invalid9DigitPhone.success, false);

  // 3. Updating address without modifying other commercial data (name, legacy phone, document preserved)
  const parsedAddressOnly = updateStoreInputSchema.safeParse({
    address: { street: 'Av. Brasil', number: '500', city: 'Campinas', state: 'SP' },
    expectedUpdatedAt: VALID_TS,
  });
  assert.equal(parsedAddressOnly.success, true);
  if (parsedAddressOnly.success) {
    const res3 = await service.update('t-123', 's-legacy-8', 'user-abc', parsedAddressOnly.data);
    assert.deepEqual(Object.keys(capturedPatch), ['address']);
    assert.equal(res3.name, 'Loja Legada 8 Digitos');
    assert.equal(res3.phone, '33334444');
    assert.equal(res3.document, '12345678000195');
    assert.equal(res3.address.street, 'Av. Brasil');
    assert.equal(res3.address.number, '500');
  }
});

test('StoresService.update: throws NotFoundException if store not found in tenant and ConflictException on stale version', async () => {
  const currentStore = {
    id: 's-123',
    tenant_id: 't-123',
    name: 'Loja',
    slug: 'loja',
    phone: '11999990000',
    document: null,
    address: null,
    settings: {},
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-05T10:00:00.000000+00:00',
  };

  let found = false;
  const fakeAdmin = {
    from() {
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: found ? currentStore : null, error: null }),
            }),
          }),
        }),
      };
    },
  };

  const service = new StoresService({ getAdminClient: () => fakeAdmin } as any);
  await assert.rejects(
    () => service.update('t-other', 's-123', 'user-abc', { name: 'Hack', expectedUpdatedAt: VALID_TS }),
    NotFoundException
  );

  found = true;
  await assert.rejects(
    () =>
      service.update('t-123', 's-123', 'user-abc', {
        name: 'Loja',
        expectedUpdatedAt: '2026-11-01T00:00:00.000000+00:00',
      }),
    (err: any) => err instanceof ConflictException && err.message.includes('alterada por outro operador')
  );
});

test('HTTP Pipeline & Real NestJS Guards: enforces RBAC, cross-tenant/cross-store isolation, URL param tampering and strict payload rules', async () => {
  const { Test } = await import('@nestjs/testing');
  const { TenantsController } = await import('./modules/tenants/tenants.controller.js');
  const { StoresController } = await import('./modules/stores/stores.controller.js');
  const { SupabaseService } = await import('./core/supabase/supabase.service.js');
  const { AuthGuard } = await import('./core/guards/auth.guard.js');
  const { TenantGuard } = await import('./core/guards/tenant.guard.js');
  const { StoreGuard } = await import('./core/guards/store.guard.js');
  const { PermissionsGuard } = await import('./core/guards/permissions.guard.js');

  const TENANT_1 = '11111111-1111-4111-8111-111111111111';
  const TENANT_2 = '22222222-2222-4222-8222-222222222222';
  const STORE_1A = 'aaaa1111-1111-4111-8111-111111111111';
  const STORE_1B = 'bbbb1111-1111-4111-8111-111111111111';
  const STORE_2A = 'cccc2222-2222-4222-8222-222222222222';

  const usersByToken: Record<string, { id: string; email: string }> = {
    'token-owner': { id: 'u-owner', email: 'owner@test.local' },
    'token-admin': { id: 'u-admin', email: 'admin@test.local' },
    'token-attendant': { id: 'u-attendant', email: 'attendant@test.local' },
  };

  const memberships: Record<string, { role: string; status: string }> = {
    [`${TENANT_1}:u-owner`]: { role: 'owner', status: 'active' },
    [`${TENANT_1}:u-admin`]: { role: 'admin', status: 'active' },
    [`${TENANT_1}:u-attendant`]: { role: 'attendant', status: 'active' },
    [`${TENANT_2}:u-owner-2`]: { role: 'owner', status: 'active' },
  };

  const storesDb: Record<string, any> = {
    [STORE_1A]: {
      id: STORE_1A,
      tenant_id: TENANT_1,
      name: 'Matriz 1A',
      slug: 'matriz-1a',
      phone: '11999990001',
      document: null,
      address: { city: 'São Paulo', state: 'SP' },
      status: 'active',
      created_at: VALID_TS,
      updated_at: VALID_TS,
    },
    [STORE_1B]: {
      id: STORE_1B,
      tenant_id: TENANT_1,
      name: 'Filial 1B',
      slug: 'filial-1b',
      phone: '11999990002',
      document: null,
      address: null,
      status: 'active',
      created_at: VALID_TS,
      updated_at: VALID_TS,
    },
    [STORE_2A]: {
      id: STORE_2A,
      tenant_id: TENANT_2,
      name: 'Loja Outro Tenant',
      slug: 'loja-outro-tenant',
      phone: '21999990003',
      document: null,
      address: null,
      status: 'active',
      created_at: VALID_TS,
      updated_at: VALID_TS,
    },
  };

  const tenantsDb: Record<string, any> = {
    [TENANT_1]: {
      id: TENANT_1,
      name: 'Empresa Primária',
      slug: 'empresa-primaria',
      document: '11222333000181',
      status: 'active',
      created_at: VALID_TS,
      updated_at: VALID_TS,
    },
  };

  const mockAdminClient = {
    from(table: string) {
      if (table === 'tenant_memberships') {
        const filters: Record<string, string> = {};
        return {
          select() { return this; },
          eq(col: string, val: string) { filters[col] = val; return this; },
          single: async () => {
            const m = memberships[`${filters.tenant_id}:${filters.user_id}`];
            if (!m) return { data: null, error: { message: 'not found' } };
            return {
              data: {
                tenant_id: filters.tenant_id,
                status: m.status,
                roles: { code: m.role },
                tenants: { id: filters.tenant_id, name: 'Empresa', slug: 'emp', status: 'active' },
              },
              error: null,
            };
          },
        };
      }
      if (table === 'store_memberships') {
        const filters: Record<string, string> = {};
        return {
          select() { return this; },
          eq(col: string, val: string) { filters[col] = val; return this; },
          maybeSingle: async () => {
            if (filters.user_id === 'u-attendant' && filters.store_id === STORE_1A) {
              return { data: { id: 'sm-1' }, error: null };
            }
            return { data: null, error: null };
          },
        };
      }
      if (table === 'tenants') {
        const filters: Record<string, string> = {};
        let updatePayload: any = null;
        return {
          select() { return this; },
          update(p: any) { updatePayload = p; return this; },
          eq(col: string, val: string) { filters[col] = val; return this; },
          maybeSingle: async () => {
            const t = tenantsDb[filters.id];
            if (!t) return { data: null, error: null };
            if (updatePayload) {
              if (filters.updated_at && t.updated_at !== filters.updated_at) {
                return { data: null, error: null };
              }
              Object.assign(t, updatePayload, { updated_at: '2026-11-08T15:00:00.000000+00:00' });
            }
            return { data: { ...t }, error: null };
          },
        };
      }
      if (table === 'stores') {
        const filters: Record<string, string> = {};
        let updatePayload: any = null;
        const builder = {
          select() { return builder; },
          update(p: any) { updatePayload = p; return builder; },
          eq(col: string, val: string) { filters[col] = val; return builder; },
          single: async () => {
            const s = storesDb[filters.id];
            if (!s || (filters.tenant_id && s.tenant_id !== filters.tenant_id)) {
              return { data: null, error: { message: 'not found' } };
            }
            return { data: { ...s }, error: null };
          },
          maybeSingle: async () => {
            const s = storesDb[filters.id];
            if (!s || (filters.tenant_id && s.tenant_id !== filters.tenant_id)) {
              return { data: null, error: null };
            }
            if (updatePayload) {
              if (filters.updated_at && s.updated_at !== filters.updated_at) {
                return { data: null, error: null };
              }
              Object.assign(s, updatePayload, { updated_at: '2026-11-08T16:00:00.000000+00:00' });
            }
            return { data: { ...s }, error: null };
          },
        };
        return builder;
      }
      if (table === 'audit_logs') {
        return { insert: async () => ({ error: null }) };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (fnName: string) =>
      fnName === 'is_operational_user_eligible' ? { data: true, error: null } : { data: null, error: null },
  };

  const moduleRef = await Test.createTestingModule({
    controllers: [TenantsController, StoresController],
    providers: [
      TenantsService,
      StoresService,
      AuthGuard,
      TenantGuard,
      StoreGuard,
      PermissionsGuard,
      {
        provide: SupabaseService,
        useValue: {
          validateUserToken: async (token: string) => usersByToken[token] ?? null,
          getAdminClient: () => mockAdminClient,
          getClientForUser: () => mockAdminClient,
        },
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  await app.listen(0);
  const baseUrl = await app.getUrl();

  try {
    // 1. Admin CANNOT update tenant (403 Forbidden)
    const ownerRead = await fetch(`${baseUrl}/api/tenants/current`, { headers: {
      Authorization: 'Bearer token-owner', 'x-tenant-id': TENANT_1,
    } });
    assert.equal(ownerRead.status, 200);
    assert.equal((await ownerRead.json() as any).id, TENANT_1);
    const deniedRead = await fetch(`${baseUrl}/api/tenants/current`, { headers: {
      Authorization: 'Bearer token-owner', 'x-tenant-id': TENANT_2,
    } });
    assert.equal(deniedRead.status, 403);
    const adminTenantRes = await fetch(`${baseUrl}/api/tenants/current`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
        'x-tenant-id': TENANT_1,
      },
      body: JSON.stringify({ name: 'Tentativa Admin', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(adminTenantRes.status, 403);
    assert.equal(tenantsDb[TENANT_1].name, 'Empresa Primária');

    // 2. Owner CAN update tenant (200 OK)
    const ownerTenantRes = await fetch(`${baseUrl}/api/tenants/current`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-owner',
        'x-tenant-id': TENANT_1,
      },
      body: JSON.stringify({ name: 'Empresa Alterada Pelo Owner', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(ownerTenantRes.status, 200);
    const ownerTenantBody: any = await ownerTenantRes.json();
    assert.equal(ownerTenantBody.name, 'Empresa Alterada Pelo Owner');
    assert.equal(ownerTenantBody.document, '11222333000181'); // Preserved!

    // 3. Attendant (without store:update) CANNOT update store (403 Forbidden)
    const attendantStoreRes = await fetch(`${baseUrl}/api/stores/${STORE_1A}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-attendant',
        'x-tenant-id': TENANT_1,
        'x-store-id': STORE_1A,
      },
      body: JSON.stringify({ name: 'Hack Attendant', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(attendantStoreRes.status, 403);

    // 4. URL parameter tampering: active x-store-id is STORE_1A, but URL targets STORE_1B -> 403 Forbidden
    const urlTamperRes = await fetch(`${baseUrl}/api/stores/${STORE_1B}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
        'x-tenant-id': TENANT_1,
        'x-store-id': STORE_1A,
      },
      body: JSON.stringify({ name: 'Tentativa Alterar Outra Loja Pelo Param', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(urlTamperRes.status, 403);
    assert.equal(storesDb[STORE_1B].name, 'Filial 1B');

    // 5. Cross-tenant header -> 403 Forbidden
    const crossTenantRes = await fetch(`${baseUrl}/api/stores/${STORE_2A}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-owner',
        'x-tenant-id': TENANT_2,
        'x-store-id': STORE_2A,
      },
      body: JSON.stringify({ name: 'Hack Cross Tenant', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(crossTenantRes.status, 403);
    assert.equal(storesDb[STORE_2A].name, 'Loja Outro Tenant');

    // 6. Store of another tenant under primary tenant header -> 403 Forbidden & unmodified
    const foreignStoreRes = await fetch(`${baseUrl}/api/stores/${STORE_2A}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-owner',
        'x-tenant-id': TENANT_1,
        'x-store-id': STORE_2A,
      },
      body: JSON.stringify({ name: 'Hack Foreign Store', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(foreignStoreRes.status, 403);
    assert.equal(storesDb[STORE_2A].name, 'Loja Outro Tenant');

    // 7. Forbidden fields (slug, status) -> 400 Bad Request & not persisted
    const forbiddenFieldsRes = await fetch(`${baseUrl}/api/stores/${STORE_1A}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
        'x-tenant-id': TENANT_1,
        'x-store-id': STORE_1A,
      },
      body: JSON.stringify({
        name: 'Matriz 1A',
        slug: 'slug-hackeado',
        status: 'inactive',
        expectedUpdatedAt: VALID_TS,
      }),
    });
    assert.equal(forbiddenFieldsRes.status, 400);
    assert.equal(storesDb[STORE_1A].slug, 'matriz-1a');

    // 8. Authorized Admin CAN update store (200 OK) and subsequent stale request gets 409 Conflict
    const adminStoreRes = await fetch(`${baseUrl}/api/stores/${STORE_1A}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
        'x-tenant-id': TENANT_1,
        'x-store-id': STORE_1A,
      },
      body: JSON.stringify({ name: 'Matriz 1A Atualizada Pelo Admin', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(adminStoreRes.status, 200);

    const staleStoreRes = await fetch(`${baseUrl}/api/stores/${STORE_1A}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-admin',
        'x-tenant-id': TENANT_1,
        'x-store-id': STORE_1A,
      },
      body: JSON.stringify({ name: 'Tentativa Com Versao Antiga', expectedUpdatedAt: VALID_TS }),
    });
    assert.equal(staleStoreRes.status, 409);
    assert.equal(storesDb[STORE_1A].name, 'Matriz 1A Atualizada Pelo Admin');
  } finally {
    await app.close();
  }
});

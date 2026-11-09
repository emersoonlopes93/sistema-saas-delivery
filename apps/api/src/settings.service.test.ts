import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { TenantsService } from './modules/tenants/tenants.service.js';
import { StoresService } from './modules/stores/stores.service.js';
import { updateTenantInputSchema, updateStoreInputSchema } from '@saas/contracts';

test('Zod Contracts: updateTenantInputSchema validates properly', () => {
  // Valid payload
  const valid = updateTenantInputSchema.safeParse({
    name: 'Restaurante Exemplo Ltda',
    document: '12.345.678/0001-90',
    expectedUpdatedAt: '2026-11-08T12:00:00.000Z',
  });
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.equal(valid.data.name, 'Restaurante Exemplo Ltda');
    assert.equal(valid.data.document, '12.345.678/0001-90');
    assert.equal(valid.data.expectedUpdatedAt, '2026-11-08T12:00:00.000Z');
  }

  // Name too short
  const tooShort = updateTenantInputSchema.safeParse({ name: 'A' });
  assert.equal(tooShort.success, false);

  // Empty document transforms to null
  const emptyDoc = updateTenantInputSchema.safeParse({ name: 'Empresa Teste', document: '   ' });
  assert.equal(emptyDoc.success, true);
  if (emptyDoc.success) {
    assert.equal(emptyDoc.data.document, null);
  }
});

test('Zod Contracts: updateStoreInputSchema validates properly', () => {
  // Valid payload
  const valid = updateStoreInputSchema.safeParse({
    name: 'Filial Centro',
    phone: '(11) 98765-4321',
    document: '12.345.678/0002-71',
    address: {
      street: 'Av. Paulista',
      number: '1000',
      complement: 'Sala 101',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
      state: 'SP',
      zipCode: '01310-100',
    },
    expectedUpdatedAt: '2026-11-08T12:00:00.000Z',
  });
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.equal(valid.data.name, 'Filial Centro');
    assert.equal(valid.data.phone, '(11) 98765-4321');
    assert.equal(valid.data.address?.city, 'São Paulo');
    assert.equal(valid.data.address?.state, 'SP');
  }

  // Missing phone or phone too short
  const invalidPhone = updateStoreInputSchema.safeParse({ name: 'Filial', phone: '123' });
  assert.equal(invalidPhone.success, false);

  // Empty document transforms to null
  const emptyDoc = updateStoreInputSchema.safeParse({ name: 'Filial', phone: '11999998888', document: '' });
  assert.equal(emptyDoc.success, true);
  if (emptyDoc.success) {
    assert.equal(emptyDoc.data.document, null);
  }
});

test('TenantsService.updateTenant: successfully updates tenant and creates audit log', async () => {
  const auditLogs: any[] = [];
  const currentTenant = {
    id: 't-123',
    name: 'Nome Antigo',
    slug: 'slug-antigo',
    document: null,
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
  };
  const updatedTenant = {
    ...currentTenant,
    name: 'Nome Novo',
    document: '12345678901',
    updated_at: '2026-11-08T12:00:00Z',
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
                  maybeSingle: async () => ({ data: updatedTenant, error: null }),
                }),
              }),
            }),
          }),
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
  };

  const service = new TenantsService({
    getAdminClient: () => fakeAdmin,
  } as any);

  const res = await service.updateTenant('t-123', 'user-abc', {
    name: 'Nome Novo',
    document: '12345678901',
    expectedUpdatedAt: '2026-11-01T00:00:00Z',
  });

  assert.equal(res.name, 'Nome Novo');
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].action, 'TENANT_UPDATED');
  assert.equal(auditLogs[0].entity_id, 't-123');
  assert.equal(auditLogs[0].old_values.name, 'Nome Antigo');
  assert.equal(auditLogs[0].new_values.name, 'Nome Novo');
});

test('TenantsService.updateTenant: throws NotFoundException when tenant does not exist', async () => {
  const fakeAdmin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  };

  const service = new TenantsService({
    getAdminClient: () => fakeAdmin,
  } as any);

  await assert.rejects(
    () => service.updateTenant('t-not-found', 'user-abc', { name: 'Novo Nome' }),
    NotFoundException
  );
});

test('TenantsService.updateTenant: throws ConflictException when expectedUpdatedAt differs', async () => {
  const currentTenant = {
    id: 't-123',
    name: 'Nome Atual',
    updated_at: '2026-11-05T10:00:00Z',
  };

  const fakeAdmin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: currentTenant, error: null }),
        }),
      }),
    }),
  };

  const service = new TenantsService({
    getAdminClient: () => fakeAdmin,
  } as any);

  await assert.rejects(
    () =>
      service.updateTenant('t-123', 'user-abc', {
        name: 'Novo Nome',
        expectedUpdatedAt: '2026-11-01T00:00:00Z', // Outdated timestamp!
      }),
    (err: any) => err instanceof ConflictException && err.message.includes('alterada por outro operador')
  );
});
test('TenantsService.updateTenant: throws ConflictException when concurrent update occurs during execution', async () => {
  const currentTenant = {
    id: 't-123',
    name: 'Nome Atual',
    updated_at: '2026-11-01T00:00:00Z',
  };

  const fakeAdmin = {
    from: (table: string) => {
      if (table === 'tenants') {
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
                  maybeSingle: async () => ({ data: null, error: null }), // Empty update result simulates conflict
                }),
              }),
            }),
          }),
        };
      }
      return {};
    },
  };

  const service = new TenantsService({
    getAdminClient: () => fakeAdmin,
  } as any);

  await assert.rejects(
    () =>
      service.updateTenant('t-123', 'user-abc', {
        name: 'Novo Nome',
        expectedUpdatedAt: '2026-11-01T00:00:00Z',
      }),
    (err: any) => err instanceof ConflictException && err.message.includes('Conflito de concorrência')
  );
});

test('StoresService.update: successfully updates store and creates audit log', async () => {
  const auditLogs: any[] = [];
  const currentStore = {
    id: 's-123',
    tenant_id: 't-123',
    name: 'Loja Matriz',
    slug: 'matriz',
    phone: '11999999999',
    document: null,
    address: null,
    settings: {},
    status: 'active',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
  };
  const updatedStore = {
    ...currentStore,
    name: 'Loja Matriz Principal',
    phone: '11988887777',
    address: { city: 'São Paulo', state: 'SP' },
    updated_at: '2026-11-08T12:00:00Z',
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
          update: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({ data: updatedStore, error: null }),
                  }),
                }),
              }),
            }),
          }),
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
  };

  const service = new StoresService({
    getAdminClient: () => fakeAdmin,
  } as any);

  const res = await service.update('t-123', 's-123', 'user-abc', {
    name: 'Loja Matriz Principal',
    phone: '11988887777',
    address: { city: 'São Paulo', state: 'SP' },
    expectedUpdatedAt: '2026-11-01T00:00:00Z',
  });

  assert.equal(res.name, 'Loja Matriz Principal');
  assert.equal(res.phone, '11988887777');
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].action, 'STORE_UPDATED');
  assert.equal(auditLogs[0].entity_id, 's-123');
});

test('StoresService.update: throws NotFoundException if store not found in tenant', async () => {
  const fakeAdmin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    }),
  };

  const service = new StoresService({
    getAdminClient: () => fakeAdmin,
  } as any);

  await assert.rejects(
    () => service.update('t-123', 's-other', 'user-abc', { name: 'Loja', phone: '11999999999' }),
    NotFoundException
  );
});

test('StoresService.update: throws ConflictException when expectedUpdatedAt differs', async () => {
  const currentStore = {
    id: 's-123',
    tenant_id: 't-123',
    name: 'Loja Matriz',
    updated_at: '2026-11-05T10:00:00Z',
  };

  const fakeAdmin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: currentStore, error: null }),
          }),
        }),
      }),
    }),
  };

  const service = new StoresService({
    getAdminClient: () => fakeAdmin,
  } as any);

  await assert.rejects(
    () =>
      service.update('t-123', 's-123', 'user-abc', {
        name: 'Loja',
        phone: '11999999999',
        expectedUpdatedAt: '2026-11-01T00:00:00Z',
      }),
    (err: any) => err instanceof ConflictException && err.message.includes('alterada por outro operador')
  );
});

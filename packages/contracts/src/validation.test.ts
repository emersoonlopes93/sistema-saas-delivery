import test from 'node:test';
import assert from 'node:assert/strict';
import {
  signUpSchema,
  createTenantSchema,
  createStoreSchema,
  onboardingInputSchema,
} from './index.js';

test('Contracts Validation - signUpSchema', () => {
  const valid = signUpSchema.safeParse({
    fullName: 'Maria Oliveira',
    email: 'maria@restaurante.com',
    password: 'password123',
  });
  assert.equal(valid.success, true);

  const invalidEmail = signUpSchema.safeParse({
    fullName: 'Maria',
    email: 'not-an-email',
    password: '123',
  });
  assert.equal(invalidEmail.success, false);
});

test('Contracts Validation - createTenantSchema requires valid slug', () => {
  const valid = createTenantSchema.safeParse({
    name: 'Pizzaria Bella',
    slug: 'pizzaria-bella',
  });
  assert.equal(valid.success, true);

  const invalidSlug = createTenantSchema.safeParse({
    name: 'Pizzaria Bella',
    slug: 'Pizzaria Com Espaços!',
  });
  assert.equal(invalidSlug.success, false);
});

test('Contracts Validation - createStoreSchema default settings', () => {
  const result = createStoreSchema.safeParse({
    name: 'Loja Centro',
    slug: 'loja-centro',
    phone: '11987654321',
  });
  assert.equal(result.success, true);
});

test('Contracts Validation - onboardingInputSchema wraps tenant and store', () => {
  const payload = {
    tenant: {
      name: 'Sushi House',
      slug: 'sushi-house',
    },
    store: {
      name: 'Unidade Principal',
      slug: 'unidade-principal',
      phone: '11912345678',
    },
  };
  const parsed = onboardingInputSchema.safeParse(payload);
  assert.equal(parsed.success, true);
});

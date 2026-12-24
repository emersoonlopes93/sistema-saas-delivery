import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { Permissions } from '@saas/permissions';
import { CatalogController } from './modules/catalog/catalog.controller.js';
import { resolveEffectiveGroupForProduct } from './modules/catalog/modifier-rules-resolver.js';
import { calculateCatalogPrice } from './modules/catalog/catalog-pricing.js';
import { PERMISSIONS_KEY } from './core/guards/permissions.guard.js';

describe('MVP-17.4 Reusable Modifiers with Per-Product Rules', () => {
  const sharedGroup = {
    id: 'grp-acai',
    name: 'Complementos para açaí',
    description: 'Lista compartilhada',
    min_quantity: 0,
    max_quantity: 3,
    free_quantity: 0,
    max_per_option: 1,
    position: 0,
    active: true,
  };

  const sharedOptions = [
    { id: 'opt-leite', group_id: 'grp-acai', name: 'Leite em pó', price_cents: 300, max_quantity: null, position: 0, active: true },
    { id: 'opt-granola', group_id: 'grp-acai', name: 'Granola', price_cents: 200, max_quantity: null, position: 1, active: true },
    { id: 'opt-nutella', group_id: 'grp-acai', name: 'Nutella', price_cents: 600, max_quantity: null, position: 2, active: true },
  ];

  it('inherits group defaults when per-product overrides are null', () => {
    const eff = resolveEffectiveGroupForProduct(
      sharedGroup,
      { product_id: 'p-330', group_id: 'grp-acai', position: 0, active: true },
      sharedOptions,
      new Map(),
    );
    assert.equal(eff.has_custom_rules, false);
    assert.equal(eff.max_quantity, 3);
    assert.equal(eff.free_quantity, 0);
    assert.equal(eff.options.length, 3);
    assert.equal(eff.options[0]!.price_cents, 300);
  });

  it('applies independent limits, free units, repetition, option prices, local pause and order per product without mutating the shared list', () => {
    // Açaí 330ml: até 3 escolhas, 1 grátis, pode repetir 2x, Leite em pó R$ 2,50, Nutella pausada só no 330ml
    const eff330 = resolveEffectiveGroupForProduct(
      sharedGroup,
      {
        product_id: 'p-330',
        group_id: 'grp-acai',
        position: 0,
        min_quantity: 1,
        max_quantity: 3,
        free_quantity: 1,
        max_per_option: 2,
        active: true,
      },
      sharedOptions,
      new Map([
        ['opt-leite', { product_id: 'p-330', group_id: 'grp-acai', option_id: 'opt-leite', price_cents: 250, position: 1 }],
        ['opt-granola', { product_id: 'p-330', group_id: 'grp-acai', option_id: 'opt-granola', position: 0 }],
        ['opt-nutella', { product_id: 'p-330', group_id: 'grp-acai', option_id: 'opt-nutella', active: false }],
      ]),
    );

    assert.equal(eff330.has_custom_rules, true);
    assert.equal(eff330.min_quantity, 1);
    assert.equal(eff330.max_quantity, 3);
    assert.equal(eff330.free_quantity, 1);
    assert.equal(eff330.max_per_option, 2);
    // Ordem customizada: Granola (pos 0) antes de Leite em pó (pos 1)
    assert.equal(eff330.options[0]!.id, 'opt-granola');
    assert.equal(eff330.options[1]!.id, 'opt-leite');
    assert.equal(eff330.options[1]!.price_cents, 250);
    assert.equal(eff330.options[1]!.default_price_cents, 300);
    const nutella330 = eff330.options.find((o) => o.id === 'opt-nutella')!;
    assert.equal(nutella330.active, false);

    // Preço no Açaí 330ml: base 1600 + 2x Leite em pó (250 cada, 1 grátis) = 1850
    const quote330 = calculateCatalogPrice(1600, [eff330], [{ optionId: 'opt-leite', quantity: 2 }]);
    assert.equal(quote330.extrasCents, 250);
    assert.equal(quote330.totalCents, 1850);

    // Açaí 550ml: até 5 escolhas, 2 grátis, Nutella ativa no preço padrão R$ 6,00
    const eff550 = resolveEffectiveGroupForProduct(
      sharedGroup,
      {
        product_id: 'p-550',
        group_id: 'grp-acai',
        position: 0,
        min_quantity: 0,
        max_quantity: 5,
        free_quantity: 2,
        max_per_option: 2,
        active: true,
      },
      sharedOptions,
      new Map(),
    );
    assert.equal(eff550.max_quantity, 5);
    assert.equal(eff550.options.find((o) => o.id === 'opt-nutella')!.active, true);
    const quote550 = calculateCatalogPrice(2200, [eff550], [
      { optionId: 'opt-granola', quantity: 1 },
      { optionId: 'opt-leite', quantity: 1 },
      { optionId: 'opt-nutella', quantity: 1 },
    ]);
    assert.equal(quote550.extrasCents, 600); // 2 mais baratos (200 + 300) grátis
    assert.equal(quote550.totalCents, 2800);
  });

  it('global option pause always overrides local product setting for operational safety', () => {
    const pausedOptions = sharedOptions.map((o) =>
      o.id === 'opt-leite' ? { ...o, active: false } : o,
    );
    const eff = resolveEffectiveGroupForProduct(
      sharedGroup,
      { product_id: 'p-330', group_id: 'grp-acai', active: true },
      pausedOptions,
      new Map([['opt-leite', { product_id: 'p-330', group_id: 'grp-acai', option_id: 'opt-leite', active: true }]]),
    );
    assert.equal(eff.options.find((o) => o.id === 'opt-leite')!.active, false);
  });

  it('enforces CATALOG_MANAGE_MODIFIERS permission on PUT /catalog/products/:id/modifier-groups/:groupId/rules', () => {
    const perms = Reflect.getMetadata(
      PERMISSIONS_KEY,
      CatalogController.prototype.updateProductGroupRules,
    );
    assert.deepEqual(perms, [Permissions.CATALOG_MANAGE_MODIFIERS]);
  });
});

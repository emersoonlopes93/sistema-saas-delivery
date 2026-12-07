'use strict';
const { randomUUID } = require('node:crypto');

module.exports = ({ sql, lit, equal, fails, tenant, store, actor, category, b, c }) => {
  const [catPizza, catCombo, catMixed, sizeBroto, sizeGrande, varBroto, varGrande, optGroup, reqGroup, optItem, reqItem, foreignGroup] =
    Array.from({ length: 12 }, randomUUID);

  const foreignTenant = sql(`SELECT id FROM public.tenants WHERE id <> '${tenant}' LIMIT 1`).trim();

  // 1. Category default_product_kind support & constraint
  equal(
    sql(`SELECT default_product_kind FROM public.catalog_categories WHERE id = '${category}'`),
    'simple',
  );
  sql(`
    INSERT INTO public.catalog_categories(id, tenant_id, name, slug, position, active, default_product_kind) VALUES
      ('${catPizza}', '${tenant}', 'Pizzas Artesanais', 'pizzas-artesanais', 1, true, 'pizza'),
      ('${catCombo}', '${tenant}', 'Combos da Casa', 'combos-da-casa', 2, true, 'combo'),
      ('${catMixed}', '${tenant}', 'Especialidades', 'especialidades', 3, true, 'mixed');
    INSERT INTO public.catalog_modifier_groups(id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, active) VALUES
      ('${optGroup}', '${tenant}', 'Bordas recheadas', 0, 1, 0, 1, true),
      ('${reqGroup}', '${tenant}', 'Tipo de massa', 1, 1, 1, 1, true),
      ('${foreignGroup}', '${foreignTenant}', 'Grupo externo', 0, 1, 0, 1, true);
    INSERT INTO public.catalog_modifier_options(id, tenant_id, group_id, name, description, price_cents, active) VALUES
      ('${optItem}', '${tenant}', '${optGroup}', 'Borda Catupiry', 'Catupiry original gratinado', 800, true),
      ('${reqItem}', '${tenant}', '${reqGroup}', 'Massa Artesanal', 'Fermentação longa 48h', 400, true);
  `);
  fails(
    `INSERT INTO public.catalog_categories(tenant_id, name, slug, default_product_kind) VALUES ('${tenant}', 'Invalida', 'invalida', 'unknown')`,
    'catalog_categories_default_product_kind_check',
  );

  // 2. Homologation bug fix: create, publish, pause flavor, edit, save draft, publish, reactivate flavor
  const pid = JSON.parse(
    sql(`SELECT public.pizza_create_draft('${tenant}', '${catPizza}', 'Pizza Homologação 17.3', 'Massa de longa fermentação', '${actor}')`),
  ).productId;

  const baseDef = {
    name: 'Pizza Homologação 17.3',
    description: 'Massa de longa fermentação',
    categoryId: catPizza,
    sizes: [
      {
        id: sizeBroto,
        variantId: varBroto,
        name: 'Broto',
        description: 'Ideal individual',
        diameterCm: 25,
        slices: 4,
        divisions: [1, 2],
        modifierProductId: null,
        modifierGroupIds: [optGroup],
        flavors: [
          { flavorId: b, priceCents: 3000, recipeVariantId: null },
          { flavorId: c, priceCents: 3500, recipeVariantId: null },
        ],
      },
      {
        id: sizeGrande,
        variantId: varGrande,
        name: 'Grande',
        description: 'Serve até 4 pessoas',
        diameterCm: 35,
        slices: 8,
        divisions: [1, 2, 3, 4],
        modifierProductId: null,
        modifierGroupIds: [reqGroup, optGroup],
        flavors: [
          { flavorId: b, priceCents: 5000, recipeVariantId: null },
          { flavorId: c, priceCents: 6000, recipeVariantId: null },
        ],
      },
    ],
  };

  const saveDef = (def, rev, publish) =>
    JSON.parse(
      sql(`SELECT public.pizza_save_definition('${tenant}', '${pid}', ${rev}, ${lit(def)}, '${actor}', ${publish})`),
    );

  // Initial publish + enable in store
  equal(saveDef(baseDef, 0, true).published_version, 1);
  sql(`
    SELECT public.pizza_set_store(
      '${tenant}', '${store}', '${pid}',
      ${lit({ expectedRevision: 0, available: true, pricingPolicy: 'proportional', unavailableSizeIds: [], unavailableFlavorIds: [], prices: [] })},
      '${actor}'
    )
  `);

  // Enriched public detail checks (diameterCm, slices, true per-size minPriceCents including mandatory paid modifier when free_quantity=0 vs free_quantity=1)
  const detailBefore = JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}', '${store}', '${pid}')`))[0];
  equal(detailBefore.sizes.length, 2);
  equal(detailBefore.sizes[0].diameterCm, 25);
  equal(detailBefore.sizes[0].slices, 4);
  equal(detailBefore.sizes[0].minPriceCents, 3000);
  equal(detailBefore.sizes[0].priceFrom, true);
  equal(detailBefore.sizes[1].diameterCm, 35);
  equal(detailBefore.sizes[1].slices, 8);
  // reqGroup has min=1, free=1, so mandatory extra is 0 -> minPriceCents = 5000
  equal(detailBefore.sizes[1].minPriceCents, 5000);

  // If mandatory group has free_quantity = 0 and option costs 400, per-size minPriceCents reflects 5400 (never misleading!)
  sql(`UPDATE public.catalog_modifier_groups SET free_quantity = 0 WHERE id = '${reqGroup}'`);
  const detailPaidMandatory = JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}', '${store}', '${pid}')`))[0];
  equal(detailPaidMandatory.sizes[1].minPriceCents, 5400);
  sql(`UPDATE public.catalog_modifier_groups SET free_quantity = 1 WHERE id = '${reqGroup}'`);

  // Pause flavor c globally -> edit pizza name/description/prices -> save draft -> publish!
  sql(`UPDATE public.catalog_pizza_flavors SET active = false WHERE id = '${c}'`);
  const editedWithPausedFlavor = {
    ...baseDef,
    name: 'Pizza Especial da Casa',
    description: 'Editada com sabor pausado preservado',
    sizes: [
      {
        ...baseDef.sizes[0],
        flavors: [
          { flavorId: b, priceCents: 3200, recipeVariantId: null },
          { flavorId: c, priceCents: 3700, recipeVariantId: null },
        ],
      },
      baseDef.sizes[1],
    ],
  };
  const draftRes = saveDef(editedWithPausedFlavor, 1, false);
  equal(draftRes.revision, 2);
  const pubRes = saveDef(editedWithPausedFlavor, 2, true);
  equal(pubRes.published_version, 2);
  // Publishing MUST NOT reactivate paused flavor c
  equal(sql(`SELECT active::text FROM public.catalog_pizza_flavors WHERE id = '${c}'`), 'false');
  // Paused flavor c remains persisted in definition with updated price 3700
  equal(
    sql(`SELECT price_cents::text FROM public.catalog_pizza_size_flavors WHERE product_id = '${pid}' AND state = 'published' AND size_id = '${sizeBroto}' AND flavor_id = '${c}'`),
    '3700',
  );
  // Paused flavor c is omitted from public menu and rejected by sales resolver
  const detailOnePaused = JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}', '${store}', '${pid}')`))[0];
  equal(detailOnePaused.name, 'Pizza Especial da Casa');
  equal(detailOnePaused.sizes[0].flavors.length, 1);
  equal(detailOnePaused.sizes[0].flavors[0].id, b);
  fails(
    `SELECT public.resolve_pizza_sale('${tenant}', '${store}', '${pid}', ${lit({ pizzaVersion: 2, sizeId: sizeBroto, parts: 1, flavorIds: [c], selections: [] })})`,
    'pizza_flavor_unavailable',
  );

  // Pause ALL flavors -> administrative edit & publish STILL succeed, pizza becomes unsellable with explicit reason
  sql(`UPDATE public.catalog_pizza_flavors SET active = false WHERE id = '${b}'`);
  const editedAllPaused = { ...editedWithPausedFlavor, description: 'Editada com todos os sabores pausados' };
  equal(saveDef(editedAllPaused, 3, true).published_version, 3);
  equal(sql(`SELECT active::text FROM public.catalog_pizza_flavors WHERE id = '${b}'`), 'false');
  equal(JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}', '${store}', '${pid}')`)), []);

  const unifiedAllPaused = JSON.parse(
    sql(`SELECT public.catalog_unified_search('${tenant}', '${store}', '${catPizza}', 'pizza', NULL, NULL, 'Especial da Casa', 20, 0)`),
  );
  equal(unifiedAllPaused.total, 1);
  equal(unifiedAllPaused.items[0].sellable_now, false);
  equal(unifiedAllPaused.items[0].unavailable_reason, 'Todos os sabores vinculados estão pausados globalmente');
  // Commercial price reflects configured flavor minimum (3200), NEVER 0 from technical variant!
  equal(unifiedAllPaused.items[0].min_price_cents, 3200);

  // Reactivate flavor b and c -> immediately sellable again with preserved prices!
  sql(`UPDATE public.catalog_pizza_flavors SET active = true WHERE id IN ('${b}', '${c}')`);
  const detailReactivated = JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}', '${store}', '${pid}')`))[0];
  equal(detailReactivated.sizes[0].flavors.length, 2);
  equal(detailReactivated.minPriceCents, 3200);

  // Pause modifier groups (optional and mandatory) -> administrative save & publish STILL succeed,
  // while mandatory paused group makes Grande unavailable and rejects sales of Grande (never silently ignored!)
  sql(`UPDATE public.catalog_modifier_groups SET active = false WHERE id IN ('${optGroup}', '${reqGroup}')`);
  equal(saveDef({ ...editedAllPaused, description: 'Editada com grupos pausados' }, 4, true).published_version, 4);
  const detailPausedGroups = JSON.parse(sql(`SELECT public.pizza_public_menu('${tenant}', '${store}', '${pid}')`))[0];
  // Broto only had optional paused group -> still sellable! Grande had required paused group -> omitted!
  equal(detailPausedGroups.sizes.length, 1);
  equal(detailPausedGroups.sizes[0].id, sizeBroto);
  fails(
    `SELECT public.resolve_pizza_sale('${tenant}', '${store}', '${pid}', ${lit({ pizzaVersion: 4, sizeId: sizeGrande, parts: 1, flavorIds: [b], selections: [] })})`,
    'pizza_modifier_group_unavailable',
  );
  sql(`UPDATE public.catalog_modifier_groups SET active = true WHERE id IN ('${optGroup}', '${reqGroup}')`);

  // Foreign modifier group STILL rejected with size-specific error
  const badGroupDef = structuredClone(editedAllPaused);
  badGroupDef.sizes[0].modifierGroupIds = [foreignGroup];
  fails(
    `SELECT public.pizza_save_definition('${tenant}', '${pid}', 5, ${lit(badGroupDef)}, '${actor}', false)`,
    'pizza_invalid_modifier_groups:Broto',
  );

  // 3. Changing category default_product_kind NEVER converts existing products
  sql(`UPDATE public.catalog_categories SET default_product_kind = 'simple' WHERE id = '${catPizza}'`);
  equal(sql(`SELECT product_kind FROM public.catalog_products WHERE id = '${pid}'`), 'pizza');
  sql(`UPDATE public.catalog_categories SET default_product_kind = 'pizza' WHERE id = '${catPizza}'`);

  // 4. Unified catalog overview & search across simple, pizza, and combo + privilege checks
  const overview = JSON.parse(sql(`SELECT public.catalog_categories_overview('${tenant}', '${store}')`));
  const pizzaCatRow = overview.items.find((row) => row.id === catPizza);
  equal(pizzaCatRow.default_product_kind, 'pizza');
  equal(pizzaCatRow.pizza_count, 1);

  const unifiedAll = JSON.parse(
    sql(`SELECT public.catalog_unified_search('${tenant}', '${store}', NULL, NULL, NULL, NULL, '', 50, 0)`),
  );
  const kinds = new Set(unifiedAll.items.map((item) => item.product_kind));
  equal(kinds.has('simple'), true);
  equal(kinds.has('pizza'), true);
  equal(kinds.has('combo'), true);

  fails(`SET ROLE anon; SELECT public.catalog_categories_overview('${tenant}', '${store}')`, 'permission denied');
  fails(`SET ROLE authenticated; SELECT public.catalog_categories_overview('${tenant}', '${store}')`, 'permission denied');
  fails(`SET ROLE anon; SELECT public.catalog_unified_search('${tenant}', '${store}')`, 'permission denied');
  fails(`SET ROLE authenticated; SELECT public.catalog_unified_search('${tenant}', '${store}')`, 'permission denied');

  // 5. >100 commercially available pizza products: no 100-item truncation in catalog_unified_search,
  //    accurate sellable_now, store price overrides (live & paused), filters, and pagination.
  const bulkIds = Array.from({ length: 106 }, (_, idx) => ({
    idx: idx + 1,
    pid: randomUUID(),
    vid: randomUUID(),
    sid: randomUUID(),
  }));
  const p105 = bulkIds[104];
  const p106 = bulkIds[105];

  sql(`
    DO $$
    DECLARE
      r record;
      v_res jsonb;
      v_pid uuid;
      v_def jsonb;
    BEGIN
      FOR r IN
        SELECT *
        FROM jsonb_to_recordset(${lit(bulkIds)}) AS x(idx integer, pid uuid, vid uuid, sid uuid)
      LOOP
        v_res := public.pizza_create_draft(
          '${tenant}',
          '${catPizza}',
          'Pizza Escala ' || pg_catalog.lpad(r.idx::text, 3, '0'),
          '',
          '${actor}'
        );
        v_pid := (v_res->>'productId')::uuid;

        v_def := jsonb_build_object(
          'name', 'Pizza Escala ' || pg_catalog.lpad(r.idx::text, 3, '0'),
          'description', '',
          'categoryId', '${catPizza}',
          'sizes', jsonb_build_array(
            jsonb_build_object(
              'id', r.sid,
              'variantId', r.vid,
              'name', 'Broto',
              'description', 'Ideal individual',
              'diameterCm', 25,
              'slices', 4,
              'divisions', jsonb_build_array(1),
              'modifierProductId', NULL,
              'modifierGroupIds', '[]'::jsonb,
              'flavors', jsonb_build_array(
                jsonb_build_object('flavorId', '${b}', 'priceCents', 3200, 'recipeVariantId', NULL)
              )
            )
          )
        );
        PERFORM public.pizza_save_definition('${tenant}', v_pid, 0, v_def, '${actor}', true);

        UPDATE public.catalog_products
        SET position = 100 + r.idx
        WHERE tenant_id = '${tenant}' AND id = v_pid;

        INSERT INTO public.catalog_pizza_stores(tenant_id, store_id, product_id, available, config)
        VALUES (
          '${tenant}',
          '${store}',
          v_pid,
          r.idx <= 105,
          CASE
            WHEN r.idx = 105 THEN jsonb_build_object('unavailableSizeIds', '[]'::jsonb, 'unavailableFlavorIds', '[]'::jsonb, 'prices', jsonb_build_array(jsonb_build_object('sizeId', r.sid, 'flavorId', '${b}', 'priceCents', 2790)))
            WHEN r.idx = 106 THEN jsonb_build_object('unavailableSizeIds', '[]'::jsonb, 'unavailableFlavorIds', '[]'::jsonb, 'prices', jsonb_build_array(jsonb_build_object('sizeId', r.sid, 'flavorId', '${b}', 'priceCents', 2650)))
            ELSE '{"unavailableSizeIds":[],"unavailableFlavorIds":[],"prices":[]}'::jsonb
          END
        )
        ON CONFLICT (tenant_id, store_id, product_id)
        DO UPDATE SET available = EXCLUDED.available, config = EXCLUDED.config;
      END LOOP;
    END $$;
  `);

  const page3 = JSON.parse(
    sql(`SELECT public.catalog_unified_search('${tenant}', '${store}', '${catPizza}', 'pizza', NULL, NULL, '', 50, 100)`),
  );
  equal(page3.total, 107);
  equal(page3.items.length, 7);
  const item105OnPage3 = page3.items.find((item) => item.name === 'Pizza Escala 105');
  equal(Boolean(item105OnPage3), true);
  equal(item105OnPage3.sellable_now, true);
  equal(item105OnPage3.min_price_cents, 2790);

  const search105 = JSON.parse(
    sql(`SELECT public.catalog_unified_search('${tenant}', '${store}', '${catPizza}', 'pizza', NULL, NULL, 'Pizza Escala 105', 20, 0)`),
  );
  equal(search105.total, 1);
  equal(search105.items[0].sellable_now, true);
  equal(search105.items[0].min_price_cents, 2790);

  const unsellable105 = JSON.parse(
    sql(`SELECT public.catalog_unified_search('${tenant}', '${store}', '${catPizza}', 'pizza', NULL, 'unsellable', 'Pizza Escala 105', 20, 0)`),
  );
  equal(unsellable105.total, 0);

  const unsellable106 = JSON.parse(
    sql(`SELECT public.catalog_unified_search('${tenant}', '${store}', '${catPizza}', 'pizza', NULL, 'unsellable', 'Pizza Escala 106', 20, 0)`),
  );
  equal(unsellable106.total, 1);
  equal(unsellable106.items[0].sellable_now, false);
  equal(unsellable106.items[0].min_price_cents, 2650);
};

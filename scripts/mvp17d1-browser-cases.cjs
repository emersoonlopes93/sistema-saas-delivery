'use strict';
const assert = require('node:assert/strict');
module.exports = async function ({ page, apiOrigin }) {
  const response = await fetch(`${apiOrigin}/api/public/menu/e2e-grill/centro`);
  assert.equal(response.status, 200);
  const menu = await response.json();
  const products = new Map([...menu.products, ...menu.combos].map(p => [p.id,p]));
  let compared = 0;
  const kinds = new Set();
  for (const showcase of menu.showcases) for (const item of showcase.items) {
    const categoryEntry = products.get(item.id);
    kinds.add(item.productKind);
    assert.ok(categoryEntry, 'every showcase item has a conventional menu entry');
    assert.equal(item.minPriceCents, categoryEntry.minPriceCents);
    assert.equal(Boolean(item.priceFrom), Boolean(categoryEntry.priceFrom));
    compared++;
  }
  assert.ok(compared >= 3);
  assert.deepEqual([...kinds].sort(), ['combo','simple'], 'both kinds share price semantics across showcases and categories');
  // Check the actual default showcase layouts before the density/shape tests below.
  const originalViewport = page.viewportSize();
  try {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const layout = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.showcase-layout-auto')].map(row => {
          const cards = [...row.querySelectorAll('.showcase-card')].map(card => card.getBoundingClientRect());
          return {
            count: cards.length,
            sameRow: cards.length < 2 || Math.abs(cards[0].top - cards[1].top) < 2,
            flow: getComputedStyle(row).gridAutoFlow,
            scrolls: row.scrollWidth > row.clientWidth + 1,
          };
        });
        return { rows, pageOverflows: document.documentElement.scrollWidth > window.innerWidth + 2 };
      });
      assert.ok(layout.rows.some(row => row.count >= 2), 'fixture renders a multi-product showcase');
      assert.equal(layout.pageOverflows, false, `${width}px: no horizontal page overflow`);
      for (const row of layout.rows) {
        assert.equal(row.sameRow, true, `${width}px: the first two products should be side by side`);
        assert.equal(row.flow, width === 390 ? 'column' : 'row');
        if (width === 390 && row.count >= 3) assert.equal(row.scrolls, true, 'mobile row can scroll to remaining items');
        if (width === 1280) assert.equal(row.scrolls, false, 'desktop keeps the grid within the page');
      }
    }
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
  for (const theme of ['light','dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: 'Alternar tema', exact: true }).click();
    const results = await page.evaluate(async () => {
      const root = document.querySelector('.site') || document.body;
      const card = document.createElement('div'); card.className = 'showcase-card';
      card.style.width = '180px'; root.append(card);
      const samples = [];
      try {
        for (const kind of ['simple','combo']) for (const [w,h] of [[120,240],[240,120],[180,180]]) {
          const img = document.createElement('img');
          img.alt = 'Foto de teste local';
          img.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="orange"/></svg>`)}`;
          card.replaceChildren(img); await img.decode();
          const style = getComputedStyle(img);
          samples.push({ kind, fit: style.objectFit, height: style.height, width: img.getBoundingClientRect().width, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight });
        }
        const empty = document.createElement('span'); empty.className='placeholder'; card.replaceChildren(empty);
        samples.push({ placeholderHeight: getComputedStyle(empty).height });
      } finally { card.remove(); }
      return samples;
    });
    for (const sample of results.slice(0,6)) {
      assert.equal(sample.fit, 'contain', `${theme}: complete photo must fit`);
      assert.equal(sample.height, '132px', 'showcases retain their original density');
      assert.ok(sample.width > 0 && sample.naturalWidth > 0 && sample.naturalHeight > 0);
    }
    assert.equal(results[6].placeholderHeight,'132px');
  }
  await page.getByRole('button', { name: 'Alternar tema', exact: true }).click();
  console.log(`MVP17D1_BROWSER_CASES_PASS price_parity=${compared} image_shapes=6 themes=2`);
};

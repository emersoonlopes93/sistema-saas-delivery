const assert = require('node:assert/strict');
const { expect } = require('@playwright/test');

async function assertStorefrontCover(page, testId, width, height) {
  const frame = page.getByTestId(testId);
  const image = frame.locator('img');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual([width, height]);
  const metrics = await frame.evaluate(el => {
    const img = el.querySelector('img');
    const box = el.getBoundingClientRect();
    const imageBox = img.getBoundingClientRect();
    const parent = el.parentElement;
    const parentStyle = getComputedStyle(parent);
    const availableWidth = parent.clientWidth - parseFloat(parentStyle.paddingLeft) - parseFloat(parentStyle.paddingRight);
    return {
      width: box.width, height: box.height, imageWidth: imageBox.width, imageHeight: imageBox.height,
      availableWidth, imageX: imageBox.x, frameX: box.x, objectFit: getComputedStyle(img).objectFit,
    };
  });
  const label = `${testId} ${width}x${height} at viewport ${page.viewportSize().width}px: ${JSON.stringify(metrics)}`;
  assert.ok(Math.abs(metrics.width - metrics.availableWidth) <= 1, `Banner must fill available width: ${label}`);
  assert.ok(Math.abs(metrics.imageWidth - metrics.width) <= 1 && Math.abs(metrics.imageX - metrics.frameX) <= 1, `Image must fill the frame: ${label}`);
  assert.ok(Math.abs(metrics.imageHeight - metrics.height) <= 1, `No vertical gap: ${label}`);
  const expectedHeight = metrics.width * Math.min(height / width, 9 / 16);
  assert.ok(Math.abs(metrics.height - expectedHeight) <= 1, `Keep natural ratio (up to 16:9 height): ${label}`);
  assert.equal(metrics.objectFit, 'cover', label);
}

module.exports = { assertStorefrontCover };

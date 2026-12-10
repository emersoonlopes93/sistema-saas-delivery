import { checkImageFile, fitWithin, IMAGE_MAX_BYTES } from "./image-rules.ts";
import test from "node:test";
import assert from "node:assert/strict";

test("accepts allowed formats within 5 MB", () => {
  for (const type of ["image/png", "image/jpeg", "image/webp"])
    assert.equal(checkImageFile({ size: 1000, type }).ok, true);
});
test("rejects other formats, empty and oversize files", () => {
  assert.equal(checkImageFile({ size: 10, type: "image/gif" }).ok, false);
  assert.equal(checkImageFile({ size: 10, type: "image/svg+xml" }).ok, false);
  assert.equal(checkImageFile({ size: 0, type: "image/png" }).ok, false);
  assert.equal(checkImageFile({ size: IMAGE_MAX_BYTES + 1, type: "image/png" }).ok, false);
  assert.equal(checkImageFile({ size: IMAGE_MAX_BYTES, type: "image/png" }).ok, true);
});
test("fitWithin keeps ratio and never upscales", () => {
  assert.deepEqual(fitWithin(4000, 2000), { width: 1600, height: 800 });
  assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 });
});

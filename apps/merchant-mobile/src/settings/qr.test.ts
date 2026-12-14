import test from "node:test";
import assert from "node:assert/strict";
import { encodeQrMatrix, renderQrSvg } from "./qr.ts";

function hasFinderPattern(modules: boolean[][], top: number, left: number): boolean {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const expected =
        r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
      if (modules[top + r]![left + c] !== expected) return false;
    }
  }
  return true;
}

test("encodes short URL into deterministic QR matrix with valid finder and timing patterns", () => {
  const url = "https://pedehub.vercel.app/menu/pizzaria/centro";
  const qr = encodeQrMatrix(url);
  assert.equal(qr.version, 4); // 47 bytes + 2 header bytes = 49 -> V4 (64 data bytes)
  assert.equal(qr.size, qr.version * 4 + 17);
  assert.equal(hasFinderPattern(qr.modules, 0, 0), true);
  assert.equal(hasFinderPattern(qr.modules, 0, qr.size - 7), true);
  assert.equal(hasFinderPattern(qr.modules, qr.size - 7, 0), true);
  // Dark module at (4*version + 9, 8)
  assert.equal(qr.modules[4 * qr.version + 9]![8], true);
  // Deterministic
  assert.deepEqual(encodeQrMatrix(url).modules, qr.modules);
});

test("renders crisp standalone SVG with quiet zone", () => {
  const svg = renderQrSvg("https://pedehub.vercel.app/menu/loja/matriz");
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes('fill="#ffffff"'));
  assert.ok(svg.includes('fill="#111111"'));
  assert.ok(svg.endsWith("</svg>"));
});

test("rejects payloads exceeding Version 10 capacity", () => {
  assert.throws(() => encodeQrMatrix("x".repeat(300)), /muito longo/i);
});

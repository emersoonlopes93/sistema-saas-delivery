import test from "node:test";
import assert from "node:assert/strict";
import { extendMapCsp, resolveApprovedMapStyle } from "./map-config.ts";

const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; img-src 'self' data: blob:; connect-src 'self' https://api.example.test; object-src 'none'; base-uri 'none'"/>`;
const style = "https://maps.geoapify.com/v1/styles/osm-bright/style.json?apiKey=example-public-key";

test("approved map style adds only its origin and MapLibre worker, never the key", () => {
  const config = resolveApprovedMapStyle({
    VITE_DELIVERY_MAP_PROVIDER_APPROVED: "true",
    VITE_DELIVERY_MAP_STYLE_URL: style,
  });
  assert.equal(config.styleUrl, style);
  const result = extendMapCsp(html, config.origin);
  assert.match(result, /connect-src 'self' https:\/\/api\.example\.test https:\/\/maps\.geoapify\.com/);
  assert.match(result, /img-src 'self' data: blob: https:\/\/maps\.geoapify\.com/);
  assert.match(result, /worker-src 'self' blob:/);
  assert.match(result, /script-src 'self';/);
  assert.match(result, /object-src 'none'/);
  assert.ok(!result.includes("example-public-key"));
  assert.ok(!result.includes("https://*"));
  assert.equal(extendMapCsp(result, config.origin), result);
});

test("unapproved, missing, malformed or non-HTTPS styles leave CSP untouched", () => {
  for (const env of [
    {},
    { VITE_DELIVERY_MAP_PROVIDER_APPROVED: "false", VITE_DELIVERY_MAP_STYLE_URL: style },
    { VITE_DELIVERY_MAP_PROVIDER_APPROVED: "true", VITE_DELIVERY_MAP_STYLE_URL: "http://maps.example.test/style.json" },
    { VITE_DELIVERY_MAP_PROVIDER_APPROVED: "true", VITE_DELIVERY_MAP_STYLE_URL: "https://user:password@maps.example.test/style.json" },
    { VITE_DELIVERY_MAP_PROVIDER_APPROVED: "true", VITE_DELIVERY_MAP_STYLE_URL: "not a URL" },
  ]) {
    const config = resolveApprovedMapStyle(env);
    assert.equal(config.styleUrl, null);
    assert.equal(extendMapCsp(html, config.origin), html);
  }
});

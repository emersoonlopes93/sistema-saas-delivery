const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const file = path.resolve('apps/merchant-web/src/app/finance/reconciliation/statement-counters.tsx');
const merchantRequire = Module.createRequire(path.resolve('apps/merchant-web/package.json'));
const React = merchantRequire('react');
const { renderToStaticMarkup } = merchantRequire('react-dom/server');
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const m = new Module(file, module); m.paths = Module._nodeModulePaths(path.dirname(file)); m._compile(compiled, file);
const render = summary => renderToStaticMarkup(React.createElement('table', {}, React.createElement('tbody', {}, React.createElement('tr', {}, React.createElement(m.exports.StatementCounters, { summary })))));
test('UI shows 32 reconciled and 67 pending, keeping explicit zero and legacy documents', () => {
  const html = render({ reconciledOrdersCount: 32, importedOrdersCount: 0, unmatchedOrdersCount: 67 });
  assert.match(html, />32<\/td>/); assert.match(html, />67<\/td>/);
  assert.doesNotMatch(html, />0<\/td>/);
  assert.match(render({ importedOrdersCount: 8 }), />8<\/td>/);
  assert.match(render({ reconciledOrdersCount: 0 }), />0<\/td>/);
});
test('UI never converts absent counters into artificial zeros', () => {
  const html = render(null);
  assert.match(html, /Não informado/); assert.doesNotMatch(html, />0<\/td>/);
});

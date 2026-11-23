import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

// Contract-level guard only: the decisive validation is to execute the RPCs
// against a freshly restored, disposable PostgreSQL 17.11 instance.
const sql = readFileSync(
  resolve(__dirname, '../../../supabase/migrations/20261123120000_mvp15b2_platform_assisted_sessions.sql'),
  'utf8',
);

function functionSource(name: string): string {
  const start = sql.indexOf(`CREATE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `Missing SQL function: ${name}`);
  const terminator = sql.indexOf('\n$$;', start);
  assert.ok(terminator > start, `Missing end of function: ${name}`);
  return sql.slice(start, terminator + '\n$$;'.length);
}

const tableReturnsFunctions = [
  'exchange_platform_assisted_handoff_atomic',
  'validate_platform_assisted_session_atomic',
] as const;

test('MVP-15B.2: RETURNS TABLE RPCs qualify tenant/store checks to avoid PL/pgSQL OUT-variable conflicts', () => {
  for (const name of tableReturnsFunctions) {
    const source = functionSource(name);
    assert.match(source, /RETURNS TABLE\s*\(/);

    // tenant_id/store_id are OUT parameters in both functions. All
    // comparisons with stores columns must be qualified with the table alias.
    assert.match(
      source,
      /FROM public\.stores st\s+WHERE st\.tenant_id = v_session\.tenant_id AND st\.id = v_session\.store_id AND st\.status = 'active'/,
      name,
    );
    assert.doesNotMatch(source, /FROM public\.stores\s+WHERE\s+tenant_id\s*=/, name);

    // Qualify platform_users as well for consistent SQL variable resolution.
    assert.match(
      source,
      /FROM public\.platform_users pu\s+WHERE pu\.id = v_session\.actor_platform_user_id/,
      name,
    );
  }
});

test('MVP-15B.2: both RETURNS TABLE RPCs explicitly qualify tenant lookups', () => {
  const exchange = functionSource('exchange_platform_assisted_handoff_atomic');
  const validate = functionSource('validate_platform_assisted_session_atomic');
  assert.match(exchange, /FROM public\.tenants t WHERE t\.id = v_session\.tenant_id AND t\.status = 'active'/);
  assert.match(validate, /FROM public\.tenants t\s+WHERE t\.id = v_session\.tenant_id AND t\.status = 'active'/);
});

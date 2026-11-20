import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, resolve, sep } from 'node:path';

/** Test-only file barrier. It has no network listener and is inert unless every
 * local-fixture guard is explicitly present. */
export async function pixRecoveryTestBarrier(point: string): Promise<void> {
  const enabled = process.env.NODE_ENV === 'test' && process.env.MVP13B_TEST_HOOKS === 'enabled';
  const targetPoint = process.env.MVP13B_TEST_HOOK_POINT;
  if (targetPoint && targetPoint !== point) return;
  const root = process.env.MVP13B_TEST_HOOK_DIR;
  const nonce = process.env.MVP13B_TEST_HOOK_NONCE;
  if (!enabled || !root || !nonce || !/^[a-f0-9]{32,64}$/i.test(nonce)) return;
  const tempRoot = resolve(tmpdir()) + sep;
  const safeRoot = resolve(root);
  if (!safeRoot.startsWith(tempRoot) || basename(safeRoot).indexOf('mvp13b-') !== 0) return;
  mkdirSync(safeRoot, { recursive: true });
  const reached = resolve(safeRoot, `${point}.${nonce}.reached`);
  const release = resolve(safeRoot, `${point}.${nonce}.release`);
  if (!reached.startsWith(safeRoot + sep) || !release.startsWith(safeRoot + sep)) return;
  writeFileSync(reached, String(process.pid), { flag: 'w' });
  while (!existsSync(release)) await new Promise(resolveWait => setTimeout(resolveWait, 10));
}

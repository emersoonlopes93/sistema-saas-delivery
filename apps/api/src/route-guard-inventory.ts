import 'reflect-metadata';
import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.js') && !name.includes('.test.') && !name.includes('.spec.') && !name.includes('.connected.')) out.push(full);
  }
  return out;
}

export interface RouteGuardInfo {
  controllerFile: string;
  controller: string;
  basePath: string;
  method: string;
  path: string;
  guards: string[];
}

const HTTP_VERBS: Record<number, string> = { 0: 'GET', 1: 'POST', 2: 'PUT', 3: 'DELETE', 4: 'PATCH', 5: 'ALL', 6: 'OPTIONS', 7: 'HEAD' };

/** Enumerates every HTTP route in compiled controllers with its effective guards (class + method level). */
export function collectRouteGuards(distDir = resolve(__dirname)): RouteGuardInfo[] {
  const routes: RouteGuardInfo[] = [];
  for (const file of walk(join(distDir, 'modules'))) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const exported of Object.values(mod)) {
      if (typeof exported !== 'function') continue;
      const basePath = Reflect.getMetadata('path', exported);
      if (basePath === undefined || Reflect.getMetadata('__controller__', exported) === undefined && Reflect.getMetadata('path', exported) === undefined) continue;
      const classGuards = ((Reflect.getMetadata('__guards__', exported) as Array<{ name: string }> | undefined) ?? []).map((g) => g.name);
      for (const key of Object.getOwnPropertyNames(exported.prototype)) {
        const handler = exported.prototype[key];
        if (typeof handler !== 'function') continue;
        const verb = Reflect.getMetadata('method', handler);
        if (verb === undefined) continue;
        const methodGuards = ((Reflect.getMetadata('__guards__', handler) as Array<{ name: string }> | undefined) ?? []).map((g) => g.name);
        routes.push({
          controllerFile: file,
          controller: exported.name,
          basePath: String(basePath),
          method: HTTP_VERBS[verb as number] ?? String(verb),
          path: String(Reflect.getMetadata('path', handler)),
          guards: [...classGuards, ...methodGuards],
        });
      }
    }
  }
  return routes;
}

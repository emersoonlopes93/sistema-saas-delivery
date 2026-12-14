export const ORDER_SOURCE_FILTERS = ['storefront', 'pos', 'ifood', '99food', 'marketplace'] as const;
export type OrderSourceFilter = (typeof ORDER_SOURCE_FILTERS)[number];

export function isOrderSourceFilter(value: unknown): value is OrderSourceFilter {
  return typeof value === 'string' && (ORDER_SOURCE_FILTERS as readonly string[]).includes(value);
}

export function isOrderCursor(createdAt: string | undefined, id: string | undefined): boolean {
  return typeof createdAt === 'string' && typeof id === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(createdAt)
    && Number.isFinite(Date.parse(createdAt))
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Builds the PostgREST `or()` expression that matches the channel on the server,
 * before pagination. Marketplace orders may carry the channel in `source`,
 * in `external_provider`, or both, so both columns are considered.
 */
export function buildOrderSourceExpression(source: OrderSourceFilter): { column: 'source'; value: string } | { or: string } {
  if (source === 'storefront' || source === 'pos') return { column: 'source', value: source };
  if (source === 'marketplace') {
    return { or: 'source.in.(ifood,99food),external_provider.in.(ifood,99food)' };
  }
  return { or: `source.eq.${source},external_provider.eq.${source}` };
}

export interface OrderPage<T> {
  items: T[];
  total: number;
}

export interface CollectedOrders<T> extends OrderPage<T> {
  truncated: boolean;
}

export const ACTIVE_PAGE_SIZE = 100;
export const ACTIVE_MAX_PAGES = 100;
export interface OrderCursor { createdAt: string; id: string }

/**
 * Keyset pagination avoids offset shifts when active orders change. A later
 * poll includes newer orders; the safety cap reports incomplete results.
 */
export async function collectActiveOrders<T extends { id: string; created_at: string }>(
  fetchPage: (cursor: OrderCursor | undefined, limit: number) => Promise<OrderPage<T>>,
  opts: { pageSize?: number; maxPages?: number } = {},
): Promise<CollectedOrders<T>> {
  const pageSize = opts.pageSize ?? ACTIVE_PAGE_SIZE;
  const maxPages = opts.maxPages ?? ACTIVE_MAX_PAGES;
  const seen = new Map<string, T>();
  let total = 0;
  let cursor: OrderCursor | undefined;
  let truncated = false;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await fetchPage(cursor, pageSize);
    if (page === 0) total = res.total;
    for (const item of res.items) if (!seen.has(item.id)) seen.set(item.id, item);
    if (res.items.length < pageSize) break;
    const last = res.items[res.items.length - 1];
    if (!last?.created_at || !last.id || (cursor?.createdAt === last.created_at && cursor.id === last.id))
      throw new Error("Não foi possível continuar a lista de pedidos.");
    cursor = { createdAt: last.created_at, id: last.id };
    if (page === maxPages - 1) truncated = true;
  }
  const items = [...seen.values()];
  return { items, total: Math.max(total, items.length), truncated };
}

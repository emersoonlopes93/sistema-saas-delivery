export interface OrderPage<T> {
  items: T[];
  total: number;
}

export interface CollectedOrders<T> extends OrderPage<T> {
  truncated: boolean;
}

export const ACTIVE_PAGE_SIZE = 100;
export const ACTIVE_MAX_PAGES = 5;

/**
 * Collects every active order page by page (bounded) so that the kanban never
 * depends on a small first window. Items are de-duplicated by id because new
 * orders arriving between pages shift offsets.
 */
export async function collectActiveOrders<T extends { id: string }>(
  fetchPage: (offset: number, limit: number) => Promise<OrderPage<T>>,
  opts: { pageSize?: number; maxPages?: number } = {},
): Promise<CollectedOrders<T>> {
  const pageSize = opts.pageSize ?? ACTIVE_PAGE_SIZE;
  const maxPages = opts.maxPages ?? ACTIVE_MAX_PAGES;
  const seen = new Map<string, T>();
  let total = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await fetchPage(page * pageSize, pageSize);
    total = res.total;
    for (const item of res.items) if (!seen.has(item.id)) seen.set(item.id, item);
    if (res.items.length < pageSize || (page + 1) * pageSize >= res.total) break;
  }
  const items = [...seen.values()];
  return { items, total, truncated: total > items.length };
}

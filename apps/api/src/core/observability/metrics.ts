import { performance, monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * Dependency-free in-process metrics with Prometheus text exposition.
 * Cardinality is bounded per metric: once MAX_SERIES is reached, new label sets
 * collapse into {overflow="true"}. Never label with tenant/order/customer ids.
 */
const MAX_SERIES = 200;
const DURATION_BUCKETS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

type Labels = Record<string, string>;

function labelKey(labels: Labels): string {
  return Object.keys(labels)
    .sort()
    .map((k) => `${k}="${String(labels[k]).replace(/[\\"\n]/g, '_')}"`)
    .join(',');
}

class Counter {
  private readonly series = new Map<string, number>();
  constructor(readonly name: string, readonly help: string) {}
  inc(labels: Labels = {}, by = 1): void {
    let key = labelKey(labels);
    if (!this.series.has(key) && this.series.size >= MAX_SERIES) key = 'overflow="true"';
    this.series.set(key, (this.series.get(key) ?? 0) + by);
  }
  get(labels: Labels = {}): number {
    return this.series.get(labelKey(labels)) ?? 0;
  }
  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [key, value] of this.series) lines.push(`${this.name}${key ? `{${key}}` : ''} ${value}`);
    return lines;
  }
}

class Histogram {
  private readonly series = new Map<string, { buckets: number[]; sum: number; count: number }>();
  constructor(readonly name: string, readonly help: string, private readonly bounds = DURATION_BUCKETS) {}
  observe(labels: Labels, value: number): void {
    let key = labelKey(labels);
    if (!this.series.has(key) && this.series.size >= MAX_SERIES) key = 'overflow="true"';
    let entry = this.series.get(key);
    if (!entry) {
      entry = { buckets: this.bounds.map(() => 0), sum: 0, count: 0 };
      this.series.set(key, entry);
    }
    this.bounds.forEach((bound, i) => {
      if (value <= bound) entry.buckets[i] += 1;
    });
    entry.sum += value;
    entry.count += 1;
  }
  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const [key, entry] of this.series) {
      const prefix = key ? `${key},` : '';
      this.bounds.forEach((bound, i) => lines.push(`${this.name}_bucket{${prefix}le="${bound}"} ${entry.buckets[i]}`));
      lines.push(`${this.name}_bucket{${prefix}le="+Inf"} ${entry.count}`);
      lines.push(`${this.name}_sum${key ? `{${key}}` : ''} ${entry.sum}`);
      lines.push(`${this.name}_count${key ? `{${key}}` : ''} ${entry.count}`);
    }
    return lines;
  }
}

export const httpRequestsTotal = new Counter('pedehub_http_requests_total', 'HTTP requests by method, route group and status class');
export const httpRequestDuration = new Histogram('pedehub_http_request_duration_seconds', 'HTTP request latency in seconds');
export const rateLimitedTotal = new Counter('pedehub_rate_limited_total', 'Requests rejected by rate limiting, by policy');
export const unhandledErrorsTotal = new Counter('pedehub_unhandled_errors_total', 'Unhandled (5xx) exceptions');
export const webhooksReceivedTotal = new Counter('pedehub_webhooks_received_total', 'Webhook requests received by provider group');
export const readinessFailuresTotal = new Counter('pedehub_readiness_failures_total', 'Readiness probe failures by check');
export const webPushSubscriptionsTotal = new Counter('pedehub_web_push_subscriptions_total', 'Web Push subscription lifecycle events by action');
export const webPushDeliveriesTotal = new Counter('pedehub_web_push_deliveries_total', 'Web Push delivery attempts by outcome');

const bootTime = Date.now();
const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
eventLoopDelay.enable();
let extraGauges: Array<() => Record<string, number>> = [];

/** Registers a callback producing named gauges (queue depth, backlog, etc.). */
export function registerGaugeProvider(provider: () => Record<string, number>): void {
  extraGauges = [...extraGauges, provider];
}

export function renderMetrics(): string {
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const gauges: Record<string, number> = {
    pedehub_process_uptime_seconds: Math.round((Date.now() - bootTime) / 1000),
    pedehub_process_resident_memory_bytes: mem.rss,
    pedehub_process_heap_used_bytes: mem.heapUsed,
    pedehub_process_heap_total_bytes: mem.heapTotal,
    pedehub_process_cpu_user_seconds: cpu.user / 1e6,
    pedehub_process_cpu_system_seconds: cpu.system / 1e6,
    pedehub_event_loop_utilization_ratio: performance.eventLoopUtilization().utilization,
    pedehub_event_loop_delay_p95_seconds: eventLoopDelay.count > 0 ? eventLoopDelay.percentile(95) / 1e9 : 0,
  };
  for (const provider of extraGauges) {
    try {
      Object.assign(gauges, provider());
    } catch {
      // A broken provider must never break the scrape.
    }
  }
  const lines: string[] = [];
  for (const metric of [httpRequestsTotal, httpRequestDuration, rateLimitedTotal, unhandledErrorsTotal, webhooksReceivedTotal, readinessFailuresTotal, webPushSubscriptionsTotal, webPushDeliveriesTotal]) {
    lines.push(...metric.render());
  }
  for (const [name, value] of Object.entries(gauges)) {
    lines.push(`# TYPE ${name} gauge`, `${name} ${value}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Collapses ids so route labels stay low-cardinality and free of personal data. */
export function normalizeRoute(path: string): string {
  const clean = path.split('?')[0] ?? '';
  return (
    clean
      .split('/')
      .map((segment) => {
        if (!segment) return segment;
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return ':id';
        if (/^\d+$/.test(segment)) return ':n';
        if (segment.length > 24 || /[0-9]{4,}/.test(segment)) return ':token';
        return segment;
      })
      .join('/')
      .slice(0, 120) || '/'
  );
}

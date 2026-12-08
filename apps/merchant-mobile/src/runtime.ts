/** Context generations fence every read and mutation, including late successful responses. */
export class ContextEpoch {
  generation = 0;
  private controller = new AbortController();
  get signal() {
    return this.controller.signal;
  }
  rotate() {
    this.controller.abort();
    this.controller = new AbortController();
    return ++this.generation;
  }
  assert(generation: number) {
    if (generation !== this.generation)
      throw new DOMException("Contexto alterado", "AbortError");
  }
}
export class SingleFlight<T> {
  private flight?: Promise<T>;
  run(operation: () => Promise<T>): Promise<T> {
    if (!this.flight)
      this.flight = operation().finally(() => {
        this.flight = undefined;
      });
    return this.flight;
  }
}
export const retryDelay = (attempt: number) =>
  Math.min(30_000, 1000 * 2 ** attempt);

export function isInvalidSessionError(error: { status?: number } | null): boolean {
  return Boolean(error && [400, 401, 403].includes(error.status ?? 0));
}

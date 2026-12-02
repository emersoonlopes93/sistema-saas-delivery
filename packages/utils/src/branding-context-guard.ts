export interface AsyncOpToken {
  epoch: number;
  ctxKey: string;
  opId: number;
}

/**
 * Coordinates tenant:store context switches (including A -> B -> A) and
 * per-operation sequences so stale async results and object URLs are discarded.
 */
export class BrandingContextGuard {
  private epoch = 0;
  private ctxKey = '';
  private opSeq = 0;

  switchContext(tenantId?: string | null, storeId?: string | null): number {
    this.epoch += 1;
    this.opSeq += 1;
    this.ctxKey = `${tenantId || ''}:${storeId || ''}`;
    return this.epoch;
  }

  beginOperation(tenantId: string, storeId: string): AsyncOpToken {
    this.opSeq += 1;
    return {
      epoch: this.epoch,
      ctxKey: `${tenantId}:${storeId}`,
      opId: this.opSeq,
    };
  }

  isContextActive(epoch: number, ctxKey: string): boolean {
    return this.epoch === epoch && this.ctxKey === ctxKey;
  }

  isOperationActive(token: AsyncOpToken): boolean {
    return (
      this.epoch === token.epoch &&
      this.ctxKey === token.ctxKey &&
      this.opSeq === token.opId
    );
  }
}

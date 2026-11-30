import type { NextFunction, Request, Response } from 'express';

export interface PayloadComplexityLimits {
  maxDepth: number;
  maxArrayLength: number;
  maxObjectKeys: number;
  maxTotalNodes: number;
  maxStringLength: number;
}

export const DEFAULT_PAYLOAD_LIMITS: PayloadComplexityLimits = {
  maxDepth: 20,
  maxArrayLength: 2000,
  maxObjectKeys: 500,
  maxTotalNodes: 15_000,
  maxStringLength: 100_000,
};

export class PayloadComplexityError extends Error {
  constructor(readonly reason: string) {
    super('Estrutura da requisição excede os limites permitidos.');
  }
}

/**
 * Iterative (stack-safe) O(N) pre-validation guard against oversized collections,
 * excessive nesting depth and pathological JSON structures (mitigates Zod GHSA-mrhx-c7xc-m3w5
 * before any schema parser allocates frames).
 */
export function assertPayloadWithinLimits(
  value: unknown,
  limits: PayloadComplexityLimits = DEFAULT_PAYLOAD_LIMITS,
): void {
  if (value === null || value === undefined) return;
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }];
  let totalNodes = 0;

  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    totalNodes += 1;
    if (totalNodes > limits.maxTotalNodes) {
      throw new PayloadComplexityError('maxTotalNodes');
    }
    if (typeof node === 'string') {
      if (node.length > limits.maxStringLength) throw new PayloadComplexityError('maxStringLength');
      continue;
    }
    if (node === null || typeof node !== 'object') continue;
    if (Buffer.isBuffer(node)) continue;

    if (depth >= limits.maxDepth) {
      throw new PayloadComplexityError('maxDepth');
    }
    if (Array.isArray(node)) {
      if (node.length > limits.maxArrayLength) throw new PayloadComplexityError('maxArrayLength');
      for (let i = node.length - 1; i >= 0; i--) {
        stack.push({ node: node[i], depth: depth + 1 });
      }
      continue;
    }
    const keys = Object.keys(node as Record<string, unknown>);
    if (keys.length > limits.maxObjectKeys) {
      throw new PayloadComplexityError('maxObjectKeys');
    }
    const rec = node as Record<string, unknown>;
    for (let i = keys.length - 1; i >= 0; i--) {
      stack.push({ node: rec[keys[i]!], depth: depth + 1 });
    }
  }
}

export function createPayloadComplexityMiddleware(limits: PayloadComplexityLimits = DEFAULT_PAYLOAD_LIMITS) {
  return function payloadComplexityGuard(req: Request, res: Response, next: NextFunction): void {
    if (req.body === undefined || req.body === null) return next();
    try {
      assertPayloadWithinLimits(req.body, limits);
      next();
    } catch (error) {
      if (error instanceof PayloadComplexityError) {
        res.status(400).json({ statusCode: 400, message: error.message });
        return;
      }
      next(error);
    }
  };
}

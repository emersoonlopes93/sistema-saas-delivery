'use client';

import * as React from 'react';
import { Printer } from 'lucide-react';
import { Button } from '@saas/ui';
import type { PrintDestination, PrintDocumentType } from '@saas/contracts';
import { apiClient } from '@/lib/api-client';

type PrintActionButtonProps = {
  mode: 'order' | 'cash';
  targetId: string;
  tenantId: string;
  storeId: string;
  destination?: PrintDestination;
  documentType?: PrintDocumentType;
  label?: string;
  variant?: React.ComponentProps<typeof Button>['variant'];
  size?: React.ComponentProps<typeof Button>['size'];
  className?: string;
  'data-testid'?: string;
};

export function PrintActionButton({
  mode,
  targetId,
  tenantId,
  storeId,
  destination,
  documentType,
  label = 'Imprimir',
  variant = 'outline',
  size = 'sm',
  className,
  'data-testid': testId,
}: PrintActionButtonProps) {
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  async function handlePrint() {
    if (!tenantId || !storeId || !targetId || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const endpoint =
        mode === 'order'
          ? `/printing/orders/${targetId}/enqueue`
          : `/printing/cash-sessions/${targetId}/enqueue`;
      const payload =
        mode === 'order'
          ? { destination, documentType }
          : {};
      await apiClient(endpoint, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify(payload),
      });
      setFeedback({ type: 'ok', text: 'Enviado para fila' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Falha ao enfileirar impressão',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={busy}
        onClick={() => void handlePrint()}
        className={className}
        data-testid={testId}
      >
        <Printer className="mr-1.5 h-3.5 w-3.5" />
        {busy ? 'Enfileirando...' : label}
      </Button>
      {feedback && (
        <span
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={
            feedback.type === 'err'
              ? 'text-[11px] font-medium text-destructive'
              : 'text-[11px] font-medium text-emerald-600 dark:text-emerald-400'
          }
        >
          {feedback.text}
        </span>
      )}
    </div>
  );
}

'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button } from '@saas/ui';
import { ArrowLeft } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { FinanceAccessGuard, FinanceNavTabs } from '../../../finance-shared';
import { PixReconciliationPanel } from '../../pix-reconciliation-panel';

export default function MercadoPagoGatewayReconciliationPage() {
  return (
    <FinanceAccessGuard>
      <div className="space-y-6">
        <PageHeader
          title="Conciliação Online · Mercado Pago Pix"
          description="Cobranças Pix, taxas reais de gateway, webhooks, split e extratos de liquidação."
          action={
            <Link href="/finance/reconciliation">
              <Button size="sm" variant="outline">
                <ArrowLeft className="mr-1.5 h-4 w-4" /> Central de Conciliação
              </Button>
            </Link>
          }
        />
        <FinanceNavTabs active="/finance/reconciliation" />
        <PixReconciliationPanel />
      </div>
    </FinanceAccessGuard>
  );
}

'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button } from '@saas/ui';
import { ArrowLeft } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { FinanceAccessGuard, FinanceNavTabs } from '../../../finance-shared';
import { Food99FinancialPanel } from '../../food99-financial-panel';

export default function Food99MarketplaceReconciliationPage() {
  return (
    <FinanceAccessGuard>
      <div className="space-y-6">
        <PageHeader
          title="Conciliação Financeira · 99Food"
          description="Espaço de trabalho oficial da 99Food: visão geral, lançamentos Bill Data, repasses, comparativo API × XLSX e histórico."
          action={
            <Link href="/finance/reconciliation">
              <Button size="sm" variant="outline">
                <ArrowLeft className="mr-1.5 h-4 w-4" /> Central de Conciliação
              </Button>
            </Link>
          }
        />
        <FinanceNavTabs active="/finance/reconciliation" />
        <Food99FinancialPanel />
      </div>
    </FinanceAccessGuard>
  );
}

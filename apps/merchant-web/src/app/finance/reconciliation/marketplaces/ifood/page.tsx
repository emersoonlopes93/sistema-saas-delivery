'use client';

import * as React from 'react';
import Link from 'next/link';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui';
import { ArrowLeft, Clock } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { FinanceAccessGuard, FinanceNavTabs } from '../../../finance-shared';

export default function IFoodReconciliationPlaceholderPage() {
  return (
    <FinanceAccessGuard>
      <div className="space-y-6">
        <PageHeader
          title="Conciliação Financeira · iFood"
          description="Espaço reservado para futura integração financeira com o iFood."
          action={
            <Link href="/finance/reconciliation">
              <Button size="sm" variant="outline">
                <ArrowLeft className="mr-1.5 h-4 w-4" /> Voltar à Central
              </Button>
            </Link>
          }
        />
        <FinanceNavTabs active="/finance/reconciliation" />
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Clock className="h-5 w-5 text-muted-foreground" />
              <CardTitle>Integração iFood ainda não disponível</CardTitle>
              <Badge variant="secondary">Indisponível</Badge>
            </div>
            <CardDescription>
              O conector financeiro oficial do iFood ainda não está habilitado nesta versão do PedeHub.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Nenhuma sincronização, leitura de extrato ou projeção automática do iFood está ativa no momento.
            Quando disponibilizada, seguirá o mesmo padrão auditável da 99Food.
          </CardContent>
        </Card>
      </div>
    </FinanceAccessGuard>
  );
}

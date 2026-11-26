'use client';

import * as React from 'react';
import Link from 'next/link';
import { formatCurrencyBRL } from '@saas/utils';
import type { FinancePeriodPreset } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { Badge, Button, Card, CardContent, Input } from '@saas/ui';
import { Lock } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';

export function formatCentsBRL(cents: number | null | undefined): string {
  return formatCurrencyBRL((cents ?? 0) / 100);
}

export function parseReaisToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/\s+/g, '').replace(/\./g, '').replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

export const PERIOD_OPTIONS: { value: FinancePeriodPreset; label: string }[] = [
  { value: 'today', label: 'Hoje' },
  { value: '7d', label: 'Últimos 7 dias' },
  { value: '30d', label: 'Últimos 30 dias' },
  { value: 'current_month', label: 'Mês atual' },
  { value: 'previous_month', label: 'Mês anterior' },
  { value: 'custom', label: 'Personalizado' },
];

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Dinheiro',
  pix: 'Pix',
  card: 'Cartão',
  bank_transfer: 'Transferência',
  boleto: 'Boleto',
  other: 'Outro',
};

export const PAYABLE_STATUS_LABELS: Record<string, string> = {
  open: 'Em aberto',
  partially_paid: 'Parcialmente pago',
  paid: 'Pago',
  canceled: 'Cancelado',
};

export function FinancePeriodBar({
  period,
  startDate,
  endDate,
  onChange,
  timezone,
  periodStart,
  periodEnd,
}: {
  period: FinancePeriodPreset;
  startDate: string;
  endDate: string;
  onChange: (next: { period: FinancePeriodPreset; startDate?: string; endDate?: string }) => void;
  timezone?: string;
  periodStart?: string;
  periodEnd?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {PERIOD_OPTIONS.map((opt) => (
          <Button
            key={opt.value}
            type="button"
            size="sm"
            variant={period === opt.value ? 'primary' : 'outline'}
            onClick={() => onChange({ period: opt.value, startDate, endDate })}
          >
            {opt.label}
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {period === 'custom' && (
          <>
            <Input
              type="date"
              aria-label="Data inicial"
              value={startDate}
              onChange={(e) => onChange({ period: 'custom', startDate: e.target.value, endDate })}
              className="w-36 h-8 text-xs"
            />
            <span className="text-xs text-muted-foreground">até</span>
            <Input
              type="date"
              aria-label="Data final"
              value={endDate}
              onChange={(e) => onChange({ period: 'custom', startDate, endDate: e.target.value })}
              className="w-36 h-8 text-xs"
            />
          </>
        )}
        {periodStart && periodEnd && (
          <Badge variant="outline" className="text-[11px] font-normal">
            {periodStart} a {periodEnd} {timezone ? `(${timezone})` : ''}
          </Badge>
        )}
      </div>
    </div>
  );
}

export function FinanceNavTabs({ active }: { active: string }) {
  const tabs = [
    { href: '/finance', label: 'Visão geral' },
    { href: '/finance/accounts', label: 'Contas e caixas' },
    { href: '/finance/cash-flow', label: 'Fluxo de caixa' },
    { href: '/finance/payables', label: 'Contas a pagar' },
    { href: '/finance/receivables', label: 'Contas a receber' },
    { href: '/finance/dre', label: 'DRE gerencial' },
    { href: '/finance/profitability', label: 'Rentabilidade' },
    { href: '/finance/reconciliation', label: 'Conciliação' },
  ];

  return (
    <div className="flex flex-wrap gap-2 border-b border-border pb-3">
      {tabs.map((tab) => {
        const isActive =
          active === tab.href ||
          (tab.href === '/finance/reconciliation' && active.startsWith('/finance/reconciliation'));
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              isActive
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}

export function FinanceAccessGuard({ children }: { children: React.ReactNode }) {
  const { financeEnabled, can, loading, storeId } = useMerchantAdmin();

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground">
        Carregando módulo financeiro...
      </div>
    );
  }

  if (!financeEnabled || !can(Permissions.FINANCE_VIEW)) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
          <Lock className="h-8 w-8 text-muted-foreground" />
          <div>
            <p className="font-semibold">Acesso financeiro indisponível</p>
            <p className="text-sm text-muted-foreground">
              Verifique se o módulo financeiro está habilitado no plano e se seu perfil possui permissão de leitura financeira.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!storeId) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          Selecione uma loja no topo para visualizar os dados financeiros.
        </CardContent>
      </Card>
    );
  }

  return <>{children}</>;
}


import { Archive, CheckCircle2, AlertTriangle, CircleX, OctagonAlert } from 'lucide-react';

export type StockStatus = 'normal' | 'low' | 'zero' | 'negative' | 'archived';

export function stockStatus(active: boolean, quantity: number, minimum: number): StockStatus {
  if (!active) return 'archived';
  if (quantity < 0) return 'negative';
  if (quantity === 0) return 'zero';
  return quantity <= minimum ? 'low' : 'normal';
}

const statuses = {
  normal: { label: 'Normal', icon: CheckCircle2, color: 'bg-emerald-100 text-emerald-900 border-emerald-400 dark:bg-emerald-900 dark:text-emerald-100 dark:border-emerald-500' },
  low: { label: 'Estoque baixo', icon: AlertTriangle, color: 'bg-amber-100 text-amber-900 border-amber-400 dark:bg-amber-900 dark:text-amber-100 dark:border-amber-500' },
  zero: { label: 'Estoque zerado', icon: CircleX, color: 'bg-red-100 text-red-800 border-red-400 dark:bg-red-950 dark:text-red-200 dark:border-red-500' },
  negative: { label: 'Saldo negativo', icon: OctagonAlert, color: 'bg-red-900 text-white border-red-950 dark:bg-red-900 dark:text-white dark:border-red-300' },
  archived: { label: 'Arquivado', icon: Archive, color: 'bg-slate-200 text-slate-800 border-slate-400 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-500' },
};

export function StockStatusBadge({ status }: { status: StockStatus }) {
  const { label, icon: Icon, color } = statuses[status];
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold ${color}`}><Icon aria-hidden="true" className="h-3.5 w-3.5" />{label}</span>;
}

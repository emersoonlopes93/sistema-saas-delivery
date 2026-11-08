'use client';

import Link from 'next/link';
import { ArrowRight, CreditCard, Settings2, Truck } from 'lucide-react';
import { Card, CardContent, EmptyState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';

export default function SettingsPage() {
  const { storeId, can, catalogEnabled } = useMerchantAdmin();
  const available = catalogEnabled && can(Permissions.STORE_SETTINGS_MANAGE) && !!storeId;
  return <div className="space-y-7">
    <PageHeader eyebrow="Configurações" title="Configurações da loja" description="Ajuste somente as opções já disponíveis para a unidade ativa. Configurações da empresa e novas regras de entrega serão adicionadas em fases futuras." />
    {!available ? <EmptyState title="Configurações indisponíveis" description="Selecione uma loja e verifique sua permissão para administrar atendimento e entrega." icon={Settings2} /> : <section className="grid gap-4 lg:grid-cols-2">
      <Link href="/settings/orders" className="group rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
        <Card className="h-full transition-colors group-hover:border-primary/50"><CardContent className="flex gap-4 p-5 sm:p-6"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Truck className="h-5 w-5" /></span><span className="min-w-0 flex-1"><span className="block text-base font-semibold">Atendimento e entrega</span><span className="mt-1 block text-sm leading-6 text-muted-foreground">Modalidades, pagamentos e zonas de entrega da loja ativa.</span></span><ArrowRight className="mt-1 h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" /></CardContent></Card>
      </Link>
      <Card className="border-dashed"><CardContent className="flex gap-4 p-5 sm:p-6"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground"><CreditCard className="h-5 w-5" /></span><span><span className="block text-base font-semibold">Mais configurações em breve</span><span className="mt-1 block text-sm leading-6 text-muted-foreground">Dados comerciais, identidade e horários serão liberados com persistência e permissões próprias na Fase 03C.3.</span></span></CardContent></Card>
    </section>}
  </div>;
}

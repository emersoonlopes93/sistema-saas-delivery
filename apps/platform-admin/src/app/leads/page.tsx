'use client';
import * as React from 'react';
import { Badge, Button, Card, CardContent } from '@saas/ui';
import { PlatformPermissions } from '@saas/contracts';
import { usePlatformAdmin } from '@/components/platform-shell';
import { PageHeader } from '@/components/page-header';
import { platformApiClient } from '@/lib/api-client';

type Lead = { id: string; created_at: string; stage: 'awaiting_confirmation' | 'awaiting_setup' | 'onboarding_started'; email: string | null; business_name: string | null; updated_at: string | null };
const labels = { awaiting_confirmation: 'Aguardando confirmação', awaiting_setup: 'Aguardando configuração', onboarding_started: 'Configuração iniciada' };
const date = (value: string) => new Date(value).toLocaleString('pt-BR');

export default function LeadsPage() {
  const { can, profile } = usePlatformAdmin();
  const allowed = can(PlatformPermissions.TENANTS_MANAGE) && profile?.aal === 'aal2';
  const [page, setPage] = React.useState(0);
  const [result, setResult] = React.useState<{ items: Lead[]; hasMore: boolean } | null>(null);
  const [error, setError] = React.useState('');
  const [revision, setRevision] = React.useState(0);
  React.useEffect(() => {
    setResult(null); setError('');
    if (!allowed) return;
    let alive = true;
    platformApiClient<{ items: Lead[]; hasMore: boolean }>(`/platform/signup-leads?offset=${page*20}`)
      .then(data => { if (alive) setResult(data); })
      .catch(() => { if (alive) setError('Não foi possível carregar os cadastros.'); });
    return () => { alive = false; };
  }, [allowed, page, revision, profile?.userId]);
  return <div className="space-y-5">
    <PageHeader title="Novos cadastros" description="Acompanhe os cadastros iniciados nos últimos 30 dias que ainda não criaram uma loja." />
    {!allowed ? <Card><CardContent className="p-5">Esta área requer permissão de gestão de empresas e autenticação em duas etapas.</CardContent></Card> :
      <><p className="text-sm text-muted-foreground">O e-mail aparece somente quando confirmado e quando a pessoa autorizou receber ajuda. Nenhuma mensagem é enviada automaticamente.</p>
        {error ? <div role="alert"><p>{error}</p><Button onClick={()=>setRevision(v=>v+1)}>Tentar novamente</Button></div> :
          !result ? <p role="status">Carregando cadastros…</p> :
          <Card><CardContent className="divide-y divide-border p-0">
            {result.items.length === 0 && <p className="p-6 text-sm text-muted-foreground">Nenhum cadastro pendente nesta página.</p>}
            {result.items.map(item=><article key={item.id} className="grid gap-3 p-4 sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="min-w-0"><h2 className="font-semibold break-words">{item.business_name || 'Negócio ainda não informado'}</h2><p className="text-sm text-muted-foreground">Cadastro em {date(item.created_at)}</p>{item.updated_at && <p className="text-xs text-muted-foreground">Última configuração: {date(item.updated_at)}</p>}<p className="mt-1 text-sm break-all">{item.email || 'Contato não disponibilizado'}</p></div>
              <Badge variant="secondary">{labels[item.stage]}</Badge>
            </article>)}
            <div className="flex items-center justify-between gap-2 p-4"><Button variant="outline" disabled={!page} onClick={()=>setPage(v=>v-1)}>Anterior</Button><span className="text-sm">Página {page+1}</span><Button variant="outline" disabled={!result.hasMore} onClick={()=>setPage(v=>v+1)}>Próxima</Button></div>
          </CardContent></Card>}
      </>}
  </div>;
}

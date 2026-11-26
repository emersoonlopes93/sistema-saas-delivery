'use client';

import * as React from 'react';
import { ShieldAlert, CheckCircle2 } from 'lucide-react';
import { PlatformPermissions } from '@saas/contracts';
import { Badge, Button, Card, CardContent, Input, Label, ModalForm } from '@saas/ui';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

type MercadoPagoAccountRow = {
  id: string;
  tenant_id: string;
  store_id: string | null;
  environment: 'sandbox' | 'production';
  auth_status: string;
  refresh_state: string;
  external_account_id: string | null;
  provider_enabled: boolean;
  tenant_enabled: boolean;
  pix_enabled: boolean;
  split_enabled: boolean;
  emergency_blocked: boolean;
  emergency_blocked_at: string | null;
  emergency_blocked_reason: string | null;
  updated_at: string;
  tenants?: { name?: string } | null;
  stores?: { name?: string } | null;
};

export function PlatformMercadoPagoSection() {
  const { can } = usePlatformAdmin();
  const canManage = can(PlatformPermissions.COMMISSIONS_MANAGE);

  const [accounts, setAccounts] = React.useState<MercadoPagoAccountRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [blockTarget, setBlockTarget] = React.useState<{
    account: MercadoPagoAccountRow;
    nextBlocked: boolean;
  } | null>(null);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await platformApiClient<{ accounts: MercadoPagoAccountRow[] }>(
        '/platform/finance/mercadopago/accounts',
      );
      setAccounts(res.accounts ?? []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar contas Mercado Pago.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function submitBlock(e: React.FormEvent) {
    e.preventDefault();
    if (!blockTarget || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await platformApiClient(
        `/platform/finance/mercadopago/accounts/${blockTarget.account.id}/emergency-block`,
        {
          method: 'POST',
          body: JSON.stringify({
            blocked: blockTarget.nextBlocked,
            reason: reason.trim(),
          }),
        },
      );
      setNotice(
        blockTarget.nextBlocked
          ? 'Bloqueio emergencial aplicado e auditado.'
          : 'Bloqueio emergencial removido.',
      );
      setBlockTarget(null);
      setReason('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Falha ao atualizar bloqueio emergencial.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">
              Monitoramento Mercado Pago & Bloqueios Emergenciais
            </h2>
            <p className="text-xs text-muted-foreground">
              Conexões self-service dos lojistas. Super Admin monitora saúde OAuth/Pix e aplica
              bloqueios emergenciais sem aprovar manualmente cada lojista.
            </p>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
            Atualizar
          </Button>
        </div>

        {notice && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>{notice}</span>
          </div>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}

        {loading ? (
          <p className="text-xs text-muted-foreground">Carregando contas Mercado Pago...</p>
        ) : accounts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Nenhuma conta Mercado Pago conectada até o momento.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-muted/40 uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Empresa / Loja</th>
                  <th className="px-3 py-2">Ambiente</th>
                  <th className="px-3 py-2">OAuth</th>
                  <th className="px-3 py-2">Seller ID</th>
                  <th className="px-3 py-2">Flags</th>
                  <th className="px-3 py-2">Bloqueio</th>
                  <th className="px-3 py-2 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {accounts.map((acc) => (
                  <tr key={acc.id}>
                    <td className="px-3 py-2">
                      <div className="font-medium">{acc.tenants?.name ?? acc.tenant_id.slice(0, 8)}</div>
                      <div className="text-muted-foreground">
                        {acc.stores?.name ?? acc.store_id ?? 'Tenant'}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono">{acc.environment}</td>
                    <td className="px-3 py-2">
                      <Badge variant={acc.auth_status === 'authorized' ? 'success' : 'outline'}>
                        {acc.auth_status}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 font-mono">{acc.external_account_id ?? '—'}</td>
                    <td className="px-3 py-2">
                      provider:{String(acc.provider_enabled)} · pix:{String(acc.pix_enabled)} · split:
                      {String(acc.split_enabled)}
                    </td>
                    <td className="px-3 py-2">
                      {acc.emergency_blocked ? (
                        <Badge variant="destructive">Bloqueado</Badge>
                      ) : (
                        <Badge variant="outline">Normal</Badge>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {canManage && (
                        <Button
                          type="button"
                          size="sm"
                          variant={acc.emergency_blocked ? 'outline' : 'destructive'}
                          onClick={() =>
                            setBlockTarget({ account: acc, nextBlocked: !acc.emergency_blocked })
                          }
                        >
                          <ShieldAlert className="mr-1 h-3.5 w-3.5" />
                          {acc.emergency_blocked ? 'Desbloquear' : 'Bloqueio Emergencial'}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <ModalForm
          open={Boolean(blockTarget)}
          onOpenChange={(next) => {
            if (!next) setBlockTarget(null);
          }}
          title={
            blockTarget?.nextBlocked
              ? 'Aplicar Bloqueio Emergencial Mercado Pago'
              : 'Remover Bloqueio Emergencial Mercado Pago'
          }
          description="Ação imediata e auditada na plataforma."
          submitLabel={blockTarget?.nextBlocked ? 'Bloquear Agora' : 'Desbloquear'}
          isLoading={busy}
          onSubmit={submitBlock}
        >
          <div>
            <Label htmlFor="mp-block-reason" required={Boolean(blockTarget?.nextBlocked)}>
              Motivo (Auditoria)
            </Label>
            <Input
              id="mp-block-reason"
              required={Boolean(blockTarget?.nextBlocked)}
              minLength={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex: Divergência de webhooks ou suspeita operacional"
            />
          </div>
        </ModalForm>
      </CardContent>
    </Card>
  );
}

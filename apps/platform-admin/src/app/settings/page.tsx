'use client';

import * as React from 'react';
import { CheckCircle2, Settings } from 'lucide-react';
import { PlatformPermissions } from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  ErrorState,
  Input,
  Label,
  LoadingState,
} from '@saas/ui';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformSettingsPage() {
  const { can } = usePlatformAdmin();
  const canEdit = can(PlatformPermissions.FEATURE_FLAGS_MANAGE);

  const [settings, setSettings] = React.useState<any>(null);
  const [platformName, setPlatformName] = React.useState('PedeHub');
  const [timezone, setTimezone] = React.useState('America/Sao_Paulo');
  const [printAgentApiBaseUrl, setPrintAgentApiBaseUrl] = React.useState('https://api2.kigula.dpdns.org');
  const [slaUrgent, setSlaUrgent] = React.useState(2);
  const [slaHigh, setSlaHigh] = React.useState(8);
  const [slaNormal, setSlaNormal] = React.useState(24);
  const [reason, setReason] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await platformApiClient<any>('/platform/settings');
      setSettings(data);
      if (data) {
        setPlatformName(data.platform_name ?? 'PedeHub');
        setTimezone(data.default_timezone ?? 'America/Sao_Paulo');
        setPrintAgentApiBaseUrl(data.print_agent_api_base_url ?? 'https://api2.kigula.dpdns.org');
        setSlaUrgent(data.support_sla_hours_urgent ?? 2);
        setSlaHigh(data.support_sla_hours_high ?? 8);
        setSlaNormal(data.support_sla_hours_normal ?? 24);
      }
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar configurações.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await platformApiClient('/platform/settings', {
        method: 'PUT',
        body: JSON.stringify({
          platformName: platformName.trim(),
          defaultTimezone: timezone.trim(),
          printAgentApiBaseUrl: printAgentApiBaseUrl.trim().replace(/\/+$/, ''),
          supportSlaHoursUrgent: Number(slaUrgent),
          supportSlaHoursHigh: Number(slaHigh),
          supportSlaHoursNormal: Number(slaNormal),
          reason: reason.trim(),
        }),
      });
      setReason('');
      setNotice('Configurações da plataforma atualizadas e auditadas.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao atualizar configurações.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <LoadingState message="Carregando configurações..." />;
  if (error && !settings) return <ErrorState message={error} onRetry={() => void load()} />;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Control Plane"
        title="Configurações da Plataforma"
        description="Parâmetros operacionais, prazos de SLA e estado das flags de segurança financeira."
      />

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}
      {error && <ErrorState message={error} />}

      <Card>
        <CardContent className="space-y-4 p-6">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-primary" />
            <h2 className="text-base font-semibold">Flags de Segurança Financeira (Homologação)</h2>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge variant="outline">
              external_billing_enabled: {String(settings?.external_billing_enabled ?? false)}
            </Badge>
            <Badge variant="outline">
              auto_charge_enabled: {String(settings?.auto_charge_enabled ?? false)}
            </Badge>
            <Badge variant="outline">
              pix_split_enabled: {String(settings?.pix_split_enabled ?? false)}
            </Badge>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-6">
          <form onSubmit={save} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="set-name">Nome da Plataforma</Label>
                <Input
                  id="set-name"
                  disabled={!canEdit}
                  value={platformName}
                  onChange={(e) => setPlatformName(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="set-tz">Fuso Comercial Padrão</Label>
                <Input
                  id="set-tz"
                  disabled={!canEdit}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                />
              </div>
            </div>

            <div className="max-w-2xl">
              <Label htmlFor="print-agent-api-base-url">URL central da API do Print Agent</Label>
              <Input
                id="print-agent-api-base-url"
                type="url"
                required
                disabled={!canEdit}
                value={printAgentApiBaseUrl}
                onChange={(e) => setPrintAgentApiBaseUrl(e.target.value)}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Aplicada pelos agentes em até 5 minutos. O endereço de bootstrap precisa continuar acessível para distribuir alterações.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <Label htmlFor="sla-u">SLA Urgente (horas)</Label>
                <Input
                  id="sla-u"
                  type="number"
                  min="1"
                  disabled={!canEdit}
                  value={slaUrgent}
                  onChange={(e) => setSlaUrgent(Number(e.target.value))}
                />
              </div>
              <div>
                <Label htmlFor="sla-h">SLA Alta (horas)</Label>
                <Input
                  id="sla-h"
                  type="number"
                  min="1"
                  disabled={!canEdit}
                  value={slaHigh}
                  onChange={(e) => setSlaHigh(Number(e.target.value))}
                />
              </div>
              <div>
                <Label htmlFor="sla-n">SLA Normal (horas)</Label>
                <Input
                  id="sla-n"
                  type="number"
                  min="1"
                  disabled={!canEdit}
                  value={slaNormal}
                  onChange={(e) => setSlaNormal(Number(e.target.value))}
                />
              </div>
            </div>

            {canEdit && (
              <>
                <div>
                  <Label htmlFor="set-reason" required>Motivo da Alteração</Label>
                  <Input
                    id="set-reason"
                    required
                    minLength={5}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Motivo operacional..."
                  />
                </div>
                <Button type="submit" isLoading={busy}>
                  Salvar Configurações
                </Button>
              </>
            )}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

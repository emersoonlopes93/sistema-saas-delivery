'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Globe,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Input,
  Label,
  LoadingState,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { formatCNPJ, formatCPF } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

interface TenantData {
  id: string;
  name: string;
  slug: string;
  document: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export default function CompanySettingsPage() {
  const { can, reload: reloadShell } = useMerchantAdmin();
  const canEdit = can(Permissions.TENANT_UPDATE);

  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [conflictError, setConflictError] = React.useState<string | null>(null);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(null);

  // Original snapshot for dirty checking and optimistic locking
  const [originalTenant, setOriginalTenant] = React.useState<TenantData | null>(null);

  // Form fields
  const [name, setName] = React.useState('');
  const [document, setDocument] = React.useState('');

  const loadData = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    setConflictError(null);
    try {
      const data = await apiClient<TenantData>('/tenants/current');
      setOriginalTenant(data);
      setName(data.name || '');
      setDocument(data.document || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar dados da empresa.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadData();
  }, [loadData]);

  // Format document as CNPJ or CPF on display
  const formattedDocument = React.useMemo(() => {
    const raw = document.replace(/\D/g, '');
    if (raw.length === 11) return formatCPF(raw);
    if (raw.length === 14) return formatCNPJ(raw);
    return document;
  }, [document]);

  // Dirty detection
  const isDirty = React.useMemo(() => {
    if (!originalTenant) return false;
    const origDoc = originalTenant.document || '';
    const currDoc = document.trim();
    return name.trim() !== originalTenant.name || currDoc !== origDoc;
  }, [originalTenant, name, document]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !isDirty || saving) return;

    if (name.trim().length < 2) {
      setError('O nome da empresa deve ter pelo menos 2 caracteres.');
      return;
    }

    setSaving(true);
    setError(null);
    setConflictError(null);
    setSuccessMessage(null);

    try {
      const updated = await apiClient<TenantData>('/tenants/current', {
        method: 'PATCH',
        body: JSON.stringify({
          name: name.trim(),
          document: document.trim() ? document.trim() : null,
          expectedUpdatedAt: originalTenant?.updated_at,
        }),
      });

      setOriginalTenant(updated);
      setName(updated.name);
      setDocument(updated.document || '');
      setSuccessMessage('Dados da empresa atualizados com sucesso!');
      await reloadShell();
    } catch (err: any) {
      if (err?.status === 409 || err?.message?.includes('outro operador') || err?.message?.includes('concorrência')) {
        setConflictError(
          'Conflito de concorrência: Os dados da empresa foram alterados por outro usuário ou sessão. Recarregue a página antes de salvar novamente.'
        );
      } else {
        setError(err instanceof Error ? err.message : 'Erro ao atualizar dados da empresa.');
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-7">
        <PageHeader
          eyebrow="Configurações"
          title="Dados da empresa"
          description="Gerencie os dados cadastrais da organização matriz."
        />
        <div className="flex h-64 items-center justify-center">
          <LoadingState message="Carregando dados da empresa..." />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-7">
      <div className="flex items-center gap-3">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Voltar para configurações
        </Link>
      </div>

      <PageHeader
        eyebrow="Configurações"
        title="Dados da empresa"
        description="Gerencie as informações cadastrais e comerciais globais da organização."
      />

      {/* Alerta de Modo Somente Leitura caso não seja Owner */}
      {!canEdit && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-amber-800 dark:text-amber-200">
          <ShieldAlert className="h-5 w-5 shrink-0" />
          <p className="text-sm">
            <strong>Modo somente leitura:</strong> Você possui privilégios de visualização. Apenas o proprietário (Owner) pode alterar dados cadastrais corporativos.
          </p>
        </div>
      )}

      {/* Alerta de Conflito de Concorrência */}
      {conflictError && (
        <div className="flex flex-col gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-rose-800 dark:text-rose-200">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-semibold">Conflito de Concorrência</p>
              <p className="mt-1">{conflictError}</p>
            </div>
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadData()}
              className="gap-1.5 border-rose-500/40 text-rose-800 hover:bg-rose-500/20 dark:text-rose-200"
            >
              <RefreshCw className="h-4 w-4" />
              Recarregar dados mais recentes
            </Button>
          </div>
        </div>
      )}

      {/* Alerta de Erro Geral */}
      {error && (
        <div className="flex items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-destructive">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <p className="text-sm">{error}</p>
        </div>
      )}

      {/* Alerta de Sucesso */}
      {successMessage && (
        <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-emerald-800 dark:text-emerald-200">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <p className="text-sm font-medium">{successMessage}</p>
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <Card className="border border-border/80">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <CardTitle className="text-lg">Informações Corporativas</CardTitle>
                <CardDescription>
                  Estes dados identificam a empresa matriz na plataforma e nos contratos.
                </CardDescription>
              </div>
              <Badge variant="outline" className="border-primary/40 bg-primary/5 text-primary">
                {originalTenant?.status === 'active' ? 'Empresa Ativa' : originalTenant?.status || 'Status'}
              </Badge>
            </div>
          </CardHeader>

          <CardContent className="space-y-6">
            {/* Linha 1: Nome e Slug */}
            <div className="grid gap-6 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="company-name" className="text-sm font-semibold">
                  Razão Social / Nome da Empresa <span className="text-primary">*</span>
                </Label>
                <Input
                  id="company-name"
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="Nome fantasia ou razão social da empresa"
                  required
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="company-slug" className="text-sm font-semibold">
                    Identificador (Slug)
                  </Label>
                  <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Lock className="h-3 w-3" /> Imutável
                  </span>
                </div>
                <Input
                  id="company-slug"
                  type="text"
                  value={originalTenant?.slug || ''}
                  readOnly
                  disabled
                  className="bg-muted/50 font-mono text-xs text-muted-foreground"
                />
              </div>
            </div>

            {/* Linha 2: CNPJ/CPF e Timezone */}
            <div className="grid gap-6 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="company-doc" className="text-sm font-semibold">
                  CNPJ ou CPF Matriz
                </Label>
                <Input
                  id="company-doc"
                  type="text"
                  value={document}
                  onChange={(e) => {
                    setDocument(e.target.value);
                    setSuccessMessage(null);
                  }}
                  disabled={!canEdit || saving}
                  placeholder="00.000.000/0001-00 ou apenas números"
                />
                {formattedDocument !== document && formattedDocument && (
                  <p className="text-[11px] text-muted-foreground">
                    Formatação sugerida: <span className="font-mono">{formattedDocument}</span>
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="company-tz" className="text-sm font-semibold">
                  Fuso Horário Operacional Padrão
                </Label>
                <div className="flex h-10 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 text-sm text-muted-foreground">
                  <Globe className="h-4 w-4 text-primary shrink-0" />
                  <span>America/Sao_Paulo (Horário de Brasília, GMT-3)</span>
                </div>
              </div>
            </div>

            {/* Linha 3: Metadados do Sistema (Somente leitura) */}
            <div className="rounded-xl border border-border/60 bg-muted/20 p-4 text-xs text-muted-foreground">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-muted-foreground" />
                  <span>
                    Criada em:{' '}
                    <strong className="text-foreground">
                      {originalTenant?.created_at
                        ? new Date(originalTenant.created_at).toLocaleString('pt-BR')
                        : '—'}
                    </strong>
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <RefreshCw className="h-4 w-4 text-muted-foreground" />
                  <span>
                    Última sincronização:{' '}
                    <strong className="text-foreground">
                      {originalTenant?.updated_at
                        ? new Date(originalTenant.updated_at).toLocaleString('pt-BR')
                        : '—'}
                    </strong>
                  </span>
                </div>
              </div>
            </div>
          </CardContent>

          {canEdit && (
            <CardFooter className="flex items-center justify-between border-t border-border/60 bg-muted/10 p-6">
              <span className="text-xs text-muted-foreground">
                {isDirty ? (
                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                    ● Modificações não salvas
                  </span>
                ) : (
                  'Todas as alterações estão salvas'
                )}
              </span>
              <Button
                type="submit"
                disabled={!isDirty || saving}
                className="gap-2"
              >
                {saving ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Salvando...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4" />
                    Salvar alterações
                  </>
                )}
              </Button>
            </CardFooter>
          )}
        </Card>
      </form>
    </div>
  );
}

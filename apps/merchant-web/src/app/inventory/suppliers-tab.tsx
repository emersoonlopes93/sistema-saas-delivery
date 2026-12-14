'use client';

import * as React from 'react';
import {
  Archive,
  Building2,
  Edit3,
  Eye,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  ModalForm,
} from '@saas/ui';
import type { SupplierSummary } from '@saas/contracts';
import { formatCurrencyBRL } from '@saas/utils';
import { apiClient } from '@/lib/api-client';

type SupplierDetailResponse = {
  supplier: SupplierSummary;
  recentPurchases: Array<{
    id: string;
    purchaseDate: string;
    documentRef: string | null;
    status: string;
    totalCostCents: number;
    confirmedAt: string | null;
    correctedAt: string | null;
  }>;
  suppliedIngredients: Array<{
    ingredientId: string;
    ingredientName: string;
    referenceUnit: string;
    lastPurchaseDate: string;
    lastEffectiveUnitCostCents: number;
    purchaseCount: number;
  }>;
  priceHistory: Array<{
    purchaseItemId: string;
    purchaseId: string;
    purchaseDate: string;
    documentRef: string | null;
    status: string;
    ingredientName: string;
    referenceUnit: string;
    presentationName: string | null;
    inputQuantity: number;
    inputUnit: string;
    allocatedTotalCostCents: number;
    effectiveUnitCostCents: number;
  }>;
};

export function SuppliersTab({
  tenantId,
  storeId,
  canManage,
  onChanged,
}: {
  tenantId: string;
  storeId: string;
  canManage: boolean;
  onChanged?: () => Promise<void>;
}) {
  const [items, setItems] = React.useState<SupplierSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<'active' | 'archived' | 'all'>('active');

  const [modalOpen, setModalOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<SupplierSummary | null>(null);
  const [saving, setSaving] = React.useState(false);

  const [tradeName, setTradeName] = React.useState('');
  const [legalName, setLegalName] = React.useState('');
  const [taxId, setTaxId] = React.useState('');
  const [category, setCategory] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [whatsapp, setWhatsapp] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [address, setAddress] = React.useState('');
  const [leadTimeDays, setLeadTimeDays] = React.useState('');
  const [paymentTerms, setPaymentTerms] = React.useState('');
  const [notes, setNotes] = React.useState('');

  const [detail, setDetail] = React.useState<SupplierDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);

  const scope = React.useMemo(() => ({ tenantId, storeId }), [tenantId, storeId]);

  const loadSuppliers = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<{ items: SupplierSummary[] }>('/inventory/suppliers', scope);
      setItems(res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar fornecedores.');
    } finally {
      setLoading(false);
    }
  }, [scope]);

  React.useEffect(() => {
    setDetail(null);
    setModalOpen(false);
    void loadSuppliers();
  }, [loadSuppliers]);

  function openNew() {
    setEditing(null);
    setTradeName('');
    setLegalName('');
    setTaxId('');
    setCategory('');
    setPhone('');
    setWhatsapp('');
    setEmail('');
    setAddress('');
    setLeadTimeDays('');
    setPaymentTerms('');
    setNotes('');
    setModalOpen(true);
  }

  function openEdit(sup: SupplierSummary) {
    setEditing(sup);
    setTradeName(sup.tradeName);
    setLegalName(sup.legalName ?? '');
    setTaxId(sup.taxId ?? '');
    setCategory(sup.category ?? '');
    setPhone(sup.phone ?? '');
    setWhatsapp(sup.whatsapp ?? '');
    setEmail(sup.email ?? '');
    setAddress(sup.address ?? '');
    setLeadTimeDays(sup.leadTimeDays != null ? String(sup.leadTimeDays) : '');
    setPaymentTerms(sup.paymentTerms ?? '');
    setNotes(sup.notes ?? '');
    setModalOpen(true);
  }

  async function saveSupplier(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const payload = {
        tradeName: tradeName.trim(),
        legalName: legalName.trim() || null,
        taxId: taxId.trim() || null,
        category: category.trim() || null,
        phone: phone.trim() || null,
        whatsapp: whatsapp.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        leadTimeDays: leadTimeDays.trim() ? Number(leadTimeDays.trim()) : null,
        paymentTerms: paymentTerms.trim() || null,
        notes: notes.trim() || null,
      };
      if (editing) {
        await apiClient(`/inventory/suppliers/${editing.id}`, {
          method: 'PATCH',
          ...scope,
          body: JSON.stringify(payload),
        });
        setFeedback('Fornecedor atualizado com sucesso.');
      } else {
        await apiClient('/inventory/suppliers', {
          method: 'POST',
          ...scope,
          body: JSON.stringify(payload),
        });
        setFeedback('Fornecedor cadastrado com sucesso.');
      }
      setModalOpen(false);
      await loadSuppliers();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar fornecedor.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleArchive(sup: SupplierSummary) {
    setError('');
    setFeedback('');
    try {
      await apiClient(`/inventory/suppliers/${sup.id}`, {
        method: 'PATCH',
        ...scope,
        body: JSON.stringify({ active: !sup.active }),
      });
      setFeedback(sup.active ? 'Fornecedor arquivado com histórico preservado.' : 'Fornecedor reativado.');
      await loadSuppliers();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar situação do fornecedor.');
    }
  }

  async function removeSupplier(sup: SupplierSummary) {
    setError('');
    setFeedback('');
    try {
      await apiClient(`/inventory/suppliers/${sup.id}`, {
        method: 'DELETE',
        ...scope,
      });
      setFeedback('Fornecedor excluído.');
      await loadSuppliers();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível excluir este fornecedor.');
    }
  }

  async function openDetail(sup: SupplierSummary) {
    setDetailLoading(true);
    setError('');
    try {
      const res = await apiClient<SupplierDetailResponse>(`/inventory/suppliers/${sup.id}`, scope);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao consultar histórico do fornecedor.');
    } finally {
      setDetailLoading(false);
    }
  }

  const filtered = items.filter((sup) => {
    if (statusFilter === 'active' && !sup.active) return false;
    if (statusFilter === 'archived' && sup.active) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      sup.tradeName.toLowerCase().includes(q) ||
      (sup.legalName?.toLowerCase().includes(q) ?? false) ||
      (sup.taxId?.toLowerCase().includes(q) ?? false) ||
      (sup.category?.toLowerCase().includes(q) ?? false)
    );
  });

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar fornecedor, CNPJ ou categoria..."
                className="w-64 pl-9"
              />
            </div>
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'active', label: 'Ativos' },
                  { id: 'archived', label: 'Arquivados' },
                  { id: 'all', label: 'Todos' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    statusFilter === f.id
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => void loadSuppliers()}>
              <RefreshCw className="mr-1.5 h-4 w-4" />
              Atualizar
            </Button>
            {canManage && (
              <Button variant="primary" data-testid="btn-new-supplier" onClick={openNew}>
                <Plus className="mr-1.5 h-4 w-4" />
                Novo fornecedor
              </Button>
            )}
          </div>
        </div>

        {loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Carregando fornecedores...</p>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="Nenhum fornecedor neste filtro"
            description="Cadastre fornecedores habituais da sua empresa ou registre compras avulsas na aba Compras."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                  <th className="py-3 pr-4">Fornecedor</th>
                  <th className="py-3 pr-4">Contato</th>
                  <th className="py-3 pr-4">Prazo / Condições</th>
                  <th className="py-3 pr-4">Compras na loja</th>
                  <th className="py-3 pr-4">Situação</th>
                  <th className="py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((sup) => (
                  <tr key={sup.id} className="border-b border-border/60">
                    <td className="py-3 pr-4">
                      <p className="font-semibold text-foreground">{sup.tradeName}</p>
                      <p className="text-xs text-muted-foreground">
                        {[sup.category, sup.taxId].filter(Boolean).join(' · ') || 'Sem categoria/documento'}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-xs text-muted-foreground">
                      {[sup.whatsapp || sup.phone, sup.email].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="py-3 pr-4 text-xs">
                      <p>{sup.leadTimeDays != null ? `${sup.leadTimeDays} dia(s)` : 'Prazo não informado'}</p>
                      <p className="text-muted-foreground">{sup.paymentTerms ?? '—'}</p>
                    </td>
                    <td className="py-3 pr-4 text-xs">
                      <p className="font-medium">
                        {sup.storePurchaseCount ?? 0} compra(s) ·{' '}
                        {formatCurrencyBRL((sup.storeTotalSpentCents ?? 0) / 100)}
                      </p>
                      <p className="text-muted-foreground">
                        {sup.storeLastPurchaseAt ? `Última em ${sup.storeLastPurchaseAt}` : 'Sem compras nesta loja'}
                      </p>
                    </td>
                    <td className="py-3 pr-4">
                      <Badge variant={sup.active ? 'success' : 'secondary'}>
                        {sup.active ? 'Ativo' : 'Arquivado'}
                      </Badge>
                    </td>
                    <td className="py-3 text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => void openDetail(sup)}>
                          <Eye className="mr-1 h-3.5 w-3.5" /> Histórico
                        </Button>
                        {canManage && (
                          <>
                            <Button size="sm" variant="secondary" onClick={() => openEdit(sup)}>
                              <Edit3 className="mr-1 h-3.5 w-3.5" /> Editar
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => void toggleArchive(sup)}>
                              <Archive className="mr-1 h-3.5 w-3.5" />
                              {sup.active ? 'Arquivar' : 'Reativar'}
                            </Button>
                            {(sup.storePurchaseCount ?? 0) === 0 && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => void removeSupplier(sup)}
                                title="Excluir apenas se nunca utilizado em nenhuma compra"
                              >
                                <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ModalForm
        open={modalOpen}
        onOpenChange={setModalOpen}
        title={editing ? 'Editar fornecedor' : 'Novo fornecedor'}
        description="Cadastro compartilhado da empresa com histórico isolado por loja."
        submitLabel={editing ? 'Salvar alterações' : 'Cadastrar fornecedor'}
        isLoading={saving}
        maxWidth="lg"
        onSubmit={saveSupplier}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium">Nome comercial *</label>
            <Input
              required
              data-testid="supplier-trade-name"
              placeholder="Ex.: Distribuidora Central"
              value={tradeName}
              onChange={(e) => setTradeName(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Razão social</label>
            <Input
              placeholder="Opcional"
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">CPF / CNPJ</label>
            <Input
              placeholder="Opcional"
              value={taxId}
              onChange={(e) => setTaxId(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Categoria</label>
            <Input
              placeholder="Ex.: Laticínios, Embalagens, Hortifruti"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Prazo habitual (dias)</label>
            <Input
              type="number"
              min={0}
              max={365}
              placeholder="Ex.: 2"
              value={leadTimeDays}
              onChange={(e) => setLeadTimeDays(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Telefone</label>
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">WhatsApp</label>
            <Input value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">E-mail</label>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Condições comerciais</label>
            <Input
              placeholder="Ex.: 28 dias no boleto / Pix na entrega"
              value={paymentTerms}
              onChange={(e) => setPaymentTerms(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium">Endereço</label>
            <Input value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium">Observações</label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
      </ModalForm>

      {(detail || detailLoading) && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-semibold">
                  {detail?.supplier.tradeName ?? 'Carregando fornecedor...'}
                </h3>
                <p className="text-xs text-muted-foreground">
                  Histórico operacional exclusivo da loja selecionada.
                </p>
              </div>
              <Button variant="secondary" onClick={() => setDetail(null)}>
                Fechar
              </Button>
            </div>

            {detail && (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-lg border border-border p-3">
                    <p className="text-xs text-muted-foreground">Compras confirmadas na loja</p>
                    <p className="mt-1 text-lg font-bold">{detail.supplier.storePurchaseCount ?? 0}</p>
                  </div>
                  <div className="rounded-lg border border-border p-3">
                    <p className="text-xs text-muted-foreground">Total acumulado na loja</p>
                    <p className="mt-1 text-lg font-bold">
                      {formatCurrencyBRL((detail.supplier.storeTotalSpentCents ?? 0) / 100)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-border p-3">
                    <p className="text-xs text-muted-foreground">Última compra</p>
                    <p className="mt-1 text-sm font-semibold">
                      {detail.supplier.storeLastPurchaseAt ?? 'Nenhuma'}
                    </p>
                  </div>
                </div>

                <div>
                  <h4 className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
                    Insumos fornecidos nesta loja
                  </h4>
                  {detail.suppliedIngredients.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Sem compras confirmadas nesta unidade.</p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {detail.suppliedIngredients.map((item) => (
                        <div key={item.ingredientId} className="rounded-lg border border-border px-3 py-2 text-xs">
                          <p className="font-semibold">{item.ingredientName}</p>
                          <p className="text-muted-foreground">
                            Último custo efetivo: {formatCurrencyBRL(item.lastEffectiveUnitCostCents / 100)} /{' '}
                            {item.referenceUnit === 'unit' ? 'un' : item.referenceUnit} ({item.lastPurchaseDate})
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h4 className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
                    Histórico de preços e compras recentes
                  </h4>
                  {detail.priceHistory.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Nenhum lançamento registrado.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-border text-muted-foreground">
                            <th className="py-2 pr-3">Data</th>
                            <th className="py-2 pr-3">Insumo</th>
                            <th className="py-2 pr-3">Embalagem / Qtd</th>
                            <th className="py-2 pr-3">Total alocado</th>
                            <th className="py-2 pr-3">Custo efetivo / ref.</th>
                            <th className="py-2">Situação</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.priceHistory.map((h) => (
                            <tr key={h.purchaseItemId} className="border-b border-border/50">
                              <td className="py-2 pr-3">{h.purchaseDate}</td>
                              <td className="py-2 pr-3 font-medium">{h.ingredientName}</td>
                              <td className="py-2 pr-3">
                                {h.presentationName
                                  ? `${h.inputQuantity}x ${h.presentationName}`
                                  : `${h.inputQuantity} ${h.inputUnit}`}
                              </td>
                              <td className="py-2 pr-3">{formatCurrencyBRL(h.allocatedTotalCostCents / 100)}</td>
                              <td className="py-2 pr-3 font-semibold">
                                {formatCurrencyBRL(h.effectiveUnitCostCents / 100)} /{' '}
                                {h.referenceUnit === 'unit' ? 'un' : h.referenceUnit}
                              </td>
                              <td className="py-2">
                                <Badge variant={h.status === 'confirmed' ? 'success' : 'outline'}>
                                  {h.status === 'confirmed' ? 'Confirmada' : 'Corrigida'}
                                </Badge>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

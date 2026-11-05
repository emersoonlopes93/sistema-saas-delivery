'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Button,
  Input,
  Label,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Badge,
  ModalForm,
  EmptyState,
  LoadingState,
  ErrorState,
} from '@saas/ui';
import { ThemeToggle } from '@/components/theme-provider';
import {
  Utensils,
  Store,
  Building2,
  Plus,
  ShoppingBag,
  LogOut,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { slugify } from '@saas/utils';
import { apiClient } from '@/lib/api-client';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import Link from 'next/link';

export default function DashboardPage() {
  const router = useRouter();

  // Context State
  const [tenantName, setTenantName] = React.useState<string>('');
  const [tenantId, setTenantId] = React.useState<string>('');
  const [currentStore, setCurrentStore] = React.useState<any>(null);
  const [stores, setStores] = React.useState<any[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // New Store Modal State (Rule 8.2: Modais como padrão!)
  const [isNewStoreModalOpen, setIsNewStoreModalOpen] = React.useState(false);
  const [newStoreName, setNewStoreName] = React.useState('');
  const [newStoreSlug, setNewStoreSlug] = React.useState('');
  const [newStorePhone, setNewStorePhone] = React.useState('');
  const [isSubmittingStore, setIsSubmittingStore] = React.useState(false);
  const [storeModalError, setStoreModalError] = React.useState<string | null>(null);

  // Load Context & Stores
  const loadDashboardData = React.useCallback(async () => {
    setIsLoading(true);
    setError(null);

    const storedTenantId = localStorage.getItem('saas_tenant_id');
    const storedTenantName = localStorage.getItem('saas_tenant_name') || 'Empresa';
    const storedStoreId = localStorage.getItem('saas_store_id');

    if (!storedTenantId) {
      router.push('/login');
      return;
    }

    setTenantId(storedTenantId);
    setTenantName(storedTenantName);

    try {
      // Busca as lojas do tenant atual
      const storeList: any = await apiClient('/stores', {
        tenantId: storedTenantId,
      });

      setStores(storeList || []);

      if (storeList && storeList.length > 0) {
        const active =
          storeList.find((s: any) => s.id === storedStoreId) || storeList[0];
        setCurrentStore(active);
        localStorage.setItem('saas_store_id', active.id);
        localStorage.setItem('saas_store_name', active.name);
      }
    } catch (err: any) {
      setError(err.message || 'Falha ao carregar dados da empresa');
    } finally {
      setIsLoading(false);
    }
  }, [router]);

  React.useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  const handleSelectStore = (store: any) => {
    setCurrentStore(store);
    localStorage.setItem('saas_store_id', store.id);
    localStorage.setItem('saas_store_name', store.name);
  };

  const handleCreateNewStore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStoreName.trim()) {
      setStoreModalError('Nome da loja é obrigatório');
      return;
    }

    setIsSubmittingStore(true);
    setStoreModalError(null);

    try {
      const payload = {
        name: newStoreName.trim(),
        slug: newStoreSlug.trim() || slugify(newStoreName),
        phone: newStorePhone.trim(),
      };

      const createdStore: any = await apiClient('/stores', {
        method: 'POST',
        tenantId,
        body: JSON.stringify(payload),
      });

      // Atualiza lista de lojas
      setStores((prev) => [...prev, createdStore]);
      setCurrentStore(createdStore);
      localStorage.setItem('saas_store_id', createdStore.id);
      localStorage.setItem('saas_store_name', createdStore.name);

      // Limpa e fecha modal
      setNewStoreName('');
      setNewStoreSlug('');
      setNewStorePhone('');
      setIsNewStoreModalOpen(false);
    } catch (err: any) {
      setStoreModalError(err.message || 'Erro ao cadastrar loja');
    } finally {
      setIsSubmittingStore(false);
    }
  };

  const handleLogout = async () => {
    await getSupabaseBrowserClient()?.auth.signOut();
    localStorage.clear();
    router.push('/login');
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <LoadingState message="Carregando painel do restaurante..." />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-background">
        <ErrorState
          title="Erro de Carregamento"
          message={error}
          onRetry={loadDashboardData}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      {/* Top Navigation Bar */}
      <header className="border-b border-border bg-card/70 backdrop-blur sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="h-10 w-10 rounded-xl bg-primary flex items-center justify-center text-primary-foreground shadow-md shadow-primary/25">
              <Utensils className="h-5 w-5" />
            </div>

            {/* Tenant and Store Context Selector */}
            <div className="flex items-center gap-2">
              <div className="flex flex-col">
                <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                  <Building2 className="h-3 w-3" />
                  {tenantName}
                </span>
                <span className="text-sm font-bold text-foreground flex items-center gap-1.5">
                  <Store className="h-4 w-4 text-primary" />
                  {currentStore?.name || 'Selecione uma loja'}
                </span>
              </div>

              {/* Store Switcher Dropdown */}
              {stores.length > 1 && (
                <select
                  value={currentStore?.id || ''}
                  onChange={(e) => {
                    const selected = stores.find((s) => s.id === e.target.value);
                    if (selected) handleSelectStore(selected);
                  }}
                  className="ml-2 text-xs rounded-md border border-input bg-background px-2 py-1 text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link href="/catalog" className="text-sm font-medium text-primary hover:underline">Catálogo</Link>
            {/* Modal Trigger for New Store */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsNewStoreModalOpen(true)}
              className="gap-1.5"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">Nova Loja</span>
            </Button>

            <ThemeToggle />

            <Button
              variant="ghost"
              size="sm"
              onClick={handleLogout}
              className="text-muted-foreground hover:text-destructive gap-1.5"
              title="Sair do sistema"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sair</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Unit Status Banner */}
        <div className="rounded-2xl border border-border bg-card p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-foreground">
                {currentStore?.name || 'Unidade Operacional'}
              </h1>
              <Badge variant="success" className="gap-1">
                <CheckCircle2 className="h-3 w-3" />
                Operação Ativa
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Slug da loja: <code className="text-xs bg-muted px-1.5 py-0.5 rounded font-mono">{currentStore?.slug}</code> &bull; Telefone: {currentStore?.phone || 'Não informado'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Fase 00: Fundação Concluída</span>
          </div>
        </div>

        {/* Os módulos comerciais ainda não foram implementados. */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Painel Operacional de Pedidos</CardTitle>
              <CardDescription>
                Acompanhamento em tempo real do fluxo Kanban de pedidos recebidos via Cardápio Digital ou PDV.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <EmptyState
                icon={ShoppingBag}
                title="Nenhum pedido em andamento"
                description="O painel de pedidos será disponibilizado quando o módulo comercial for implementado."
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Unidades da Empresa</CardTitle>
              <CardDescription>
                Lojas cadastradas para o tenant <span className="font-semibold text-foreground">{tenantName}</span>.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {stores.map((s) => (
                <div
                  key={s.id}
                  onClick={() => handleSelectStore(s)}
                  className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between ${
                    currentStore?.id === s.id
                      ? 'border-primary bg-primary/5 text-primary'
                      : 'border-border hover:bg-muted/50'
                  }`}
                >
                  <div className="space-y-0.5">
                    <p className="text-sm font-bold text-foreground">{s.name}</p>
                    <p className="text-xs text-muted-foreground font-mono">{s.slug}</p>
                  </div>
                  {currentStore?.id === s.id && (
                    <Badge variant="default" className="text-[10px]">
                      Ativa
                    </Badge>
                  )}
                </div>
              ))}

              <Button
                variant="outline"
                className="w-full mt-2 gap-2"
                onClick={() => setIsNewStoreModalOpen(true)}
              >
                <Plus className="h-4 w-4" />
                Cadastrar Outra Loja
              </Button>
            </CardContent>
          </Card>
        </div>
      </main>

      {/* =========================================================================
          REGRA FUNDAMENTAL: MODAL DE CADASTRO DE LOJA (SEM RECARREGAR A PÁGINA)
          ========================================================================= */}
      <ModalForm
        open={isNewStoreModalOpen}
        onOpenChange={setIsNewStoreModalOpen}
        title="Cadastrar Nova Unidade / Loja"
        description="Adicione uma nova filial ou unidade operacional para a sua empresa."
        submitLabel="Criar Loja"
        cancelLabel="Cancelar"
        isLoading={isSubmittingStore}
        onSubmit={handleCreateNewStore}
      >
        {storeModalError && (
          <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive text-sm flex items-start gap-2">
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>{storeModalError}</span>
          </div>
        )}

        <div>
          <Label htmlFor="modalStoreName" required>
            Nome da Loja / Filial
          </Label>
          <Input
            id="modalStoreName"
            required
            placeholder="Ex: Unidade Shopping"
            value={newStoreName}
            onChange={(e) => {
              setNewStoreName(e.target.value);
              setNewStoreSlug(slugify(e.target.value));
            }}
            disabled={isSubmittingStore}
          />
        </div>

        <div>
          <Label htmlFor="modalStoreSlug" required>
            Identificador Único (Slug)
          </Label>
          <Input
            id="modalStoreSlug"
            required
            placeholder="unidade-shopping"
            value={newStoreSlug}
            onChange={(e) => setNewStoreSlug(slugify(e.target.value))}
            disabled={isSubmittingStore}
          />
        </div>

        <div>
          <Label htmlFor="modalStorePhone" required>
            Telefone / WhatsApp da Loja
          </Label>
          <Input
            id="modalStorePhone"
            required
            placeholder="(11) 97777-6666"
            value={newStorePhone}
            onChange={(e) => setNewStorePhone(e.target.value)}
            disabled={isSubmittingStore}
          />
        </div>
      </ModalForm>
    </div>
  );
}

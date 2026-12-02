'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Monitor,
  Palette,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Label,
  LoadingState,
  cn,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import {
  BRANDING_ASSET_SLOTS,
  DEFAULT_STORE_BRANDING_COLORS,
  type BrandingAssetSlot,
  type StorePublicIdentityResponse,
} from '@saas/contracts';
import { generateQrCodeDataUrl, generateQrCodeSvg } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

type BrandingApiResponse = StorePublicIdentityResponse & { updatedAt: string | null };

const SLOT_META: Record<
  BrandingAssetSlot,
  {
    title: string;
    hint: string;
    accept: string;
    urlKey: 'logoUrl' | 'coverUrl' | 'appIconUrl' | 'shareImageUrl';
    aspectClass: string;
  }
> = {
  logo: {
    title: 'Logotipo da loja',
    hint: 'PNG, JPEG ou WebP (mín. 96×96 px, até 2 MB). Exibido no cabeçalho e rodapé do cardápio.',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'logoUrl',
    aspectClass: 'h-24 w-24 rounded-2xl',
  },
  cover: {
    title: 'Imagem de capa (banner)',
    hint: 'PNG, JPEG ou WebP (mín. 480×160 px, ideal 1200×400 px, até 5 MB).',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'coverUrl',
    aspectClass: 'h-28 w-full rounded-xl',
  },
  app_icon: {
    title: 'Ícone do aplicativo (PWA)',
    hint: 'Imagem quadrada 1:1 (mín. 192×192 px, ideal 512×512 px, até 2 MB). Usado na tela inicial do celular.',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'appIconUrl',
    aspectClass: 'h-24 w-24 rounded-2xl',
  },
  share_image: {
    title: 'Imagem de compartilhamento (WhatsApp / OG)',
    hint: 'PNG, JPEG ou WebP (mín. 300×200 px, ideal 1200×630 px, até 5 MB). Prévia ao compartilhar o link.',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'shareImageUrl',
    aspectClass: 'h-28 w-full rounded-xl',
  },
};

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  if (!/^#[0-9a-fA-F]{6}$/.test(hexA) || !/^#[0-9a-fA-F]{6}$/.test(hexB)) return 21;
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export default function StoreBrandingPage() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canView = can(Permissions.STORE_VIEW);
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);

  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [uploadingSlot, setUploadingSlot] = React.useState<BrandingAssetSlot | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);

  const [data, setData] = React.useState<BrandingApiResponse | null>(null);
  const [displayName, setDisplayName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [primaryColor, setPrimaryColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.primaryColor);
  const [accentColor, setAccentColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.accentColor);
  const [backgroundColor, setBackgroundColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.backgroundColor);
  const [surfaceColor, setSurfaceColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.surfaceColor);
  const [textColor, setTextColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.textColor);

  const [previewMode, setPreviewMode] = React.useState<'mobile' | 'desktop'>('mobile');
  const [copiedLink, setCopiedLink] = React.useState(false);
  const [qrSvg, setQrSvg] = React.useState<string>('');
  const [qrPngUrl, setQrPngUrl] = React.useState<string>('');

  const hydrate = React.useCallback((payload: BrandingApiResponse) => {
    setData(payload);
    setDisplayName(payload.branding.hasCustomBranding ? payload.branding.displayName : payload.store.name);
    setDescription(payload.branding.description ?? '');
    setPrimaryColor(payload.branding.primaryColor);
    setAccentColor(payload.branding.accentColor);
    setBackgroundColor(payload.branding.backgroundColor);
    setSurfaceColor(payload.branding.surfaceColor);
    setTextColor(payload.branding.textColor);
  }, []);

  const loadBranding = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient<BrandingApiResponse>(`/stores/${storeId}/branding`, {
        tenantId,
        storeId,
      });
      hydrate(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar a identidade visual.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView, hydrate]);

  React.useEffect(() => {
    void loadBranding();
  }, [loadBranding]);

  const storefrontUrl = React.useMemo(() => {
    if (!data) return '';
    const base =
      process.env.NEXT_PUBLIC_STOREFRONT_URL ||
      (typeof window !== 'undefined' ? window.location.origin.replace(':3000', ':3002') : 'http://localhost:3002');
    return `${base.replace(/\/$/, '')}/menu/${encodeURIComponent(data.store.tenantSlug)}/${encodeURIComponent(data.store.slug)}`;
  }, [data]);

  React.useEffect(() => {
    if (!storefrontUrl) return;
    let active = true;
    Promise.all([
      generateQrCodeSvg(storefrontUrl, { width: 220, darkColor: '#171411', lightColor: '#ffffff' }),
      generateQrCodeDataUrl(storefrontUrl, { width: 512, darkColor: '#171411', lightColor: '#ffffff' }),
    ])
      .then(([svg, png]) => {
        if (!active) return;
        setQrSvg(svg);
        setQrPngUrl(png);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [storefrontUrl]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!tenantId || !storeId || !canManage) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiClient<BrandingApiResponse>(`/stores/${storeId}/branding`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({
          displayName: displayName.trim() || null,
          description: description.trim() || null,
          primaryColor,
          accentColor,
          backgroundColor,
          surfaceColor,
          textColor,
          expectedUpdatedAt: data?.updatedAt ?? null,
        }),
      });
      hydrate(res);
      setSuccess('Identidade visual salva e publicada no cardápio.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar a identidade visual.');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadAsset = async (slot: BrandingAssetSlot, file: File | null) => {
    if (!file || !tenantId || !storeId || !canManage) return;
    setUploadingSlot(slot);
    setError(null);
    setSuccess(null);
    try {
      const form = new FormData();
      form.append('image', file);
      const res = await apiClient<BrandingApiResponse>(`/stores/${storeId}/branding/assets/${slot}`, {
        method: 'POST',
        tenantId,
        storeId,
        body: form,
      });
      hydrate(res);
      setSuccess(`${SLOT_META[slot].title} atualizado com sucesso.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao enviar imagem.');
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleRemoveAsset = async (slot: BrandingAssetSlot) => {
    if (!tenantId || !storeId || !canManage) return;
    setUploadingSlot(slot);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiClient<BrandingApiResponse>(`/stores/${storeId}/branding/assets/${slot}`, {
        method: 'DELETE',
        tenantId,
        storeId,
      });
      hydrate(res);
      setSuccess(`${SLOT_META[slot].title} removido.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível remover a imagem.');
    } finally {
      setUploadingSlot(null);
    }
  };

  const resetDefaults = () => {
    setPrimaryColor(DEFAULT_STORE_BRANDING_COLORS.primaryColor);
    setAccentColor(DEFAULT_STORE_BRANDING_COLORS.accentColor);
    setBackgroundColor(DEFAULT_STORE_BRANDING_COLORS.backgroundColor);
    setSurfaceColor(DEFAULT_STORE_BRANDING_COLORS.surfaceColor);
    setTextColor(DEFAULT_STORE_BRANDING_COLORS.textColor);
  };

  const copyLink = async () => {
    if (!storefrontUrl) return;
    await navigator.clipboard?.writeText(storefrontUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const downloadQrSvg = () => {
    if (!qrSvg || !data) return;
    const blob = new Blob([qrSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `qrcode-${data.store.slug}.svg`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const textSurfaceContrast = contrastRatio(textColor, surfaceColor);
  const lowContrast = textSurfaceContrast < 4.5;

  if (!canView) {
    return (
      <EmptyState
        title="Acesso restrito"
        description="Você não possui permissão para visualizar a identidade visual desta loja."
        icon={Palette}
      />
    );
  }

  if (loading) {
    return <LoadingState message="Carregando identidade visual da loja..." />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Voltar para configurações
        </Link>
        {storefrontUrl && (
          <a
            href={storefrontUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Abrir cardápio público
          </a>
        )}
      </div>

      <PageHeader
        eyebrow="White-label & Cardápio"
        title="Identidade visual, PWA e QR Code"
        description="Personalize a marca, cores, capa, ícone de instalação e links de compartilhamento da unidade ativa."
      />

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,0.85fr)]">
        {/* Coluna de edição */}
        <div className="space-y-6">
          <form onSubmit={handleSave}>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Sparkles className="h-4 w-4 text-primary" />
                  Identidade comercial e paleta de cores
                </CardTitle>
                <CardDescription>
                  Defina como sua loja aparece no cardápio digital, título da aba, links compartilhados e PWA.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="space-y-2">
                  <Label htmlFor="branding-display-name">Nome comercial exibido</Label>
                  <Input
                    id="branding-display-name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    maxLength={80}
                    disabled={!canManage || saving}
                    placeholder={data?.store.name || 'Ex.: Burguer Artesanal'}
                  />
                  <p className="text-xs text-muted-foreground">
                    Se vazio, utiliza o nome da unidade ({data?.store.name}).
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="branding-description">Descrição curta / slogan</Label>
                  <textarea
                    id="branding-description"
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    maxLength={400}
                    disabled={!canManage || saving}
                    placeholder="Ex.: Hambúrgueres artesanais na brasa, entrega rápida e ingredientes selecionados."
                    className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                  />
                  <p className="text-right text-[11px] text-muted-foreground">{description.length}/400</p>
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label>Cores da vitrine</Label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={resetDefaults}
                      disabled={!canManage || saving}
                    >
                      <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                      Restaurar padrão
                    </Button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {(
                      [
                        ['Cor primária', primaryColor, setPrimaryColor, 'primary-color'],
                        ['Cor de destaque', accentColor, setAccentColor, 'accent-color'],
                        ['Fundo da página', backgroundColor, setBackgroundColor, 'bg-color'],
                        ['Cartões / superfície', surfaceColor, setSurfaceColor, 'surface-color'],
                        ['Texto principal', textColor, setTextColor, 'text-color'],
                      ] as const
                    ).map(([label, value, setter, id]) => (
                      <div key={id} className="rounded-xl border border-border bg-muted/20 p-2.5">
                        <Label htmlFor={id} className="text-xs text-muted-foreground">
                          {label}
                        </Label>
                        <div className="mt-1.5 flex items-center gap-2">
                          <input
                            id={id}
                            type="color"
                            value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000'}
                            onChange={(e) => setter(e.target.value.toLowerCase())}
                            disabled={!canManage || saving}
                            className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent p-0.5"
                          />
                          <Input
                            aria-label={`${label} hexadecimal`}
                            value={value}
                            onChange={(e) => setter(e.target.value)}
                            maxLength={7}
                            disabled={!canManage || saving}
                            className="h-8 font-mono text-xs uppercase"
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  {lowContrast && (
                    <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                      Contraste baixo detectado entre Texto ({textColor}) e Superfície ({surfaceColor}) — razão{' '}
                      {textSurfaceContrast.toFixed(1)}:1 (recomendado ≥ 4.5:1 para acessibilidade).
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
                  <Button type="button" variant="outline" onClick={() => void loadBranding()} disabled={saving}>
                    <RefreshCw className="mr-1.5 h-4 w-4" />
                    Recarregar
                  </Button>
                  <Button type="submit" disabled={!canManage || saving}>
                    <Save className="mr-1.5 h-4 w-4" />
                    {saving ? 'Salvando...' : 'Salvar identidade'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </form>

          {/* Imagens de marca */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ImageIcon className="h-4 w-4 text-primary" />
                Imagens e ícones publicados
              </CardTitle>
              <CardDescription>
                Apenas imagens de marca validadas (PNG, JPEG, WebP) ficam públicas para o cardápio e PWA.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              {BRANDING_ASSET_SLOTS.map((slot) => {
                const meta = SLOT_META[slot];
                const currentUrl = data?.branding[meta.urlKey] ?? null;
                const busy = uploadingSlot === slot;
                return (
                  <div
                    key={slot}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold">{meta.title}</h3>
                        {currentUrl ? (
                          <Badge variant="outline" className="text-[10px] text-emerald-600">
                            Publicado
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px]">
                            Padrão
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">{meta.hint}</p>
                      <div
                        className={cn(
                          'flex items-center justify-center overflow-hidden border border-dashed border-border bg-muted/30',
                          meta.aspectClass,
                        )}
                      >
                        {currentUrl ? (
                          <img
                            src={currentUrl}
                            alt={meta.title}
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <span className="px-2 text-center text-[11px] text-muted-foreground">
                            Sem imagem enviada
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        className={cn(
                          'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted',
                          (!canManage || busy) && 'pointer-events-none opacity-50',
                        )}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        {busy ? 'Enviando...' : currentUrl ? 'Trocar' : 'Enviar'}
                        <input
                          type="file"
                          accept={meta.accept}
                          className="sr-only"
                          disabled={!canManage || busy}
                          onChange={(e) => {
                            const file = e.target.files?.[0] ?? null;
                            e.currentTarget.value = '';
                            void handleUploadAsset(slot, file);
                          }}
                        />
                      </label>
                      {currentUrl && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={!canManage || busy}
                          onClick={() => void handleRemoveAsset(slot)}
                        >
                          <Trash2 className="mr-1 h-3.5 w-3.5 text-destructive" />
                          Remover
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>

        {/* Coluna de pré-visualização responsiva e QR Code */}
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Pré-visualização responsiva</CardTitle>
                  <CardDescription>Simulação ao vivo da identidade aplicada ao storefront.</CardDescription>
                </div>
                <div className="inline-flex rounded-lg border border-border p-0.5">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('mobile')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium',
                      previewMode === 'mobile' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
                    )}
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    Mobile
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('desktop')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium',
                      previewMode === 'desktop' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
                    )}
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    Desktop
                  </button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div
                data-testid="branding-live-preview"
                className={cn(
                  'mx-auto overflow-hidden rounded-2xl border border-border shadow-sm transition-all',
                  previewMode === 'mobile' ? 'max-w-[340px]' : 'w-full',
                )}
                style={{ backgroundColor, color: textColor }}
              >
                <div
                  className="relative h-28 w-full overflow-hidden"
                  style={{
                    backgroundColor: accentColor,
                    backgroundImage: data?.branding.coverUrl ? `url(${data.branding.coverUrl})` : undefined,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                  }}
                >
                  <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/15 to-transparent" />
                  <span
                    className="absolute right-3 top-3 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white"
                    style={{ backgroundColor: accentColor }}
                  >
                    Aberto agora
                  </span>
                </div>
                <div className="px-4 pb-4">
                  <div className="-mt-7 mb-2.5 flex items-end gap-3">
                    <div
                      className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border-2 border-white shadow-md"
                      style={{ backgroundColor: surfaceColor }}
                    >
                      {data?.branding.logoUrl ? (
                        <img src={data.branding.logoUrl} alt="Logo" className="h-full w-full object-contain" />
                      ) : (
                        <span className="text-lg font-bold" style={{ color: primaryColor }}>
                          {(displayName || data?.store.name || 'P').slice(0, 2).toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 pb-0.5">
                      <p className="truncate text-base font-bold leading-tight">
                        {displayName || data?.store.name}
                      </p>
                      <p className="truncate text-[11px] opacity-75">{data?.store.businessName}</p>
                    </div>
                  </div>
                  <p className="line-clamp-2 text-xs opacity-80">
                    {description || 'Descrição comercial do seu estabelecimento aparece aqui para os clientes.'}
                  </p>
                  <div className="mt-3 flex gap-1.5 overflow-hidden">
                    <span
                      className="rounded-full px-3 py-1 text-[11px] font-semibold text-white"
                      style={{ backgroundColor: primaryColor }}
                    >
                      Destaques
                    </span>
                    <span
                      className="rounded-full border px-3 py-1 text-[11px] font-medium"
                      style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.1)' }}
                    >
                      Lanches
                    </span>
                    <span
                      className="rounded-full border px-3 py-1 text-[11px] font-medium"
                      style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.1)' }}
                    >
                      Bebidas
                    </span>
                  </div>
                  <div
                    className="mt-3 flex items-center justify-between rounded-xl border p-3"
                    style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.08)' }}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold">Combo Especial da Casa</p>
                      <p className="text-[11px] opacity-70">Pão brioche, blend 180g e fritas</p>
                      <p className="mt-1 text-xs font-extrabold" style={{ color: primaryColor }}>
                        R$ 34,90
                      </p>
                    </div>
                    <span
                      className="shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-white"
                      style={{ backgroundColor: primaryColor }}
                    >
                      Adicionar
                    </span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Link público & QR Code */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <QrCode className="h-4 w-4 text-primary" />
                Link público e QR Code do cardápio
              </CardTitle>
              <CardDescription>
                Compartilhe no WhatsApp, redes sociais ou imprima para balcão e mesas.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center gap-2">
                <Input readOnly value={storefrontUrl} aria-label="URL pública do cardápio" className="text-xs font-mono" />
                <Button type="button" variant="outline" size="sm" onClick={() => void copyLink()}>
                  {copiedLink ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                </Button>
              </div>

              <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-white p-4 text-center">
                {qrSvg ? (
                  <div
                    data-testid="merchant-storefront-qr"
                    className="h-44 w-44"
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                ) : (
                  <div className="grid h-44 w-44 place-items-center text-xs text-muted-foreground">
                    Gerando QR Code...
                  </div>
                )}
                <p className="text-xs text-slate-600">
                  Aponte a câmera para abrir <strong>{displayName || data?.store.name}</strong>
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={downloadQrSvg} disabled={!qrSvg}>
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                    Baixar SVG
                  </Button>
                  {qrPngUrl && (
                    <a
                      href={qrPngUrl}
                      download={`qrcode-${data?.store.slug || 'cardapio'}.png`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Baixar PNG
                    </a>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

'use client';

import * as React from 'react';
import Link from 'next/link';
import { BrandingContextGuard, type AsyncOpToken } from '@saas/utils';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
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
  StorefrontCover,
  cn,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import {
  buildPublicMenuUrl,
  DEFAULT_STORE_BRANDING_COLORS,
  resolveStorefrontPresentation,
  type BrandingAssetSlot,
  type StorePublicIdentityResponse,
} from '@saas/contracts';
import { generateQrCodeDataUrl, generateQrCodeSvg } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { StorePublicLinkCard } from '@/components/settings/store-public-link-card';
import { apiClient } from '@/lib/api-client';
import { useMerchantFetch } from '@/components/merchant-query-provider';
import {
  precheckBrandingImageClient,
  resizeAndCompressBrandingImage,
} from '@/lib/branding-image-client';

type BrandingApiResponse = StorePublicIdentityResponse & { updatedAt: string | null };
type PreviewStoreSettings = {
  storefrontPresentation?: unknown;
  minOrderAmount?: number;
  defaultPrepTimeMinutes?: number;
};

const PRIMARY_SLOTS: BrandingAssetSlot[] = ['logo', 'cover'];
const ADVANCED_SLOTS: BrandingAssetSlot[] = ['app_icon', 'share_image'];

const SLOT_META: Record<
  BrandingAssetSlot,
  {
    title: string;
    hint: string;
    accept: string;
    urlKey: 'logoUrl' | 'coverUrl' | 'appIconUrl' | 'shareImageUrl';
    aspectClass: string;
    optional?: boolean;
  }
> = {
  logo: {
    title: 'Logotipo principal',
    hint: 'PNG, JPEG ou WebP (mín. 96×96 px, até 2 MB). Usado no cardápio, ícones PWA e compartilhamento por padrão.',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'logoUrl',
    aspectClass: 'h-24 w-24 rounded-2xl',
  },
  cover: {
    title: 'Imagem de capa (banner opcional)',
    hint: 'PNG, JPEG ou WebP (mín. 480×160 px, ideal 1200×400 px, até 5 MB). A capa preenche a largura e mantém a proporção; imagens muito altas são recortadas ao centro.',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'coverUrl',
    aspectClass: 'h-28 w-full rounded-xl',
    optional: true,
  },
  app_icon: {
    title: 'Ícone do aplicativo (PWA)',
    hint: 'Opcional. Imagem quadrada 1:1 (mín. 192×192 px, até 2 MB). Se vazio, deriva automaticamente do logotipo principal.',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'appIconUrl',
    aspectClass: 'h-24 w-24 rounded-2xl',
    optional: true,
  },
  share_image: {
    title: 'Imagem de compartilhamento (WhatsApp / OG)',
    hint: 'Opcional. PNG, JPEG ou WebP (mín. 300×200 px, ideal 1200×630 px, até 5 MB). Se vazio, usa capa ou logotipo.',
    accept: 'image/png,image/jpeg,image/webp',
    urlKey: 'shareImageUrl',
    aspectClass: 'h-28 w-full rounded-xl',
    optional: true,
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

function buildOfficialStorefrontUrl(
  tenantSlug: string,
  storeSlug: string,
  publicSlug?: string | null,
): { url: string; origin: string; error: string | null } {
  const rawBase =
    process.env.NEXT_PUBLIC_STOREFRONT_URL ||
    (typeof window !== 'undefined' ? window.location.origin.replace(':3000', ':3002') : 'http://localhost:3002');
  try {
    const parsed = new URL(rawBase);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Protocolo inválido para URL do cardápio.');
    }
    const cleanBase = parsed.origin + parsed.pathname.replace(/\/$/, '');
    return {
      url: buildPublicMenuUrl(cleanBase, { tenantSlug, storeSlug, publicSlug }),
      origin: cleanBase,
      error: null,
    };
  } catch {
    const fallback = typeof window !== 'undefined' ? window.location.origin.replace(':3000', ':3002') : 'http://localhost:3002';
    return {
      url: buildPublicMenuUrl(fallback, { tenantSlug, storeSlug, publicSlug }),
      origin: fallback,
      error: 'URL pública configurada inválida; utilizando fallback local seguro.',
    };
  }
}

export default function StoreBrandingPage() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canView = can(Permissions.STORE_VIEW);
  const canManage = can(Permissions.STORE_SETTINGS_MANAGE);

  const contextGuardRef = React.useRef(new BrandingContextGuard());
  const requestSeqRef = React.useRef(0);

  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [uploadingSlot, setUploadingSlot] = React.useState<BrandingAssetSlot | null>(null);
  const [uploadStage, setUploadStage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);
  const [slotErrors, setSlotErrors] = React.useState<Partial<Record<BrandingAssetSlot, string>>>({});
  const [localPreviews, setLocalPreviews] = React.useState<Partial<Record<BrandingAssetSlot, string>>>({});
  const [pendingResize, setPendingResize] = React.useState<{
    slot: BrandingAssetSlot;
    file: File;
    reason: string;
  } | null>(null);

  const [data, setData] = React.useState<BrandingApiResponse | null>(null);
  const [previewSettings, setPreviewSettings] = React.useState<PreviewStoreSettings | null>(null);
  const [displayName, setDisplayName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [primaryColor, setPrimaryColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.primaryColor);
  const [accentColor, setAccentColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.accentColor);
  const [backgroundColor, setBackgroundColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.backgroundColor);
  const [surfaceColor, setSurfaceColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.surfaceColor);
  const [textColor, setTextColor] = React.useState<string>(DEFAULT_STORE_BRANDING_COLORS.textColor);

  const [showAdvanced, setShowAdvanced] = React.useState(false);
  const [previewMode, setPreviewMode] = React.useState<'mobile' | 'desktop'>('mobile');
  const [copiedLink, setCopiedLink] = React.useState(false);
  const [qrSvg, setQrSvg] = React.useState<string>('');
  const [qrPngUrl, setQrPngUrl] = React.useState<string>('');
  const [qrError, setQrError] = React.useState<string | null>(null);

  const clearLocalPreview = React.useCallback((slot: BrandingAssetSlot) => {
    setLocalPreviews((prev) => {
      const existing = prev[slot];
      if (existing) URL.revokeObjectURL(existing);
      if (!existing) return prev;
      const next = { ...prev };
      delete next[slot];
      return next;
    });
  }, []);

  React.useEffect(() => {
    contextGuardRef.current.switchContext(tenantId, storeId);
    requestSeqRef.current += 1;
    setSaving(false);
    setUploadingSlot(null);
    setUploadStage(null);
    setData(null);
    setPreviewSettings(null);
    setQrSvg('');
    setQrPngUrl('');
    setQrError(null);
    setSlotErrors({});
    setPendingResize(null);
    setError(null);
    setSuccess(null);
    setLocalPreviews((prev) => {
      for (const url of Object.values(prev)) {
        if (url) URL.revokeObjectURL(url);
      }
      return {};
    });
  }, [tenantId, storeId]);

  const applyIdentity = React.useCallback(
    (payload: BrandingApiResponse, opts?: { preserveDraftFields?: boolean }) => {
      setData(payload);
      if (opts?.preserveDraftFields) return;
      setDisplayName(payload.branding.hasCustomBranding ? payload.branding.displayName : payload.store.name);
      setDescription(payload.branding.description ?? '');
      setPrimaryColor(payload.branding.primaryColor);
      setAccentColor(payload.branding.accentColor);
      setBackgroundColor(payload.branding.backgroundColor);
      setSurfaceColor(payload.branding.surfaceColor);
      setTextColor(payload.branding.textColor);
    },
    [],
  );

  const fetchQuery = useMerchantFetch();
  const loadBranding = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    const op = contextGuardRef.current.beginOperation(tenantId, storeId);
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [res, store] = await Promise.all([
        fetchQuery<BrandingApiResponse>(`/stores/${storeId}/branding`, { tenantId, storeId }),
        // The branding response contains the assets, not the store's presentation settings.
        fetchQuery<{ settings?: PreviewStoreSettings }>(`/stores/${storeId}`, { tenantId, storeId }).catch(() => null),
      ]);
      if (!contextGuardRef.current.isContextActive(op.epoch, op.ctxKey) || requestSeqRef.current !== seq) return;
      setPreviewSettings(store?.settings ?? null);
      applyIdentity(res, { preserveDraftFields: false });
    } catch (err) {
      if (!contextGuardRef.current.isContextActive(op.epoch, op.ctxKey)) return;
      setError(err instanceof Error ? err.message : 'Não foi possível carregar a identidade visual.');
    } finally {
      if (contextGuardRef.current.isContextActive(op.epoch, op.ctxKey)) {
        setLoading(false);
      }
    }
  }, [tenantId, storeId, canView, applyIdentity, fetchQuery]);

  React.useEffect(() => {
    void loadBranding();
  }, [loadBranding]);

  const storefrontUrlInfo = React.useMemo(() => {
    if (!data) return { url: '', origin: '', error: null as string | null };
    return buildOfficialStorefrontUrl(
      data.store.tenantSlug,
      data.store.slug,
      data.store.publicSlug ?? null,
    );
  }, [data]);
  const storefrontUrl = storefrontUrlInfo.url;

  React.useEffect(() => {
    setQrSvg('');
    setQrPngUrl('');
    setQrError(storefrontUrlInfo.error);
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
      .catch((err) => {
        if (!active) return;
        setQrSvg('');
        setQrPngUrl('');
        setQrError(err instanceof Error ? err.message : 'Não foi possível gerar o QR Code do cardápio.');
      });
    return () => {
      active = false;
    };
  }, [storefrontUrl, storefrontUrlInfo.error]);

  const hasUnsavedChanges = React.useMemo(() => {
    if (!data) return false;
    const savedName = data.branding.hasCustomBranding ? data.branding.displayName : data.store.name;
    const savedDesc = data.branding.description ?? '';
    return (
      (displayName.trim() || data.store.name) !== (savedName.trim() || data.store.name) ||
      description.trim() !== savedDesc.trim() ||
      primaryColor.toLowerCase() !== data.branding.primaryColor.toLowerCase() ||
      accentColor.toLowerCase() !== data.branding.accentColor.toLowerCase() ||
      backgroundColor.toLowerCase() !== data.branding.backgroundColor.toLowerCase() ||
      surfaceColor.toLowerCase() !== data.branding.surfaceColor.toLowerCase() ||
      textColor.toLowerCase() !== data.branding.textColor.toLowerCase()
    );
  }, [data, displayName, description, primaryColor, accentColor, backgroundColor, surfaceColor, textColor]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!tenantId || !storeId || !canManage) return;
    const op = contextGuardRef.current.beginOperation(tenantId, storeId);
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
      if (!contextGuardRef.current.isContextActive(op.epoch, op.ctxKey)) return;
      applyIdentity(res, { preserveDraftFields: false });
      setSuccess('Identidade visual salva e publicada no cardápio.');
    } catch (err) {
      if (!contextGuardRef.current.isContextActive(op.epoch, op.ctxKey)) return;
      setError(err instanceof Error ? err.message : 'Não foi possível salvar a identidade visual.');
    } finally {
      if (contextGuardRef.current.isContextActive(op.epoch, op.ctxKey)) {
        setSaving(false);
      }
    }
  };

  const uploadProcessedFile = async (
    slot: BrandingAssetSlot,
    fileToSend: File,
    existingOp?: AsyncOpToken,
  ) => {
    if (!tenantId || !storeId || !canManage) return;
    const op = existingOp ?? contextGuardRef.current.beginOperation(tenantId, storeId);
    if (!contextGuardRef.current.isOperationActive(op)) return;
    setUploadingSlot(slot);
    setUploadStage('Enviando imagem...');
    setSlotErrors((prev) => ({ ...prev, [slot]: undefined }));
    setError(null);
    setSuccess(null);
    try {
      const form = new FormData();
      form.append('image', fileToSend);
      const res = await apiClient<BrandingApiResponse>(`/stores/${storeId}/branding/assets/${slot}`, {
        method: 'POST',
        tenantId,
        storeId,
        body: form,
      });
      if (!contextGuardRef.current.isOperationActive(op)) return;
      clearLocalPreview(slot);
      applyIdentity(res, { preserveDraftFields: true });
      setSuccess(`${SLOT_META[slot].title} atualizado com sucesso.`);
    } catch (err) {
      if (!contextGuardRef.current.isOperationActive(op)) return;
      const msg = err instanceof Error ? err.message : 'Falha ao enviar imagem.';
      setSlotErrors((prev) => ({ ...prev, [slot]: msg }));
    } finally {
      if (contextGuardRef.current.isOperationActive(op)) {
        setUploadingSlot(null);
        setUploadStage(null);
      }
    }
  };

  const handleSelectAsset = async (slot: BrandingAssetSlot, file: File | null) => {
    if (!file || !tenantId || !storeId || !canManage) return;
    const op = contextGuardRef.current.beginOperation(tenantId, storeId);
    setSlotErrors((prev) => ({ ...prev, [slot]: undefined }));
    setPendingResize(null);
    setError(null);
    setSuccess(null);
    setUploadingSlot(slot);
    setUploadStage('Validando imagem...');

    const check = await precheckBrandingImageClient(slot, file);
    if (!contextGuardRef.current.isOperationActive(op)) return;

    if (!check.ok) {
      setUploadingSlot(null);
      setUploadStage(null);
      setSlotErrors((prev) => ({ ...prev, [slot]: check.error || 'Imagem inválida.' }));
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    if (!contextGuardRef.current.isOperationActive(op)) {
      URL.revokeObjectURL(previewUrl);
      return;
    }
    setLocalPreviews((prev) => {
      if (prev[slot]) URL.revokeObjectURL(prev[slot]!);
      return { ...prev, [slot]: previewUrl };
    });

    if (check.needsCompression) {
      setUploadingSlot(null);
      setUploadStage(null);
      setPendingResize({
        slot,
        file,
        reason: check.reason || 'Imagem acima do limite permitido.',
      });
      return;
    }

    await uploadProcessedFile(slot, file, op);
  };

  const confirmResizeAndUpload = async () => {
    if (!pendingResize || !tenantId || !storeId || !canManage) return;
    const op = contextGuardRef.current.beginOperation(tenantId, storeId);
    const { slot, file } = pendingResize;
    setPendingResize(null);
    setUploadingSlot(slot);
    setUploadStage('Redimensionando e comprimindo...');
    try {
      const compressed = await resizeAndCompressBrandingImage(slot, file);
      if (!contextGuardRef.current.isOperationActive(op)) return;
      await uploadProcessedFile(slot, compressed, op);
    } catch (err) {
      if (!contextGuardRef.current.isOperationActive(op)) return;
      setUploadingSlot(null);
      setUploadStage(null);
      const msg = err instanceof Error ? err.message : 'Não foi possível redimensionar a imagem.';
      setSlotErrors((prev) => ({ ...prev, [slot]: msg }));
    }
  };

  const handleRemoveAsset = async (slot: BrandingAssetSlot) => {
    if (!tenantId || !storeId || !canManage) return;
    const op = contextGuardRef.current.beginOperation(tenantId, storeId);
    setUploadingSlot(slot);
    setUploadStage('Removendo...');
    setSlotErrors((prev) => ({ ...prev, [slot]: undefined }));
    setError(null);
    setSuccess(null);
    try {
      const res = await apiClient<BrandingApiResponse>(`/stores/${storeId}/branding/assets/${slot}`, {
        method: 'DELETE',
        tenantId,
        storeId,
      });
      if (!contextGuardRef.current.isOperationActive(op)) return;
      clearLocalPreview(slot);
      applyIdentity(res, { preserveDraftFields: true });
      setSuccess(
        slot === 'app_icon' && res.branding.logoUrl
          ? 'Ícone personalizado removido; variantes PWA regeneradas a partir do logotipo principal.'
          : `${SLOT_META[slot].title} removido.`,
      );
    } catch (err) {
      if (!contextGuardRef.current.isOperationActive(op)) return;
      const msg = err instanceof Error ? err.message : 'Não foi possível remover a imagem.';
      setSlotErrors((prev) => ({ ...prev, [slot]: msg }));
    } finally {
      if (contextGuardRef.current.isOperationActive(op)) {
        setUploadingSlot(null);
        setUploadStage(null);
      }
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
  const previewLogoUrl = localPreviews.logo || data?.branding.logoUrl || null;
  const previewCoverUrl = localPreviews.cover || data?.branding.coverUrl || null;
  const previewTitle = displayName.trim() || data?.store.name || 'Minha Loja';
  const previewShowCover = resolveStorefrontPresentation(previewSettings?.storefrontPresentation ?? data?.presentation).showCover;
  const previewInfo = ['Entrega · prazo conforme endereço', 'Retirada no balcão'];
  if (typeof previewSettings?.defaultPrepTimeMinutes === 'number' && Number.isFinite(previewSettings.defaultPrepTimeMinutes) && previewSettings.defaultPrepTimeMinutes > 0) {
    previewInfo.push(`Preparo: ${previewSettings.defaultPrepTimeMinutes} min`);
  }
  if (typeof previewSettings?.minOrderAmount === 'number' && Number.isFinite(previewSettings.minOrderAmount) && previewSettings.minOrderAmount >= 0) {
    previewInfo.push(previewSettings.minOrderAmount === 0 ? 'Sem pedido mínimo' : `Pedido mínimo: ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(previewSettings.minOrderAmount)}`);
  }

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

  const renderSlotCard = (slot: BrandingAssetSlot) => {
    const meta = SLOT_META[slot];
    const currentUrl = data?.branding[meta.urlKey] ?? null;
    const localUrl = localPreviews[slot] ?? null;
    const isInheritedAppIcon = slot === 'app_icon' && !currentUrl && Boolean(data?.branding.logoUrl);
    const isInheritedShare = slot === 'share_image' && !currentUrl && Boolean(data?.branding.coverUrl || data?.branding.logoUrl);
    const displayImgUrl = localUrl || currentUrl || (isInheritedAppIcon ? data?.branding.logoUrl : isInheritedShare ? (data?.branding.coverUrl || data?.branding.logoUrl) : null);
    const busy = uploadingSlot === slot;
    const slotErr = slotErrors[slot];
    const isPendingResize = pendingResize?.slot === slot;

    return (
      <div
        key={slot}
        data-testid={`branding-slot-${slot}`}
        className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4"
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{meta.title}</h3>
            {currentUrl ? (
              <Badge variant="outline" className="text-[10px] text-emerald-600">
                {slot === 'app_icon' || slot === 'share_image' ? 'Personalizado' : 'Publicado'}
              </Badge>
            ) : isInheritedAppIcon || isInheritedShare ? (
              <Badge variant="secondary" className="text-[10px]">
                Usando logotipo principal
              </Badge>
            ) : (
              <Badge variant="secondary" className="text-[10px]">
                Padrão
              </Badge>
            )}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{meta.hint}</p>
          {slot === 'cover' && displayImgUrl ? (
            <StorefrontCover src={displayImgUrl} alt={meta.title} testId="branding-cover-thumbnail" />
          ) : (
            <div
              className={cn(
                'flex items-center justify-center overflow-hidden border border-dashed border-border bg-muted/30 p-1.5',
                meta.aspectClass,
              )}
            >
              {displayImgUrl ? (
                <img
                  src={displayImgUrl}
                  alt={meta.title}
                  className={cn('h-full w-full object-contain', (isInheritedAppIcon || isInheritedShare) && !localUrl && 'opacity-75')}
                />
              ) : (
                <span className="px-2 text-center text-[11px] text-muted-foreground">Sem imagem enviada</span>
              )}
            </div>
          )}
        </div>

        {slotErr && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
            {slotErr}
          </p>
        )}

        {busy && uploadStage && (
          <p role="status" className="text-xs font-medium text-primary">
            {uploadStage}
          </p>
        )}

        {isPendingResize && pendingResize && (
          <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
            <p className="font-medium text-amber-900 dark:text-amber-200">
              {pendingResize.reason} Deseja redimensionar/comprimir automaticamente preservando proporção e transparência?
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => void confirmResizeAndUpload()}>
                Comprimir e enviar
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPendingResize(null);
                  clearLocalPreview(slot);
                }}
              >
                Cancelar
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted',
              (!canManage || busy) && 'pointer-events-none opacity-50',
            )}
          >
            <Upload className="h-3.5 w-3.5" />
            {busy ? 'Processando...' : currentUrl ? 'Trocar' : 'Enviar'}
            <input
              type="file"
              accept={meta.accept}
              className="sr-only"
              disabled={!canManage || busy}
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                e.currentTarget.value = '';
                void handleSelectAsset(slot, file);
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
              {slot === 'app_icon' || slot === 'share_image' ? 'Restaurar padrão' : 'Remover'}
            </Button>
          )}
        </div>
      </div>
    );
  };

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

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(360px,0.95fr)]">
        {/* Coluna de edição */}
        <div className="space-y-6">
          <form onSubmit={handleSave}>
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Sparkles className="h-4 w-4 text-primary" />
                    Identidade comercial e paleta de cores
                  </CardTitle>
                  <Badge variant={hasUnsavedChanges ? 'outline' : 'secondary'} className="text-[11px]">
                    {hasUnsavedChanges ? 'Alterações não publicadas' : 'Publicado'}
                  </Badge>
                </div>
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

          {/* Imagens de marca simplificadas */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ImageIcon className="h-4 w-4 text-primary" />
                Identidade visual (imagens)
              </CardTitle>
              <CardDescription>
                Envie seu logotipo principal uma única vez. Ícones do app (PWA) e compartilhamento são derivados automaticamente.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {PRIMARY_SLOTS.map(renderSlotCard)}
              </div>

              <div className="rounded-xl border border-border bg-muted/20">
                <button
                  type="button"
                  aria-expanded={showAdvanced}
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-foreground hover:bg-muted/40"
                >
                  <span>Personalização avançada (PWA e compartilhamento — opcional)</span>
                  {showAdvanced ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </button>
                {showAdvanced && (
                  <div className="grid gap-4 border-t border-border p-4 sm:grid-cols-2">
                    {ADVANCED_SLOTS.map(renderSlotCard)}
                  </div>
                )}
              </div>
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
                  <CardDescription>
                    Prévia do layout público com as cores e imagens do rascunho. Produtos, status e modalidades são ilustrativos; preparo e mínimo seguem as configurações da unidade.
                  </CardDescription>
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
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>Modo: {previewMode === 'mobile' ? 'Celular (390 px)' : 'Desktop'}</span>
                <span className="font-medium">
                  {hasUnsavedChanges ? 'Editando rascunho' : 'Sincronizado com cardápio publicado'}
                </span>
              </div>

              {/* Moldura realista no Mobile vs layout largo no Desktop */}
              <div
                className={cn(
                  'mx-auto transition-all',
                  previewMode === 'mobile'
                    ? 'w-full max-w-[390px] rounded-[28px] border-[6px] border-slate-900 bg-slate-900 p-1 shadow-xl'
                    : 'w-full rounded-2xl border border-border shadow-sm',
                )}
              >
                {previewMode === 'mobile' && (
                  <div className="mx-auto mb-1 flex h-4 w-24 items-center justify-center rounded-full bg-slate-800">
                    <span className="h-1.5 w-10 rounded-full bg-slate-600" />
                  </div>
                )}

                <div
                  data-testid="branding-live-preview"
                  className={cn(
                    'overflow-hidden',
                    previewMode === 'mobile' ? 'rounded-[20px]' : 'rounded-2xl',
                  )}
                  style={{ backgroundColor, color: textColor }}
                >
                  {/* A prévia usa a mesma ordem e proporções do cardápio público. */}
                  <div
                    data-testid="preview-header"
                    className="flex items-center justify-between gap-1.5 border-b px-3 py-2"
                    style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.10)' }}
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                      <div
                        data-testid="preview-logo"
                        className="grid h-[42px] w-[42px] shrink-0 place-items-center overflow-hidden rounded-xl text-[15px] font-extrabold text-white"
                        style={{ backgroundColor: primaryColor }}
                      >
                        {previewLogoUrl ? (
                          <img src={previewLogoUrl} alt="Logo da loja" className="h-full w-full bg-white object-contain" />
                        ) : previewTitle.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p data-testid="preview-store-name" className="truncate text-base font-bold leading-tight">{previewTitle}</p>
                        {data?.store.businessName && data.store.businessName.trim().toLocaleLowerCase('pt-BR') !== previewTitle.trim().toLocaleLowerCase('pt-BR') && (
                          <p className="mt-0.5 truncate text-xs opacity-70">{data.store.businessName}</p>
                        )}
                      </div>
                      <span className="shrink-0 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">● Aberta</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1" aria-hidden="true">
                      {['↗', '☾'].map((symbol) => (
                        <span key={symbol} className="grid h-9 w-9 place-items-center rounded-full border" style={{ borderColor: 'rgba(0,0,0,0.10)' }}>{symbol}</span>
                      ))}
                      {previewMode === 'desktop' && <span className="rounded-lg border px-2 py-2 text-xs font-semibold" style={{ borderColor: 'rgba(0,0,0,0.10)' }}>Entrar</span>}
                    </div>
                  </div>

                  <div className={cn('space-y-3', previewMode === 'mobile' ? 'p-3.5' : 'p-5')}>
                    {previewCoverUrl && previewShowCover && (
                      <StorefrontCover src={previewCoverUrl} testId="preview-banner" />
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {previewInfo.map((info) => (
                        <span key={info} className="rounded-full border px-2 py-1 font-semibold" style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.10)' }}>{info}</span>
                      ))}
                      {description.trim() && (
                        <details className="ml-auto min-w-0">
                          <summary className="cursor-pointer font-semibold" style={{ color: primaryColor }}>Sobre a loja</summary>
                          <p className="mt-2 break-words text-xs">{description.trim()}</p>
                        </details>
                      )}
                    </div>
                    <div className="rounded-xl border px-3.5 py-3 text-sm opacity-80" style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.10)' }}>Buscar no cardápio...</div>
                    <div className="flex flex-wrap gap-2">
                      {['Todos', 'Lanches', 'Bebidas'].map((category, index) => (
                        <span key={category} className="rounded-full border px-3 py-2 text-sm font-medium" style={{ backgroundColor: index === 0 ? primaryColor : surfaceColor, color: index === 0 ? '#fff' : textColor, borderColor: index === 0 ? primaryColor : 'rgba(0,0,0,0.10)' }}>{category}</span>
                      ))}
                    </div>
                    <p className="pt-2 text-lg font-extrabold">Lanches</p>
                    <div className={cn('grid gap-3', previewMode === 'desktop' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1')}>
                      {[
                        { name: 'Combo Especial da Casa', desc: 'Pão brioche, blend 180g e fritas', price: 'R$ 34,90' },
                        { name: 'Smash Duplo Bacon', desc: 'Dois blends 90g e cheddar cremoso', price: 'R$ 29,90' },
                      ].map((item) => (
                        <div key={item.name} className="relative flex min-w-0 items-stretch gap-3.5 rounded-2xl border py-3.5 pl-4 pr-3" style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.10)' }}>
                          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <p className="break-words text-[15px] font-bold leading-tight">{item.name}</p>
                            <p className="line-clamp-2 text-[13px] opacity-70">{item.desc}</p>
                            <p className="mt-auto text-sm font-bold" style={{ color: primaryColor }}>{item.price}</p>
                          </div>
                          <div className="grid aspect-square w-[clamp(76px,27%,112px)] shrink-0 place-items-center self-start rounded-xl" style={{ backgroundColor: 'rgba(127,127,127,0.09)' }} aria-hidden="true">
                            <ImageIcon className="h-7 w-7 opacity-30" />
                          </div>
                          <span className="absolute right-[17px] top-[19px] grid h-9 w-9 place-items-center rounded-full border text-lg leading-none shadow-sm" style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.10)' }} aria-hidden="true">♡</span>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between rounded-xl px-4 py-3 text-sm font-bold text-white" style={{ backgroundColor: primaryColor }}>
                      <span>Ver carrinho · 1 item</span><span>R$ 34,90</span>
                    </div>
                  </div>
                  {previewMode === 'mobile' && (
                    <div className="grid grid-cols-4 border-t px-1 py-3 text-center text-xs font-bold" style={{ backgroundColor: surfaceColor, borderColor: 'rgba(0,0,0,0.10)' }}>
                      <span>Cardápio</span><span>Buscar</span><span>Sacola (1)</span><span>Entrar</span>
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Link personalizado do cardápio */}
          {data && storeId && (
            <StorePublicLinkCard
              storeId={storeId}
              storeName={data.store.name}
              tenantSlug={data.store.tenantSlug}
              storeSlug={data.store.slug}
              initialPublicSlug={data.store.publicSlug ?? null}
              storefrontOrigin={storefrontUrlInfo.origin}
              canManage={canManage}
              onUpdated={(nextPublicSlug) => {
                setData((prev) =>
                  prev
                    ? {
                        ...prev,
                        store: {
                          ...prev.store,
                          publicSlug: nextPublicSlug,
                        },
                      }
                    : prev,
                );
              }}
            />
          )}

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

              {qrError && (
                <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {qrError}
                </p>
              )}

              <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-white p-4 text-center">
                {qrSvg ? (
                  <div
                    data-testid="merchant-storefront-qr"
                    className="mx-auto aspect-square w-full max-w-[220px] overflow-hidden rounded-lg border border-slate-200 bg-white p-2 [&>svg]:block [&>svg]:h-full [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                ) : (
                  <div className="grid aspect-square w-full max-w-[220px] place-items-center rounded-lg border border-dashed border-slate-300 text-xs text-muted-foreground">
                    {qrError ? 'Falha ao gerar QR' : 'Gerando QR Code...'}
                  </div>
                )}
                <p data-testid="merchant-storefront-qr-caption" className="text-xs text-slate-600">
                  Aponte a câmera para abrir <strong>{previewTitle}</strong>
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

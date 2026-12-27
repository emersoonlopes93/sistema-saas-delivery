'use client';

import * as React from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Share2,
  XCircle,
} from 'lucide-react';
import {
  buildPublicMenuUrl,
  buildStorefrontHostPrefix,
  sanitizeStorePublicSlugDraft,
  suggestStorePublicSlug,
  validateStorePublicSlug,
  type StorePublicLinkResponse,
  type StorePublicSlugAvailabilityResponse,
} from '@saas/contracts';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  ModalForm,
} from '@saas/ui';
import { apiClient } from '@/lib/api-client';

interface StorePublicLinkCardProps {
  storeId: string;
  storeName: string;
  tenantSlug: string;
  storeSlug: string;
  initialPublicSlug?: string | null;
  storefrontOrigin: string;
  canManage: boolean;
  onUpdated?: (nextPublicSlug: string) => void;
}

export function StorePublicLinkCard({
  storeId,
  storeName,
  tenantSlug,
  storeSlug,
  initialPublicSlug,
  storefrontOrigin,
  canManage,
  onUpdated,
}: StorePublicLinkCardProps) {
  const hostPrefix = React.useMemo(
    () => buildStorefrontHostPrefix(storefrontOrigin),
    [storefrontOrigin],
  );

  const [savedSlug, setSavedSlug] = React.useState<string | null>(initialPublicSlug ?? null);
  const [draftSlug, setDraftSlug] = React.useState<string>(
    initialPublicSlug || suggestStorePublicSlug(storeName),
  );
  const [availability, setAvailability] =
    React.useState<StorePublicSlugAvailabilityResponse | null>(null);
  const [checking, setChecking] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  React.useEffect(() => {
    setSavedSlug(initialPublicSlug ?? null);
    setDraftSlug(initialPublicSlug || suggestStorePublicSlug(storeName));
    setAvailability(null);
    setError(null);
    setSuccess(null);
  }, [storeId, initialPublicSlug, storeName]);

  const normalizedDraft = draftSlug.trim().toLowerCase().replace(/-+$/g, '');
  const isDirty = normalizedDraft !== (savedSlug ?? '');

  const activeUrl = React.useMemo(
    () =>
      buildPublicMenuUrl(storefrontOrigin, {
        tenantSlug,
        storeSlug,
        publicSlug: savedSlug,
      }),
    [storefrontOrigin, tenantSlug, storeSlug, savedSlug],
  );

  React.useEffect(() => {
    if (!canManage || !isDirty || !normalizedDraft) {
      setChecking(false);
      setAvailability(null);
      return;
    }

    const local = validateStorePublicSlug(normalizedDraft);
    if (!local.valid) {
      setChecking(false);
      setAvailability({
        slug: normalizedDraft,
        available: false,
        reason: local.reason,
        message: local.message,
        suggestions: [],
      });
      return;
    }

    let cancelled = false;
    setChecking(true);
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient<StorePublicSlugAvailabilityResponse>(
          `/stores/public-link/availability?slug=${encodeURIComponent(normalizedDraft)}&storeId=${encodeURIComponent(storeId)}`,
        );
        if (!cancelled) {
          setAvailability(res);
          setChecking(false);
        }
      } catch {
        if (!cancelled) {
          setChecking(false);
          setAvailability(null);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [canManage, isDirty, normalizedDraft, storeId]);

  const canSave =
    canManage &&
    isDirty &&
    !checking &&
    !saving &&
    validateStorePublicSlug(normalizedDraft).valid &&
    availability?.available !== false;

  const performSave = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    setConfirmOpen(false);
    try {
      const updated = await apiClient<StorePublicLinkResponse>(
        `/stores/${encodeURIComponent(storeId)}/public-link`,
        {
          method: 'PATCH',
          body: JSON.stringify({ publicSlug: normalizedDraft }),
        },
      );
      const next = updated.publicSlug ?? normalizedDraft;
      setSavedSlug(next);
      setDraftSlug(next);
      setAvailability(null);
      setSuccess(
        'Link atualizado com sucesso! Links e QR Codes antigos continuam funcionando normalmente.',
      );
      onUpdated?.(next);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível salvar o novo endereço.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = () => {
    if (!canSave) return;
    if (savedSlug && savedSlug !== normalizedDraft) {
      setConfirmOpen(true);
      return;
    }
    void performSave();
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(activeUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Não foi possível copiar automaticamente. Copie o link exibido.');
    }
  };

  const handleShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${storeName} — Cardápio Digital`,
          text: `Confira nosso cardápio digital:`,
          url: activeUrl,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    await handleCopy();
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Link2 className="h-4 w-4 text-primary shrink-0" />
          Link do meu cardápio
        </CardTitle>
        <CardDescription className="text-xs">
          Escolha um endereço curto e fácil de lembrar para compartilhar com seus clientes.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <label
            htmlFor={`store-public-link-${storeId}`}
            className="text-xs font-medium text-foreground block"
          >
            Seu endereço personalizado
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="flex flex-1 min-w-0 items-center rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring">
              <span className="px-2.5 py-2 text-xs text-muted-foreground border-r border-input bg-muted/40 whitespace-nowrap select-none shrink-0 rounded-l-md">
                {hostPrefix}
              </span>
              <Input
                id={`store-public-link-${storeId}`}
                value={draftSlug}
                onChange={(e) => {
                  setDraftSlug(sanitizeStorePublicSlugDraft(e.target.value));
                  setError(null);
                  setSuccess(null);
                }}
                disabled={!canManage || saving}
                placeholder="xequemate"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className="border-0 shadow-none focus-visible:ring-0 min-w-0 text-sm"
              />
            </div>
            {canManage && (
              <Button
                type="button"
                onClick={handleSaveClick}
                disabled={!canSave}
                className="shrink-0"
              >
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    Salvando...
                  </>
                ) : (
                  'Salvar link'
                )}
              </Button>
            )}
          </div>

          <div className="min-h-[1.25rem] text-xs">
            {checking && (
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Verificando disponibilidade...
              </span>
            )}
            {!checking && isDirty && availability && (
              <div className="space-y-1.5">
                <span
                  className={
                    availability.available
                      ? 'inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium'
                      : 'inline-flex items-center gap-1.5 text-destructive font-medium'
                  }
                >
                  {availability.available ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  {availability.message}
                </span>
                {!availability.available && availability.suggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted-foreground">Sugestões:</span>
                    {availability.suggestions.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => setDraftSlug(suggestion)}
                        className="px-2 py-0.5 rounded-full border border-border bg-muted/50 hover:bg-muted text-foreground transition-colors"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {!checking && !isDirty && savedSlug && (
              <span className="text-muted-foreground">
                Seu cardápio já está usando este endereço curto.
              </span>
            )}
          </div>

          <p className="text-[11px] text-muted-foreground">
            Use letras minúsculas, números e hífens. Se mudar o endereço depois, links e QR Codes antigos continuam abrindo sua loja automaticamente.
          </p>
        </div>

        {error && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}
        {success && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
            {success}
          </div>
        )}

        <div className="pt-2 border-t border-border space-y-2">
          <div className="flex items-center gap-2 min-w-0">
            <Input
              readOnly
              value={activeUrl}
              aria-label="Endereço ativo do cardápio"
              className="text-xs min-w-0"
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
              <Copy className="h-3.5 w-3.5 mr-1.5" />
              {copied ? 'Copiado!' : 'Copiar link'}
            </Button>
            <a
              href={activeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted"
            >
              <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
              Abrir cardápio
            </a>
            <Button type="button" variant="outline" size="sm" onClick={handleShare}>
              <Share2 className="h-3.5 w-3.5 mr-1.5" />
              Compartilhar
            </Button>
          </div>
        </div>
      </CardContent>

      <ModalForm
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Alterar link do cardápio?"
        description={`Seu novo endereço será ${hostPrefix}${normalizedDraft}. Fique tranquilo: o link anterior e os QR Codes já impressos continuarão levando seus clientes direto para a sua loja.`}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              Cancelar
            </Button>
            <Button type="button" onClick={() => void performSave()} disabled={saving}>
              Confirmar mudança
            </Button>
          </div>
        }
      >
        <p className="text-xs text-muted-foreground">
          O endereço anterior ficará reservado exclusivamente para a sua loja e redirecionará automaticamente os visitantes.
        </p>
      </ModalForm>
    </Card>
  );
}

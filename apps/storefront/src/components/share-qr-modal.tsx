'use client';

import { useEffect, useRef, useState } from 'react';
import { buildPublicMenuUrl } from '@saas/contracts';
import { generateQrCodeDataUrl, generateQrCodeSvg } from '@saas/utils';

export function ShareQrModal({
  open,
  onClose,
  storeName,
  tenantSlug,
  storeSlug,
  publicSlug,
}: {
  open: boolean;
  onClose: () => void;
  storeName: string;
  tenantSlug: string;
  storeSlug: string;
  publicSlug?: string | null;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [shareUrl, setShareUrl] = useState('');
  const [qrSvg, setQrSvg] = useState('');
  const [qrPngUrl, setQrPngUrl] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const url = buildPublicMenuUrl(window.location.origin, { tenantSlug, storeSlug, publicSlug });
    setShareUrl(url);
    setQrSvg('');
    setQrPngUrl('');
    setCopied(false);
    let active = true;
    Promise.all([
      generateQrCodeSvg(url, { width: 220, darkColor: '#171411', lightColor: '#ffffff' }),
      generateQrCodeDataUrl(url, { width: 480, darkColor: '#171411', lightColor: '#ffffff' }),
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
  }, [open, tenantSlug, storeSlug, publicSlug]);

  const handleNativeShare = async () => {
    if (!shareUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${storeName} — Cardápio Digital`,
          text: `Confira o cardápio digital de ${storeName}:`,
          url: shareUrl,
        });
        return;
      } catch {
        // Fallback to copy
      }
    }
    await handleCopy();
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The read-only field remains selectable for manual copying.
      const input = dialogRef.current?.querySelector<HTMLInputElement>('input[readonly]');
      input?.focus();
      input?.select();
    }
  };

  return (
    <dialog ref={dialogRef} onClose={onClose} className="sheet" aria-label="Compartilhar cardápio">
      <div className="sheet-inner share-modal-inner">
        <div className="sheet-head">
          <div>
            <small>COMPARTILHAR CARDÁPIO</small>
            <h2>{storeName}</h2>
          </div>
          <button type="button" className="icon" onClick={onClose} aria-label="Fechar compartilhamento">
            ×
          </button>
        </div>

        <div className="share-qr-box">
          {qrSvg ? (
            <div
              className="share-qr-svg"
              data-testid="storefront-qr-code"
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
          ) : (
            <p className="hint">Gerando QR Code…</p>
          )}
          <p className="hint">Aponte a câmera do celular para abrir o cardápio desta loja.</p>
        </div>

        <div className="share-link-row">
          <input type="text" readOnly value={shareUrl} aria-label="Link do cardápio" />
          <button type="button" className="secondary" onClick={() => void handleCopy()}>
            {copied ? 'Copiado!' : 'Copiar link'}
          </button>
        </div>

        <div className="share-actions">
          <button type="button" className="primary full" onClick={() => void handleNativeShare()}>
            Compartilhar agora
          </button>
          {qrPngUrl && (
            <a
              className="secondary full link-btn"
              href={qrPngUrl}
              download={`qrcode-${storeSlug}.png`}
            >
              Baixar QR Code (PNG)
            </a>
          )}
        </div>
      </div>
    </dialog>
  );
}

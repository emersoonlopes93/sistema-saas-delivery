'use client';

import * as React from 'react';
import { ModalForm } from '@saas/ui';
import { BrandingContextGuard } from '@saas/utils';
import { ProductEditor } from './product-editor';

export interface ProductEditorModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  storeId: string;
  storeName: string;
  productId?: string;
  initialCategoryId?: string;
  userId?: string;
  isAssistedEdit?: boolean;
  onSaved?: (message?: string) => void | Promise<void>;
}

export function ProductEditorModal({
  open,
  onOpenChange,
  tenantId,
  storeId,
  storeName,
  productId,
  initialCategoryId,
  userId,
  isAssistedEdit = false,
  onSaved,
}: ProductEditorModalProps) {
  const [dirty, setDirty] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const guardRef = React.useRef(new BrandingContextGuard());
  const wasOpenRef = React.useRef(false);
  const [openingCtx, setOpeningCtx] = React.useState(() => ({
    tenantId,
    storeId,
    productId: productId ?? 'new',
    epoch: 0,
  }));

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      const epoch = guardRef.current.switchContext(tenantId, storeId);
      setOpeningCtx({ tenantId, storeId, productId: productId ?? 'new', epoch });
      setDirty(false);
      setBusy(false);
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      guardRef.current.switchContext('', '');
      setDirty(false);
      setBusy(false);
    } else if (open && (openingCtx.tenantId !== tenantId || openingCtx.storeId !== storeId)) {
      // Invalida operações em voo caso ocorra troca A -> B -> A enquanto o modal permanece aberto.
      guardRef.current.switchContext(tenantId, storeId);
    }
  }, [open, tenantId, storeId, productId, openingCtx.tenantId, openingCtx.storeId]);

  const contextMismatch =
    open && !guardRef.current.isContextActive(openingCtx.epoch, `${openingCtx.tenantId}:${openingCtx.storeId}`);

  const canClose = React.useCallback(() => {
    if (busy) return false;
    if (dirty && !window.confirm('Descartar as alterações não salvas deste produto?')) {
      return false;
    }
    return true;
  }, [busy, dirty]);

  const requestClose = React.useCallback((skipDirtyCheck = false) => {
    if (skipDirtyCheck) {
      if (!busy) onOpenChange(false);
      return;
    }
    if (canClose()) onOpenChange(false);
  }, [busy, canClose, onOpenChange]);

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title={productId ? 'Configurar produto' : 'Novo produto no cardápio'}
      description={`Unidade ativa: ${storeName}`}
      maxWidth="6xl"
      hideFooter
      disableDirtyGuard
      onBeforeClose={canClose}
    >
      {contextMismatch && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-foreground">
          A unidade ou empresa ativa mudou enquanto o formulário estava aberto. Feche este modal e abra novamente na nova unidade para continuar com segurança.
        </div>
      )}
      {open && (
        <div className={contextMismatch ? 'hidden' : undefined}>
          <ProductEditor
            key={`${openingCtx.tenantId}:${openingCtx.storeId}:${openingCtx.productId}:${initialCategoryId ?? ''}`}
            tenantId={openingCtx.tenantId}
            storeId={openingCtx.storeId}
            storeName={storeName}
            productId={productId}
            initialCategoryId={initialCategoryId}
            userId={userId}
            isAssistedEdit={isAssistedEdit}
            embeddedInModal
            onRequestClose={(skipDirty) => requestClose(Boolean(skipDirty))}
            onSaved={(msg) => {
              if (!contextMismatch) void onSaved?.(msg);
            }}
            onDirtyChange={setDirty}
            onBusyChange={setBusy}
          />
        </div>
      )}
    </ModalForm>
  );
}

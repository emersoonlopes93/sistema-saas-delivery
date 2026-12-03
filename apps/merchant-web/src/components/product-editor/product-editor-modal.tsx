'use client';

import * as React from 'react';
import { ModalForm } from '@saas/ui';
import { ProductEditor } from './product-editor';

export interface ProductEditorModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  storeId: string;
  storeName: string;
  productId?: string;
  userId?: string;
  isAssistedEdit?: boolean;
  onSaved?: () => void | Promise<void>;
}

export function ProductEditorModal({
  open,
  onOpenChange,
  tenantId,
  storeId,
  storeName,
  productId,
  userId,
  isAssistedEdit = false,
  onSaved,
}: ProductEditorModalProps) {
  const [dirty, setDirty] = React.useState(false);
  const openingStoreRef = React.useRef(storeId);

  React.useEffect(() => {
    if (open) {
      openingStoreRef.current = storeId;
    } else {
      setDirty(false);
    }
  }, [open, storeId]);

  const canClose = React.useCallback(() => {
    if (dirty && !window.confirm('Descartar as alterações não salvas deste produto?')) {
      return false;
    }
    return true;
  }, [dirty]);

  const requestClose = React.useCallback(() => {
    if (canClose()) onOpenChange(false);
  }, [canClose, onOpenChange]);

  const storeMismatch = open && openingStoreRef.current !== storeId;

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
      {storeMismatch ? (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-foreground">
          A unidade ativa mudou enquanto o formulário estava aberto. Feche este modal e abra novamente na nova unidade.
        </div>
      ) : (
        open && (
          <ProductEditor
            key={`${storeId}:${productId ?? 'new'}`}
            tenantId={tenantId}
            storeId={storeId}
            storeName={storeName}
            productId={productId}
            userId={userId}
            isAssistedEdit={isAssistedEdit}
            embeddedInModal
            onRequestClose={requestClose}
            onSaved={() => {
              void onSaved?.();
            }}
            onDirtyChange={setDirty}
          />
        )
      )}
    </ModalForm>
  );
}

'use client';

import * as React from 'react';

export interface DraftState {
  name: string;
  description: string;
  categoryId: string;
  internalCode: string;
  updatedAt: string;
}

export function useProductDraft(tenantId: string, storeId: string, productId: string | 'new') {
  const storageKey = React.useMemo(() => {
    return `saas_draft:${tenantId}:${storeId}:${productId}`;
  }, [tenantId, storeId, productId]);

  const [isDirty, setIsDirty] = React.useState(false);
  const [lastSaved, setLastSaved] = React.useState<Date | null>(null);

  // Load draft from local storage if available
  const getSavedDraft = React.useCallback((): DraftState | null => {
    if (typeof window === 'undefined') return null;
    try {
      const item = localStorage.getItem(storageKey);
      if (!item) return null;
      return JSON.parse(item) as DraftState;
    } catch {
      return null;
    }
  }, [storageKey]);

  // Save current values to local storage draft
  const saveDraftLocally = React.useCallback((draft: Omit<DraftState, 'updatedAt'>) => {
    if (typeof window === 'undefined') return;
    try {
      const payload: DraftState = {
        ...draft,
        updatedAt: new Date().toISOString(),
      };
      localStorage.setItem(storageKey, JSON.stringify(payload));
      setLastSaved(new Date());
      setIsDirty(false);
    } catch {
      // Local storage full or unavailable
    }
  }, [storageKey]);

  // Clear local storage draft
  const clearDraft = React.useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(storageKey);
      setIsDirty(false);
      setLastSaved(null);
    } catch {
      // ignore
    }
  }, [storageKey]);

  // Window beforeunload prompt if dirty
  React.useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  return {
    isDirty,
    setIsDirty,
    lastSaved,
    getSavedDraft,
    saveDraftLocally,
    clearDraft,
  };
}


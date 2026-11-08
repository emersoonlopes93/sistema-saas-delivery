'use client';

import * as React from 'react';

export interface DraftState {
  name: string;
  description: string;
  categoryId: string;
  internalCode: string;
  updatedAt: string;
  clientDraftId?: string;
}

export type BackupStatus = 'idle' | 'saving' | 'saved' | 'unavailable';
export type ServerSyncStatus = 'synced' | 'pending' | 'saving' | 'error';

export function useProductDraft(
  tenantId: string,
  storeId: string,
  productId: string | 'new',
  userId?: string
) {
  const storageKey = React.useMemo(() => {
    const user = userId ? userId.slice(0, 8) : 'curr';
    return `saas_draft:${user}:${tenantId}:${storeId}:${productId}`;
  }, [userId, tenantId, storeId, productId]);

  // 1. In-memory uncommitted changes tracker (true whenever memory state != server state)
  const [isDirty, setIsDirty] = React.useState(false);

  // 2. Local browser backup status (localStorage recovery)
  const [backupStatus, setBackupStatus] = React.useState<BackupStatus>('idle');
  const [lastBackupAt, setLastBackupAt] = React.useState<Date | null>(null);

  // 3. Server confirmation status (authoritative database state)
  const [serverSyncStatus, setServerSyncStatus] = React.useState<ServerSyncStatus>('synced');
  const [lastServerSyncAt, setLastServerSyncAt] = React.useState<Date | null>(null);
  const [serverError, setServerError] = React.useState<string | null>(null);

  // Cross-tab conflict detection
  const [hasCrossTabConflict, setHasCrossTabConflict] = React.useState(false);

  // Stale-closure avoidance ref
  const latestDraftRef = React.useRef<Omit<DraftState, 'updatedAt'> | null>(null);
  const debounceTimerRef = React.useRef<NodeJS.Timeout | null>(null);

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

  // Execute local backup directly
  const commitLocalBackup = React.useCallback((draft: Omit<DraftState, 'updatedAt'>) => {
    if (typeof window === 'undefined') return;
    try {
      setBackupStatus('saving');
      const payload: DraftState = {
        ...draft,
        updatedAt: new Date().toISOString(),
      };
      localStorage.setItem(storageKey, JSON.stringify(payload));
      setLastBackupAt(new Date());
      setBackupStatus('saved');
    } catch {
      // Local storage full, disabled, or unavailable
      setBackupStatus('unavailable');
    }
  }, [storageKey]);

  // Schedule debounced local backup (500ms debounce, never overwrites isDirty with false)
  const scheduleLocalBackup = React.useCallback((draft: Omit<DraftState, 'updatedAt'>) => {
    latestDraftRef.current = draft;
    setIsDirty(true);
    setServerSyncStatus('pending');

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      if (latestDraftRef.current) {
        commitLocalBackup(latestDraftRef.current);
      }
    }, 500);
  }, [commitLocalBackup]);

  // Mark server sync success - clears dirty state, clears local recovery backup
  const markServerSynced = React.useCallback(() => {
    // Clear pending debounced timer to prevent late rewrite of synced state
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    latestDraftRef.current = null;

    setIsDirty(false);
    setServerSyncStatus('synced');
    setServerError(null);
    setLastServerSyncAt(new Date());

    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(storageKey);
        setBackupStatus('idle');
      } catch {
        // ignore
      }
    }
  }, [storageKey]);

  // Mark server sync failure
  const markServerFailed = React.useCallback((errorMsg: string) => {
    setServerSyncStatus('error');
    setServerError(errorMsg);
  }, []);

  // Mark server sync in progress
  const markServerSaving = React.useCallback(() => {
    setServerSyncStatus('saving');
    setServerError(null);
  }, []);

  // Clear local storage draft manually
  const clearDraft = React.useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(storageKey);
      setBackupStatus('idle');
    } catch {
      // ignore
    }
  }, [storageKey]);

  // Multi-tab storage conflict listener
  React.useEffect(() => {
    const handleStorageEvent = (e: StorageEvent) => {
      if (e.key === storageKey && e.newValue) {
        setHasCrossTabConflict(true);
      }
    };
    window.addEventListener('storage', handleStorageEvent);
    return () => window.removeEventListener('storage', handleStorageEvent);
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

  // Cleanup timers on unmount
  React.useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  return {
    isDirty,
    setIsDirty,
    backupStatus,
    lastBackupAt,
    serverSyncStatus,
    lastServerSyncAt,
    serverError,
    hasCrossTabConflict,
    setHasCrossTabConflict,
    getSavedDraft,
    scheduleLocalBackup,
    markServerSynced,
    markServerSaving,
    markServerFailed,
    clearDraft,
  };
}

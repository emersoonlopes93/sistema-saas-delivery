'use client';

import * as React from 'react';

/** Scoped SWR with one request in flight and at most one trailing action refresh. */
export function useReconciliationResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) {
  const [state, setState] = React.useState<{ key: string | null; data: T | null; error: string | null }>({ key: null, data: null, error: null });
  const runner = React.useRef<(queue?: boolean) => Promise<void>>(async () => {});
  const refresh = React.useCallback((queue = false) => runner.current(queue), []);

  React.useEffect(() => {
    if (!key || !enabled) { runner.current = async () => {}; return; }
    let active = true;
    let flight: Promise<void> | null = null;
    let trailing = false;
    const controller = new AbortController();
    const run = (queue = false): Promise<void> => {
      if (flight) { trailing ||= queue; return flight; }
      flight = (async () => {
        try {
          const next = await load(controller.signal);
          if (active) setState(previous => previous.key === key && previous.error === null && JSON.stringify(previous.data) === JSON.stringify(next)
            ? previous : { key, data: next, error: null });
        } catch (error) {
          if (active && !controller.signal.aborted) {
            const message = error instanceof Error ? error.message : 'Falha ao atualizar a conciliação.';
            setState(previous => previous.key === key && previous.error === message ? previous
              : { key, data: previous.key === key ? previous.data : null, error: message });
          }
        } finally {
          flight = null;
          if (active && trailing) { trailing = false; void run(); }
        }
      })();
      return flight;
    };
    runner.current = run;
    void run();
    return () => { active = false; controller.abort(); runner.current = async () => {}; };
  }, [key, load, enabled]);

  // Never expose a response from a previous query, even before effect cleanup.
  const current = state.key === key ? state : { data: null, error: null };
  return { ...current, loading: Boolean(key && enabled && !current.data && !current.error), refresh };
}

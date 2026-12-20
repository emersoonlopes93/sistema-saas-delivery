import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { hasPermission, type PermissionCode } from "@saas/permissions";
import { api, epoch, queries } from "../client";
import { useSession } from "../session";

export const money = (c: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    c / 100,
  );

export function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const changed = () => setOnline(navigator.onLine);
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    return () => {
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
    };
  }, []);
  return online;
}

export function useCan() {
  const { scope } = useSession();
  return (p: PermissionCode) => Boolean(scope && hasPermission(scope.role, p));
}

/** Query scoped by tenant+store: a context change always yields a different cache key. */
export function useResource<T>(
  key: string,
  path: string,
  enabled = true,
  poll = false,
) {
  const { scope } = useSession();
  return useQuery({
    queryKey: [scope?.tenantId, scope?.storeId, key, path],
    queryFn: ({ signal }) => api<T>(path, { signal }),
    enabled: enabled && Boolean(scope),
    refetchInterval: (q) =>
      poll ? Math.min(30_000, 5000 * 2 ** q.state.fetchFailureCount) : false,
    refetchIntervalInBackground: false,
  });
}

export function Message({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      className={error ? "message error" : "message"}
      role={error ? "alert" : "status"}
    >
      {children}
    </div>
  );
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-list" aria-busy="true" aria-label="Carregando">
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i} />
      ))}
    </div>
  );
}

interface QueryLike {
  isPending: boolean;
  isError: boolean;
  isFetching?: boolean;
  data?: unknown;
  error: Error | null;
  refetch: () => unknown;
}

/**
 * - First load: skeleton.
 * - Background revalidation: content stays, a thin progress bar shows.
 * - Transient error with valid data in the same context: content stays + inline warning.
 * - Error without data: full error with retry.
 */
export function DataState({
  query,
  empty = false,
  emptyText = "Nenhum registro por aqui.",
  rows,
  children,
}: {
  query: QueryLike;
  empty?: boolean;
  emptyText?: string;
  rows?: number;
  children: ReactNode;
}) {
  const hasData = query.data !== undefined;
  if (query.isPending && !hasData) return <Skeleton rows={rows} />;
  if (query.isError && !hasData)
    return (
      <Message error>
        {query.error?.message}
        <button onClick={() => query.refetch()}>Tentar novamente</button>
      </Message>
    );
  if (empty) return <Message>{emptyText}</Message>;
  return (
    <>
      {query.isFetching && hasData && <div className="revalidating" aria-hidden="true" />}
      {query.isError && hasData && (
        <Message error>
          Não foi possível atualizar agora. Exibindo os últimos dados.
          <button onClick={() => query.refetch()}>Tentar novamente</button>
        </Message>
      )}
      {children}
    </>
  );
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
      {action}
    </div>
  );
}

/** Mutation: blocked offline, never retried, context-fenced, invalidates scoped queries. */
export function useApiMutation<TBody = unknown, TResult = unknown>(
  path: string | ((b: TBody) => string),
  method = "PATCH",
  opts: { headers?: (b: TBody) => Record<string, string>; payload?: (b: TBody) => unknown; timeoutMs?: number } = {},
) {
  const { scope } = useSession();
  return useMutation<TResult, Error, TBody>({
    retry: false,
    mutationFn: async (body) => {
      if (!navigator.onLine) throw new Error("Sem conexão. Reconecte antes de continuar.");
      const captured = epoch.generation;
      const result = await api<TResult>(
        typeof path === "function" ? path(body) : path,
        {
          method,
          body: opts.payload ? opts.payload(body) : body,
          headers: opts.headers?.(body),
          timeoutMs: opts.timeoutMs,
        },
      );
      epoch.assert(captured);
      return result;
    },
    onSettled: () => {
      if (scope) void queries.invalidateQueries();
    },
  });
}

/** Bottom sheet dialog with focus trap-lite, Esc and backdrop close. */
export function Sheet({
  open,
  title,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      prev?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={ref}
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label="Fechar" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** Currency input operating in integer cents. */
export function CentsInput({
  value,
  onChange,
  label,
}: {
  value: number;
  onChange: (cents: number) => void;
  label: string;
}) {
  const [text, setText] = useState((value / 100).toFixed(2).replace(".", ","));
  useEffect(() => {
    setText((value / 100).toFixed(2).replace(".", ","));
  }, [value]);
  return (
    <Field label={label}>
      <input
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^\d,]/g, "");
          setText(raw);
          const n = Number(raw.replace(",", "."));
          if (Number.isFinite(n)) onChange(Math.round(n * 100));
        }}
      />
    </Field>
  );
}

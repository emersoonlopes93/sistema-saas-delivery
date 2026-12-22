import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Capacitor } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import {
  AlertTriangle,
  ArrowLeft,
  Eye,
  EyeOff,
  Inbox,
  RefreshCw,
  Search,
  WifiOff,
  X,
} from "lucide-react";
import { hasPermission, type PermissionCode } from "@saas/permissions";
import { api, epoch, queries } from "../client";
import { browserTest } from "../native";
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

/** Detects virtual keyboard open state (Capacitor native + visualViewport fallback). */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const setFlag = (value: boolean) => {
      if (!active) return;
      setOpen(value);
      document.documentElement.classList.toggle("keyboard-open", value);
    };

    const isNative = !browserTest && Capacitor.isNativePlatform();
    const listeners: Array<Promise<{ remove(): Promise<void> }>> = [];

    if (isNative) {
      try {
        listeners.push(
          Keyboard.addListener("keyboardWillShow", () => setFlag(true)),
        );
        listeners.push(
          Keyboard.addListener("keyboardDidShow", () => setFlag(true)),
        );
        listeners.push(
          Keyboard.addListener("keyboardWillHide", () => setFlag(false)),
        );
        listeners.push(
          Keyboard.addListener("keyboardDidHide", () => setFlag(false)),
        );
      } catch {
        // Fallback to visualViewport below
      }
    }

    const vv = window.visualViewport;
    let baselineHeight = vv?.height ?? window.innerHeight;
    const onResize = () => {
      const currentHeight = vv?.height ?? window.innerHeight;
      if (currentHeight > baselineHeight) baselineHeight = currentHeight;
      const diff = baselineHeight - currentHeight;
      const activeEl = document.activeElement;
      const isTextFocused =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        (activeEl instanceof HTMLElement && activeEl.isContentEditable);
      setFlag(Boolean(isTextFocused && diff > 140));
    };
    const onFocusOut = () => {
      window.setTimeout(() => {
        const activeEl = document.activeElement;
        const isTextFocused =
          activeEl instanceof HTMLInputElement ||
          activeEl instanceof HTMLTextAreaElement;
        if (!isTextFocused) setFlag(false);
      }, 120);
    };

    vv?.addEventListener("resize", onResize);
    window.addEventListener("focusout", onFocusOut);

    return () => {
      active = false;
      vv?.removeEventListener("resize", onResize);
      window.removeEventListener("focusout", onFocusOut);
      for (const l of listeners) void l.then((h) => h.remove()).catch(() => undefined);
      document.documentElement.classList.remove("keyboard-open");
    };
  }, []);

  return open;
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

export function OfflineState({
  message = "Sem conexão. As ações serão liberadas ao reconectar.",
}: {
  message?: string;
}) {
  return (
    <div className="ds-banner ds-banner-offline" role="status">
      <WifiOff size={17} aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

export function ErrorState({
  title = "Não foi possível carregar",
  message,
  onRetry,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="ds-state-box ds-state-error" role="alert">
      <span className="ds-state-icon" aria-hidden="true">
        <AlertTriangle size={22} />
      </span>
      <strong>{title}</strong>
      {message && <p>{message}</p>}
      {onRetry && (
        <button type="button" className="ds-btn ds-btn-outline" onClick={onRetry}>
          <RefreshCw size={15} />
          Tentar novamente
        </button>
      )}
    </div>
  );
}

export function Skeleton({
  rows = 4,
  variant = "row",
}: {
  rows?: number;
  variant?: "row" | "card" | "metric";
}) {
  return (
    <div
      className={`skeleton-list skeleton-${variant}`}
      aria-busy="true"
      aria-label="Carregando"
    >
      {Array.from({ length: rows }, (_, i) => (
        <div className={`skeleton-row skeleton-item-${variant}`} key={i} />
      ))}
    </div>
  );
}

export function LoadingState({
  label = "Carregando dados…",
  rows = 3,
}: {
  label?: string;
  rows?: number;
}) {
  return (
    <div className="ds-loading-state" aria-busy="true">
      <Skeleton rows={rows} variant="card" />
      <span className="sr-only">{label}</span>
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
      <ErrorState
        message={query.error?.message || "Verifique sua conexão e tente novamente."}
        onRetry={() => void query.refetch()}
      />
    );
  if (empty) return <EmptyState title={emptyText} />;
  return (
    <>
      {query.isFetching && hasData && (
        <div className="revalidating" aria-hidden="true" />
      )}
      {query.isError && hasData && (
        <Message error>
          <span>Não foi possível atualizar agora. Exibindo os últimos dados.</span>
          <button type="button" onClick={() => void query.refetch()}>
            Tentar novamente
          </button>
        </Message>
      )}
      {children}
    </>
  );
}

export function EmptyState({
  title,
  hint,
  icon,
  action,
}: {
  title: string;
  hint?: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-state-icon" aria-hidden="true">
        {icon ?? <Inbox size={24} />}
      </span>
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
      {action}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  onBack,
  backLabel = "Voltar",
  actions,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="ds-page-header">
      <div className="ds-page-header-left">
        {onBack && (
          <button
            type="button"
            className="ds-icon-btn ds-icon-btn-ghost"
            aria-label={backLabel}
            onClick={onBack}
          >
            <ArrowLeft size={20} />
          </button>
        )}
        <div className="ds-page-header-titles">
          <h1>{title}</h1>
          {subtitle && <p className="ds-page-subtitle">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="ds-page-header-actions">{actions}</div>}
    </div>
  );
}

export function Button({
  variant = "secondary",
  fullWidth = false,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger";
  fullWidth?: boolean;
}) {
  return (
    <button
      {...rest}
      className={`ds-btn ds-btn-${variant} ${fullWidth ? "ds-btn-full" : ""} ${className}`.trim()}
    />
  );
}

export function IconButton({
  label,
  variant = "outline",
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  variant?: "outline" | "ghost" | "soft" | "danger";
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`ds-icon-btn ds-icon-btn-${variant} ${className}`.trim()}
      {...rest}
    >
      {children}
    </button>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = "Buscar…",
  ariaLabel,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div className={`ds-search-wrap ${className}`.trim()}>
      <Search size={18} className="ds-search-icon" aria-hidden="true" />
      <input
        type="search"
        className="ds-search-input"
        aria-label={ariaLabel || placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <button
          type="button"
          className="ds-search-clear"
          aria-label="Limpar busca"
          onClick={() => onChange("")}
        >
          <X size={15} />
        </button>
      )}
    </div>
  );
}

export function PasswordInput({
  leadingIcon,
  showPasswordLabel = "Mostrar senha",
  hidePasswordLabel = "Ocultar senha",
  className = "",
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  leadingIcon?: ReactNode;
  showPasswordLabel?: string;
  hidePasswordLabel?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className={`ds-input-wrap ${className}`.trim()}>
      {leadingIcon && (
        <span className="ds-input-icon" aria-hidden="true">
          {leadingIcon}
        </span>
      )}
      <input
        {...rest}
        type={visible ? "text" : "password"}
        className={`ds-input ${leadingIcon ? "has-leading" : ""} has-trailing`}
      />
      <button
        type="button"
        className="ds-input-trailing-btn"
        aria-label={visible ? hidePasswordLabel : showPasswordLabel}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}

export function StatusBadge({
  tone = "neutral",
  dot = false,
  children,
  className = "",
}: {
  tone?: "success" | "warn" | "danger" | "info" | "neutral" | "pending" | "preparing";
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={`ds-status-badge ds-tone-${tone} ${className}`.trim()}>
      {dot && <span className="ds-status-dot" aria-hidden="true" />}
      <span>{children}</span>
    </span>
  );
}

export interface TabBarItem<T extends string> {
  id: T;
  label: string;
  count?: number | string;
}

export function TabBar<T extends string>({
  items,
  activeId,
  onChange,
  ariaLabel,
  className = "",
}: {
  items: readonly TabBarItem<T>[];
  activeId: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      className={`ds-tab-bar ${className}`.trim()}
      role="tablist"
      aria-label={ariaLabel}
    >
      {items.map((item) => {
        const active = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`ds-tab-btn ${active ? "is-active" : ""}`.trim()}
            onClick={() => onChange(item.id)}
          >
            <span>{item.label}</span>
            {item.count !== undefined && (
              <span className="ds-tab-count">{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function SegmentedControl<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  className = "",
}: {
  items: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      className={`ds-segmented ${className}`.trim()}
      role="group"
      aria-label={ariaLabel}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            className={`ds-segmented-btn ${active ? "is-active" : ""}`.trim()}
            onClick={() => onChange(item.id)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function FilterChip({
  active = false,
  onClick,
  children,
}: {
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={`ds-filter-chip ${active ? "is-active" : ""}`.trim()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** Mutation: blocked offline, never retried, context-fenced, invalidates scoped queries. */
export function useApiMutation<TBody = unknown, TResult = unknown>(
  path: string | ((b: TBody) => string),
  method = "PATCH",
  opts: {
    headers?: (b: TBody) => Record<string, string>;
    payload?: (b: TBody) => unknown;
    timeoutMs?: number;
  } = {},
) {
  const { scope } = useSession();
  return useMutation<TResult, Error, TBody>({
    retry: false,
    mutationFn: async (body) => {
      if (!navigator.onLine)
        throw new Error("Sem conexão. Reconecte antes de continuar.");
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

/** Bottom sheet dialog with visual grab handle, Esc and backdrop close. */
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
        <div className="sheet-handle" aria-hidden="true" />
        <header>
          <h2>{title}</h2>
          <button
            type="button"
            aria-label="Fechar"
            className="sheet-close-btn"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

export const BottomSheet = Sheet;

export function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  danger = false,
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  return (
    <Sheet
      open={open}
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button
            type="button"
            className="ghost-btn"
            disabled={busy || confirmDisabled}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? "danger-btn" : "primary-btn"}
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
          >
            {busy ? "Processando…" : confirmLabel}
          </button>
        </>
      }
    >
      {description && <p className="muted">{description}</p>}
      {children}
    </Sheet>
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

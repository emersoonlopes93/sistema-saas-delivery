'use client';

import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from './utils.js';
import { Button } from './button.js';

export interface ModalFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  submitLabel?: string;
  cancelLabel?: string;
  onSubmit?: (e: React.FormEvent) => void | Promise<void>;
  isLoading?: boolean;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '4xl' | '5xl' | '6xl';
  trigger?: React.ReactNode;
  hideCancelButton?: boolean;
  hideFooter?: boolean;
  footer?: React.ReactNode;
  onBeforeClose?: () => boolean;
  disableDirtyGuard?: boolean;
  contentClassName?: string;
}

export function ModalForm({
  open,
  onOpenChange,
  title,
  description,
  children,
  submitLabel = 'Salvar',
  cancelLabel = 'Cancelar',
  onSubmit,
  isLoading = false,
  maxWidth = 'md',
  trigger,
  hideCancelButton = false,
  hideFooter = false,
  footer,
  onBeforeClose,
  disableDirtyGuard = false,
  contentClassName,
}: ModalFormProps) {
  const dirty = React.useRef(false);
  React.useEffect(() => { if (!open) dirty.current = false; }, [open]);

  const requestOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (isLoading) return;
      if (onBeforeClose && !onBeforeClose()) return;
      if (!disableDirtyGuard && dirty.current && !window.confirm('Descartar as alterações não salvas?')) return;
    }
    onOpenChange(nextOpen);
  };
  const maxWidthClasses = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '4xl': 'max-w-4xl',
    '5xl': 'max-w-5xl',
    '6xl': 'max-w-6xl',
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    if (onSubmit) {
      await onSubmit(e);
    }
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={requestOpenChange}>
      {trigger && <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>}
      <DialogPrimitive.Portal>
        {/* Overlay backdrop */}
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm transition-opacity duration-200 animate-in fade-in" />

        {/* Dialog Content */}
        <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6 overflow-y-auto">
          <DialogPrimitive.Content
            className={cn(
              'relative flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl transition-all duration-200 animate-in fade-in zoom-in-95 sm:max-h-[90vh] sm:rounded-2xl',
              maxWidthClasses[maxWidth], contentClassName
            )}
          >
            {/* Header */}
            <div className="flex shrink-0 items-start justify-between border-b border-border/60 px-4 py-4 sm:px-6">
              <div className="min-w-0 space-y-1 pr-6">
                <DialogPrimitive.Title className="text-lg font-bold text-foreground">
                  {title}
                </DialogPrimitive.Title>
                {description && (
                  <DialogPrimitive.Description className="text-sm text-muted-foreground">
                    {description}
                  </DialogPrimitive.Description>
                )}
              </div>
              <DialogPrimitive.Close asChild disabled={isLoading}>
                <button
                  type="button"
                  className="shrink-0 rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-50"
                  aria-label="Fechar"
                >
                  <X className="h-4 w-4" />
                </button>
              </DialogPrimitive.Close>
            </div>

            {/* Form Body & Footer */}
            <form
              onSubmit={handleSubmit}
              onChangeCapture={() => {
                if (!disableDirtyGuard) dirty.current = true;
              }}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
                {children}
              </div>

              {!hideFooter && (
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border/60 bg-card px-4 py-3 sm:gap-3 sm:px-6 sm:py-4">
                  {footer ?? (
                    <>
                      {!hideCancelButton && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => requestOpenChange(false)}
                          disabled={isLoading}
                        >
                          {cancelLabel}
                        </Button>
                      )}
                      <Button type="submit" variant="primary" isLoading={isLoading} disabled={isLoading}>
                        {submitLabel}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </form>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

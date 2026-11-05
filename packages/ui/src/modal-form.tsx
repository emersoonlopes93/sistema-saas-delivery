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
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  trigger?: React.ReactNode;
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
}: ModalFormProps) {
  const dirty = React.useRef(false);
  React.useEffect(() => { if (!open) dirty.current = false; }, [open]);

  const requestOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && (isLoading || (dirty.current && !window.confirm('Descartar as alterações não salvas?')))) return;
    onOpenChange(nextOpen);
  };
  const maxWidthClasses = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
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
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
          <DialogPrimitive.Content
            className={cn(
              'relative w-full rounded-2xl bg-card border border-border p-6 shadow-2xl transition-all duration-200 animate-in fade-in zoom-in-95',
              maxWidthClasses[maxWidth]
            )}
          >
            {/* Header */}
            <div className="flex items-start justify-between pb-4 border-b border-border/60">
              <div className="space-y-1 pr-6">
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
                  className="rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-50"
                  aria-label="Fechar"
                >
                  <X className="h-4 w-4" />
                </button>
              </DialogPrimitive.Close>
            </div>

            {/* Form Body & Footer */}
            <form onSubmit={handleSubmit} onChangeCapture={() => { dirty.current = true; }} className="mt-4 space-y-4">
              <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
                {children}
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-border/60">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => requestOpenChange(false)}
                  disabled={isLoading}
                >
                  {cancelLabel}
                </Button>
                <Button type="submit" variant="primary" isLoading={isLoading} disabled={isLoading}>
                  {submitLabel}
                </Button>
              </div>
            </form>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

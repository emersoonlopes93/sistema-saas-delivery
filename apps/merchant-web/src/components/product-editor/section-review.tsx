'use client';

import * as React from 'react';
import { Button } from '@saas/ui';
import { AlertCircle, AlertTriangle, CheckCircle2, Globe, Save, ShieldCheck } from 'lucide-react';

export interface ReadinessCheckItem {
  id: string;
  label: string;
  section: 'basics' | 'variants' | 'modifiers' | 'availability';
  status: 'ok' | 'warning' | 'error';
  message: string;
}

export interface SectionReviewProps {
  checks: ReadinessCheckItem[];
  isPublishable: boolean;
  status: 'draft' | 'active' | 'inactive' | 'archived';
  desiredStatus?: 'active' | 'draft' | 'inactive';
  onDesiredStatusChange?: (status: 'active' | 'draft' | 'inactive') => void;
  isNewProduct?: boolean;
  onSaveDraft: () => void;
  onPublish: () => void;
  savingDraft: boolean;
  publishing: boolean;
  isDirty?: boolean;
  isServerAuthoritative?: boolean;
  disabled?: boolean;
}

export function SectionReview({
  checks,
  isPublishable,
  status,
  desiredStatus = 'active',
  onDesiredStatusChange,
  isNewProduct = false,
  onSaveDraft,
  onPublish,
  savingDraft,
  publishing,
  isDirty = false,
  isServerAuthoritative = false,
  disabled,
}: SectionReviewProps) {
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Revisão e Publicação</h2>
          <p className="text-sm text-muted-foreground">
            Confira o checklist de qualidade antes de publicar o item no cardápio online da sua loja.
          </p>
        </div>

        {isServerAuthoritative && !isDirty ? (
          <span className="flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            <ShieldCheck className="h-4 w-4" />
            Validado pelo Servidor
          </span>
        ) : (
          <span className="rounded-full bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-700 dark:text-amber-400">
            Validação Preliminar da Interface
          </span>
        )}
      </div>

      {/* Unsaved Changes Notice */}
      {isDirty && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-amber-800 dark:text-amber-300">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
          <div className="text-sm">
            <p className="font-semibold">Existem alterações locais não salvas no servidor</p>
            <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400/90">
              Para garantir integridade, a validação autoritativa e a publicação exigem que as alterações sejam salvas primeiro. Clique em "Salvar alterações" abaixo antes de publicar.
            </p>
          </div>
        </div>
      )}

      {/* Readiness Status Banner */}
      {!isDirty && isPublishable ? (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" />
          <div className="text-sm">
            <p className="font-semibold">Produto pronto para publicação!</p>
            <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-400/90">
              Todas as informações obrigatórias foram preenchidas e validadas pelo servidor. Você pode publicá-lo agora com segurança.
            </p>
          </div>
        </div>
      ) : !isPublishable ? (
        <div className="flex items-start gap-3 rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-destructive">
          <AlertCircle className="h-5 w-5 shrink-0 text-destructive mt-0.5" />
          <div className="text-sm">
            <p className="font-semibold">Existem itens pendentes para a publicação</p>
            <p className="mt-0.5 text-xs">
              Resolva as pendências destacadas em vermelho abaixo antes de disponibilizar o item para os clientes. Você ainda pode salvar o rascunho a qualquer momento.
            </p>
          </div>
        </div>
      ) : null}

      {/* Checklist Items */}
      <div className="rounded-xl border border-border bg-card divide-y divide-border">
        {checks.map(check => {
          const Icon =
            check.status === 'ok'
              ? CheckCircle2
              : check.status === 'warning'
              ? AlertTriangle
              : AlertCircle;

          const colorClasses =
            check.status === 'ok'
              ? 'text-emerald-600 dark:text-emerald-400'
              : check.status === 'warning'
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-destructive';

          const bgClasses =
            check.status === 'ok'
              ? 'bg-emerald-500/10'
              : check.status === 'warning'
              ? 'bg-amber-500/10'
              : 'bg-destructive/10';

          return (
            <div key={check.id} className="flex items-start gap-3.5 p-4 transition-colors hover:bg-muted/10">
              <div className={`rounded-full p-1.5 ${bgClasses} ${colorClasses} shrink-0 mt-0.5`}>
                <Icon className="h-4 w-4" />
              </div>

              <div className="flex-1 space-y-0.5">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold text-foreground">{check.label}</p>
                  <span
                    className={`text-[10px] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 ${
                      check.status === 'ok'
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : check.status === 'warning'
                        ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                        : 'bg-destructive/10 text-destructive'
                    }`}
                  >
                    {check.status === 'ok'
                      ? 'Concluído'
                      : check.status === 'warning'
                      ? 'Recomendado'
                      : 'Bloqueante'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">{check.message}</p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Summary and Publication Actions */}
      <div className="rounded-xl border border-border bg-muted/20 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-2">
            <p className="text-sm font-bold text-foreground">
              {isNewProduct ? 'Publicação ao salvar' : <>Situação atual: <span className="uppercase text-xs font-semibold text-primary">{status}</span></>}
            </p>
            <p className="text-xs text-muted-foreground">
              {desiredStatus === 'active'
                ? 'O produto ficará disponível no cardápio assim que você clicar em Salvar produto.'
                : desiredStatus === 'inactive'
                ? 'O produto permanecerá inativo e oculto do cardápio até ser reativado.'
                : 'O produto será salvo como rascunho e não ficará visível para os clientes até ser publicado.'}
            </p>
            {onDesiredStatusChange && (
              <div className="flex flex-wrap gap-3 pt-1 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="product-desired-status"
                    checked={desiredStatus === 'active'}
                    onChange={() => onDesiredStatusChange('active')}
                    disabled={disabled || savingDraft || publishing}
                  />
                  <span>Publicar no cardápio (Ativo)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="product-desired-status"
                    checked={desiredStatus === 'draft'}
                    onChange={() => onDesiredStatusChange('draft')}
                    disabled={disabled || savingDraft || publishing}
                  />
                  <span>Manter como rascunho</span>
                </label>
                {status === 'inactive' && (
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="product-desired-status"
                      checked={desiredStatus === 'inactive'}
                      onChange={() => onDesiredStatusChange('inactive')}
                      disabled={disabled || savingDraft || publishing}
                    />
                    <span>Manter inativo</span>
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onSaveDraft}
              disabled={disabled || savingDraft || publishing}
              className="gap-2"
            >
              <Save className="h-4 w-4" />
              {savingDraft ? 'Salvando...' : 'Salvar como rascunho'}
            </Button>

            <Button
              type="button"
              onClick={onPublish}
              disabled={disabled || (desiredStatus === 'active' && !isPublishable) || publishing || savingDraft}
              className="gap-2"
            >
              <Globe className="h-4 w-4" />
              {publishing ? 'Salvando...' : 'Salvar produto'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

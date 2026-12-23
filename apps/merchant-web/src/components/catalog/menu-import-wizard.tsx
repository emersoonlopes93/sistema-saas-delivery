'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  FileUp,
  Info,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  generateMenuImportCsvTemplate,
  MENU_IMPORT_LIMITATIONS_NOTICE,
  MENU_IMPORT_MAX_FILE_BYTES,
  MENU_IMPORT_MAX_ROWS,
  parseMenuImportPriceToCents,
  type MenuImportColumnMapping,
  type MenuImportCommitResponse,
  type MenuImportDuplicatePolicy,
  type MenuImportHistoryItem,
  type MenuImportPreviewResponse,
  type MenuImportPreviewRow,
  type MenuImportPublishMode,
  type MenuImportRowIssue,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { Badge, Button, Card, CardContent, Input, Label } from '@saas/ui';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

type WizardStep = 'upload' | 'mapping' | 'review' | 'result';
type ReviewFilter = 'all' | 'ready' | 'duplicate' | 'error';

interface EditableRow extends MenuImportPreviewRow {
  duplicateResolution?: MenuImportDuplicatePolicy;
  edited?: boolean;
}

const MAPPING_FIELDS: Array<{
  key: keyof MenuImportColumnMapping;
  label: string;
  required: boolean;
  hint: string;
}> = [
  { key: 'category', label: 'Categoria', required: true, hint: 'Ex.: Lanches, Bebidas, Sobremesas' },
  { key: 'name', label: 'Nome do produto', required: true, hint: 'Ex.: X-Burger Clássico' },
  { key: 'price', label: 'Preço', required: true, hint: 'Ex.: 29,90 ou R$ 29,90' },
  { key: 'description', label: 'Descrição', required: false, hint: 'Ingredientes ou detalhes do item' },
  { key: 'available', label: 'Disponibilidade na loja', required: false, hint: 'Sim / Não (padrão: disponível)' },
  { key: 'internalCode', label: 'Código / SKU', required: false, hint: 'Opcional, para controle interno' },
];

function centsToInputText(cents: number | null): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

function generateClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `imp-${crypto.randomUUID()}`;
  }
  return `imp-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function revalidateEditableRow(row: EditableRow): EditableRow {
  const errors: MenuImportRowIssue[] = [];
  const category = row.category.trim();
  const name = row.name.trim();
  const description = row.description?.trim() || null;
  const internalCode = row.internalCode?.trim() || null;

  if (!category) {
    errors.push({ field: 'category', message: 'Informe a categoria do produto.' });
  } else if (category.length < 2) {
    errors.push({ field: 'category', message: 'A categoria deve ter pelo menos 2 caracteres.' });
  } else if (category.length > 120) {
    errors.push({ field: 'category', message: 'A categoria deve ter no máximo 120 caracteres.' });
  }

  if (!name) {
    errors.push({ field: 'name', message: 'Informe o nome do produto.' });
  } else if (name.length < 2) {
    errors.push({ field: 'name', message: 'O nome do produto deve ter pelo menos 2 caracteres.' });
  } else if (name.length > 120) {
    errors.push({ field: 'name', message: 'O nome do produto deve ter no máximo 120 caracteres.' });
  }

  const priceCents = parseMenuImportPriceToCents(row.priceRaw);
  if (!row.priceRaw.trim()) {
    errors.push({ field: 'price', message: 'Informe o preço do produto.' });
  } else if (priceCents === null) {
    errors.push({ field: 'price', message: 'Preço inválido. Use um valor como 29,90.' });
  }

  if (description && description.length > 4000) {
    errors.push({ field: 'description', message: 'A descrição deve ter no máximo 4.000 caracteres.' });
  }

  if (internalCode && internalCode.length > 100) {
    errors.push({ field: 'internalCode', message: 'O código/SKU deve ter no máximo 100 caracteres.' });
  }

  const status = errors.length > 0 ? 'error' : row.duplicate ? 'duplicate' : 'ready';
  return {
    ...row,
    category,
    name,
    description,
    internalCode,
    priceCents,
    errors,
    status,
  };
}

export function MenuImportWizard() {
  const { assisted, tenantId, storeId, stores, catalogEnabled, loading, can } = useMerchantAdmin();

  const canImport =
    catalogEnabled &&
    !assisted &&
    can(Permissions.CATALOG_CREATE) &&
    can(Permissions.CATALOG_UPDATE);

  const activeStoreName =
    stores.find((s) => s.id === storeId)?.name || 'Unidade ativa';

  const [step, setStep] = React.useState<WizardStep>('upload');
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const [preview, setPreview] = React.useState<MenuImportPreviewResponse | null>(null);
  const [mapping, setMapping] = React.useState<MenuImportColumnMapping>({
    category: null,
    name: null,
    price: null,
    description: null,
    available: null,
    internalCode: null,
  });
  const [rows, setRows] = React.useState<EditableRow[]>([]);
  const [filter, setFilter] = React.useState<ReviewFilter>('all');
  const [editingRowNumber, setEditingRowNumber] = React.useState<number | null>(null);
  const [editDraft, setEditDraft] = React.useState<{
    category: string;
    name: string;
    priceRaw: string;
    description: string;
    available: boolean;
    internalCode: string;
  } | null>(null);

  const [duplicatePolicy, setDuplicatePolicy] = React.useState<MenuImportDuplicatePolicy>('skip');
  const [publishMode, setPublishMode] = React.useState<MenuImportPublishMode>('draft');
  const [idempotencyKey, setIdempotencyKey] = React.useState<string>(() => generateClientIdempotencyKey());
  const [result, setResult] = React.useState<MenuImportCommitResponse | null>(null);

  const [busy, setBusy] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [history, setHistory] = React.useState<MenuImportHistoryItem[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Carrega histórico recente da loja
  const loadHistory = React.useCallback(async () => {
    if (!tenantId || !storeId || !catalogEnabled || !can(Permissions.CATALOG_VIEW)) return;
    try {
      const res = await apiClient<{ items: MenuImportHistoryItem[] }>('/catalog/import/history', {
        tenantId,
        storeId,
      });
      setHistory(Array.isArray(res.items) ? res.items : []);
    } catch {
      // Histórico é informativo; falha silenciosa sem poluir a tela
    }
  }, [tenantId, storeId, catalogEnabled, can]);

  React.useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // Limpa estado se o lojista trocar de unidade/empresa
  React.useEffect(() => {
    setStep('upload');
    setSelectedFile(null);
    setPreview(null);
    setRows([]);
    setResult(null);
    setErrorMessage(null);
    setStatusMessage(null);
    setEditingRowNumber(null);
    setEditDraft(null);
    setIdempotencyKey(generateClientIdempotencyKey());
  }, [tenantId, storeId]);

  const handleDownloadTemplate = () => {
    const csv = generateMenuImportCsvTemplate();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'modelo-cardapio-pedehub.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatusMessage('Planilha-modelo baixada. Preencha seus produtos e envie o arquivo CSV aqui.');
  };

  const requestServerPreview = async (
    file: File,
    overrideMapping?: MenuImportColumnMapping,
    targetStep: 'mapping' | 'review' = 'mapping',
  ) => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (overrideMapping) {
        formData.append('columnMapping', JSON.stringify(overrideMapping));
      }
      const data = await apiClient<MenuImportPreviewResponse>('/catalog/import/preview', {
        method: 'POST',
        body: formData,
        tenantId,
        storeId,
      });
      setPreview(data);
      setMapping({
        category: data.mapping.category,
        name: data.mapping.name,
        price: data.mapping.price,
        description: data.mapping.description,
        available: data.mapping.available,
        internalCode: data.mapping.internalCode,
      });
      setRows(data.rows.map((r) => ({ ...r })));
      setIdempotencyKey(generateClientIdempotencyKey());
      setEditingRowNumber(null);
      setEditDraft(null);

      // Se todas as colunas obrigatórias já foram reconhecidas automaticamente na primeira leitura,
      // o usuário ainda pode conferir/ajustar o mapeamento ou seguir direto para a prévia.
      const hasRequiredMapped = Boolean(data.mapping.category && data.mapping.name && data.mapping.price);
      if (targetStep === 'mapping' && hasRequiredMapped && !overrideMapping) {
        setStep('review');
        setStatusMessage('Colunas identificadas automaticamente. Confira os produtos antes de importar.');
      } else {
        setStep(targetStep);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível ler o arquivo enviado. Verifique se está no formato CSV UTF-8.';
      setErrorMessage(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleFileChosen = (file: File | null | undefined) => {
    if (!file) return;
    setErrorMessage(null);
    setStatusMessage(null);
    if (file.size === 0) {
      setErrorMessage('O arquivo selecionado está vazio.');
      return;
    }
    if (file.size > MENU_IMPORT_MAX_FILE_BYTES) {
      setErrorMessage('O arquivo ultrapassa o limite de 2 MB. Divida em planilhas menores.');
      return;
    }
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.csv') && !lowerName.endsWith('.txt')) {
      setErrorMessage('Nesta versão aceitamos apenas arquivos CSV (.csv). No Excel ou Google Sheets, escolha "Salvar como CSV UTF-8".');
      return;
    }
    setSelectedFile(file);
    void requestServerPreview(file, undefined, 'mapping');
  };

  const handleApplyMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) return;
    if (!mapping.category || !mapping.name || !mapping.price) {
      setErrorMessage('Selecione as colunas de Categoria, Nome do produto e Preço para continuar.');
      return;
    }
    await requestServerPreview(selectedFile, mapping, 'review');
  };

  const startEditRow = (row: EditableRow) => {
    setEditingRowNumber(row.rowNumber);
    setEditDraft({
      category: row.category,
      name: row.name,
      priceRaw: row.priceCents !== null ? centsToInputText(row.priceCents) : row.priceRaw,
      description: row.description ?? '',
      available: row.available,
      internalCode: row.internalCode ?? '',
    });
  };

  const saveEditRow = (rowNumber: number) => {
    if (!editDraft) return;
    setRows((prev) =>
      prev.map((row) => {
        if (row.rowNumber !== rowNumber) return row;
        return revalidateEditableRow({
          ...row,
          category: editDraft.category,
          name: editDraft.name,
          priceRaw: editDraft.priceRaw,
          description: editDraft.description.trim() || null,
          available: editDraft.available,
          internalCode: editDraft.internalCode.trim() || null,
          edited: true,
        });
      }),
    );
    setEditingRowNumber(null);
    setEditDraft(null);
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const removeRow = (rowNumber: number) => {
    setRows((prev) => prev.filter((r) => r.rowNumber !== rowNumber));
    if (editingRowNumber === rowNumber) {
      setEditingRowNumber(null);
      setEditDraft(null);
    }
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const setRowDuplicateResolution = (rowNumber: number, policy: MenuImportDuplicatePolicy) => {
    setRows((prev) =>
      prev.map((r) => (r.rowNumber === rowNumber ? { ...r, duplicateResolution: policy } : r)),
    );
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const summaryCounts = React.useMemo(() => {
    const ready = rows.filter((r) => r.status === 'ready').length;
    const duplicate = rows.filter((r) => r.status === 'duplicate').length;
    const error = rows.filter((r) => r.status === 'error').length;
    const willImport = rows.filter((r) => {
      if (r.status === 'error') return false;
      if (r.status === 'ready') return true;
      const eff = r.duplicateResolution ?? duplicatePolicy;
      return eff === 'create_copy';
    }).length;
    return { total: rows.length, ready, duplicate, error, willImport };
  }, [rows, duplicatePolicy]);

  const filteredRows = React.useMemo(() => {
    if (filter === 'all') return rows;
    return rows.filter((r) => r.status === filter);
  }, [rows, filter]);

  const handleConfirmImport = async () => {
    if (!preview || busy) return;
    const submittable = rows.filter((r) => r.status !== 'error' && r.priceCents !== null);
    if (submittable.length === 0) {
      setErrorMessage('Corrija os erros ou adicione pelo menos um produto válido antes de confirmar.');
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    setStatusMessage('Importando seu cardápio com segurança...');

    try {
      const response = await apiClient<MenuImportCommitResponse>('/catalog/import/commit', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          idempotencyKey,
          sourceType: 'csv',
          fileName: preview.fileName,
          fileHash: preview.fileHash,
          duplicatePolicy,
          publishMode,
          items: submittable.map((r) => ({
            rowNumber: r.rowNumber,
            category: r.category,
            name: r.name,
            priceCents: r.priceCents!,
            description: r.description,
            available: r.available,
            internalCode: r.internalCode,
            ...(r.duplicateResolution ? { duplicateResolution: r.duplicateResolution } : {}),
          })),
        }),
      });
      setResult(response);
      setStep('result');
      setStatusMessage(null);
      void loadHistory();
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível concluir a importação agora. Se houve oscilação de internet, tente confirmar novamente sem risco de duplicar.';
      setErrorMessage(msg);
      setStatusMessage(null);
    } finally {
      setBusy(false);
    }
  };

  const resetWizard = () => {
    setStep('upload');
    setSelectedFile(null);
    setPreview(null);
    setRows([]);
    setResult(null);
    setFilter('all');
    setEditingRowNumber(null);
    setEditDraft(null);
    setErrorMessage(null);
    setStatusMessage(null);
    setIdempotencyKey(generateClientIdempotencyKey());
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <PageHeader eyebrow="Cardápio" title="Importar cardápio" description="Carregando permissões da unidade..." />
      </div>
    );
  }

  if (!canImport) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Cardápio"
          title="Importar cardápio"
          description="Cadastre vários produtos de uma vez usando uma planilha CSV."
          action={
            <Link href="/catalog/products">
              <Button variant="outline" size="sm" className="gap-1.5">
                <ArrowLeft className="h-4 w-4" />
                Voltar ao catálogo
              </Button>
            </Link>
          }
        />
        <Card className="border-amber-500/30 bg-amber-500/5">
          <CardContent className="flex items-start gap-3 py-5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1 text-sm">
              <p className="font-semibold text-foreground">
                {assisted
                  ? 'Importação indisponível no modo assistido somente leitura'
                  : 'Você não tem permissão para importar produtos neste cardápio'}
              </p>
              <p className="text-muted-foreground">
                Peça a um administrador ou proprietário da empresa para realizar a importação ou liberar permissão de gerenciamento de catálogo.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-10">
      <PageHeader
        eyebrow="Cardápio"
        title="Importar cardápio"
        description={`Envie uma planilha CSV, confira todos os produtos e confirme antes de salvar · Unidade: ${activeStoreName}`}
        action={
          <Link href="/catalog/products">
            <Button variant="outline" size="sm" className="gap-1.5">
              <ArrowLeft className="h-4 w-4" />
              Voltar aos produtos
            </Button>
          </Link>
        }
      />

      {/* Indicador de etapas */}
      <nav aria-label="Etapas da importação" className="flex flex-wrap items-center gap-2">
        {[
          { id: 'upload', label: '1. Enviar CSV' },
          { id: 'mapping', label: '2. Colunas' },
          { id: 'review', label: '3. Revisar e confirmar' },
          { id: 'result', label: '4. Resultado' },
        ].map((item, idx) => {
          const order = ['upload', 'mapping', 'review', 'result'];
          const currentIdx = order.indexOf(step);
          const isCurrent = step === item.id;
          const isDone = idx < currentIdx;
          return (
            <Badge
              key={item.id}
              variant={isCurrent ? 'default' : isDone ? 'success' : 'secondary'}
              className="gap-1 px-3 py-1 text-xs"
            >
              {isDone && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
              {item.label}
            </Badge>
          );
        })}
      </nav>

      {/* Alertas globais acessíveis */}
      {errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="flex-1">{errorMessage}</div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            aria-label="Fechar aviso de erro"
            className="rounded p-0.5 hover:bg-destructive/15"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2.5 rounded-xl border border-primary/25 bg-primary/5 p-3.5 text-sm text-foreground"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          )}
          <span>{statusMessage}</span>
        </div>
      )}

      {/* ETAPA 1: UPLOAD */}
      {step === 'upload' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardContent className="space-y-5 pt-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-base font-semibold text-foreground">
                    Envie sua planilha de cardápio (CSV)
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Formato aceito nesta versão: arquivo <strong>.csv</strong> (UTF-8), até 2 MB e {MENU_IMPORT_MAX_ROWS} produtos por vez.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadTemplate}
                  className="shrink-0 gap-1.5"
                >
                  <Download className="h-4 w-4" />
                  Baixar planilha-modelo
                </Button>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const dropped = e.dataTransfer.files?.[0];
                  handleFileChosen(dropped);
                }}
                className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${
                  dragActive
                    ? 'border-primary bg-primary/5'
                    : 'border-border bg-muted/20 hover:border-primary/50'
                }`}
              >
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  {busy ? (
                    <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                  ) : (
                    <FileUp className="h-6 w-6" aria-hidden="true" />
                  )}
                </div>
                <p className="text-sm font-medium text-foreground">
                  {busy ? 'Lendo sua planilha...' : 'Toque para escolher o arquivo CSV ou arraste aqui'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Funciona pelo celular e pelo computador. No Excel ou Google Sheets, use “Salvar como CSV (UTF-8)”.
                </p>
                <input
                  ref={fileInputRef}
                  id="menu-import-file-input"
                  type="file"
                  accept=".csv,text/csv"
                  disabled={busy}
                  onChange={(e) => handleFileChosen(e.target.files?.[0])}
                  className="sr-only"
                />
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-4 gap-2"
                >
                  <Upload className="h-4 w-4" />
                  Selecionar arquivo CSV
                </Button>
              </div>

              <div className="rounded-xl border border-border bg-muted/30 p-4 text-xs text-muted-foreground space-y-2">
                <p className="font-semibold text-foreground">O que esta versão importa com segurança:</p>
                <ul className="list-disc space-y-1 pl-4">
                  {MENU_IMPORT_LIMITATIONS_NOTICE.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            </CardContent>
          </Card>

          <div className="space-y-4">
            <Card>
              <CardContent className="space-y-3 pt-5 text-sm">
                <div className="flex items-center gap-2 font-semibold text-foreground">
                  <FileSpreadsheet className="h-4 w-4 text-primary" />
                  <span>Como funciona</span>
                </div>
                <ol className="list-decimal space-y-2 pl-4 text-xs text-muted-foreground">
                  <li>Baixe a planilha-modelo ou use a sua própria planilha em CSV.</li>
                  <li>Confira o mapeamento das colunas e a prévia dos produtos.</li>
                  <li>Corrija preços ou nomes com erro direto na tela antes de confirmar.</li>
                  <li>Escolha se deseja salvar como rascunho ou publicar os itens disponíveis.</li>
                </ol>
              </CardContent>
            </Card>

            <Card className="border-dashed">
              <CardContent className="space-y-2 pt-5 text-xs text-muted-foreground">
                <p className="font-semibold text-foreground">Em breve: mais formas de importar</p>
                <p>
                  Estamos preparando a arquitetura para futuras importações de arquivos de outras plataformas (como iFood e 99Food) e leitura de cardápio físico por foto ou PDF com revisão humana.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* ETAPA 2: MAPEAMENTO DE COLUNAS */}
      {step === 'mapping' && preview && (
        <Card>
          <CardContent className="space-y-5 pt-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Confira as colunas da planilha
                </h2>
                <p className="text-sm text-muted-foreground">
                  Arquivo: <strong>{preview.fileName}</strong> · {preview.summary.totalRows} linha(s) encontrada(s). Indique qual coluna corresponde a cada campo.
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={resetWizard}>
                Trocar arquivo
              </Button>
            </div>

            <form onSubmit={handleApplyMapping} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {MAPPING_FIELDS.map((field) => {
                  const selectedHeader = mapping[field.key] ?? '';
                  const samples = selectedHeader ? preview.sampleValues[selectedHeader] ?? [] : [];
                  return (
                    <div key={field.key} className="rounded-xl border border-border bg-card p-3.5 space-y-2">
                      <Label htmlFor={`map-${field.key}`} required={field.required}>
                        {field.label}
                      </Label>
                      <select
                        id={`map-${field.key}`}
                        value={selectedHeader}
                        onChange={(e) =>
                          setMapping((prev) => ({
                            ...prev,
                            [field.key]: e.target.value || null,
                          }))
                        }
                        className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <option value="">
                          {field.required ? 'Selecione uma coluna...' : 'Não importar este campo'}
                        </option>
                        {preview.headers.map((header) => (
                          <option key={header} value={header}>
                            {header}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs text-muted-foreground">
                        {samples.length > 0
                          ? `Exemplos no arquivo: ${samples.slice(0, 2).join(' · ')}`
                          : field.hint}
                      </p>
                    </div>
                  );
                })}
              </div>

              {preview.unsupportedColumnsNotice.length > 0 && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                  <p className="font-semibold">Colunas não incluídas nesta importação:</p>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {preview.unsupportedColumnsNotice.map((msg) => (
                      <li key={msg}>{msg}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between pt-2">
                <Button type="button" variant="outline" onClick={resetWizard}>
                  Voltar
                </Button>
                <Button type="submit" disabled={busy} className="gap-2">
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Analisar produtos
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* ETAPA 3: PRÉVIA, CORREÇÃO E CONFIRMAÇÃO */}
      {step === 'review' && preview && (
        <div className="space-y-5">
          {/* Resumo em cartões */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">Linhas na lista</p>
                <p className="mt-1 text-2xl font-bold text-foreground">{summaryCounts.total}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">Prontos</p>
                <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                  {summaryCounts.ready}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">Possíveis duplicados</p>
                <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400">
                  {summaryCounts.duplicate}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">Para corrigir</p>
                <p className="mt-1 text-2xl font-bold text-destructive">{summaryCounts.error}</p>
              </CardContent>
            </Card>
          </div>

          {/* Avisos transparentes */}
          {(preview.unsupportedColumnsNotice.length > 0 || preview.summary.newCategoriesCount > 0) && (
            <div className="space-y-2">
              {preview.summary.newCategoriesCount > 0 && (
                <div className="rounded-xl border border-border bg-muted/30 p-3.5 text-xs text-muted-foreground">
                  <strong className="text-foreground">
                    {preview.summary.newCategoriesCount} nova(s) categoria(s) serão criadas:{' '}
                  </strong>
                  {preview.summary.newCategories.join(', ')}
                </div>
              )}
              {preview.unsupportedColumnsNotice.length > 0 && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200">
                  <p className="font-semibold">Atenção antes de confirmar:</p>
                  <ul className="mt-1 list-disc pl-4 space-y-0.5">
                    {preview.unsupportedColumnsNotice.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Barra de filtros + ajuste de colunas */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filtrar produtos da prévia">
              {(
                [
                  { id: 'all', label: `Todos (${summaryCounts.total})` },
                  { id: 'error', label: `Com erro (${summaryCounts.error})` },
                  { id: 'duplicate', label: `Duplicados (${summaryCounts.duplicate})` },
                  { id: 'ready', label: `Prontos (${summaryCounts.ready})` },
                ] as const
              ).map((tab) => (
                <Button
                  key={tab.id}
                  type="button"
                  size="sm"
                  variant={filter === tab.id ? 'primary' : 'outline'}
                  onClick={() => setFilter(tab.id)}
                >
                  {tab.label}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setStep('mapping')}
              >
                Ajustar colunas
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={resetWizard}>
                Trocar arquivo
              </Button>
            </div>
          </div>

          {/* Lista responsiva de linhas */}
          {filteredRows.length === 0 ? (
            <Card>
              <CardContent className="py-8 text-center text-sm text-muted-foreground">
                Nenhum item neste filtro.
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {filteredRows.map((row) => {
                const isEditing = editingRowNumber === row.rowNumber && editDraft !== null;
                const effDup = row.duplicateResolution ?? duplicatePolicy;
                return (
                  <Card
                    key={row.rowNumber}
                    className={
                      row.status === 'error'
                        ? 'border-destructive/40'
                        : row.status === 'duplicate'
                          ? 'border-amber-500/40'
                          : 'border-border'
                    }
                  >
                    <CardContent className="p-4">
                      {isEditing ? (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-muted-foreground">
                              Editando linha {row.rowNumber}
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setEditingRowNumber(null);
                                setEditDraft(null);
                              }}
                            >
                              Cancelar
                            </Button>
                          </div>
                          <div className="grid gap-3 sm:grid-cols-3">
                            <div>
                              <Label htmlFor={`edit-cat-${row.rowNumber}`} required>
                                Categoria
                              </Label>
                              <Input
                                id={`edit-cat-${row.rowNumber}`}
                                value={editDraft.category}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, category: e.target.value })
                                }
                              />
                            </div>
                            <div>
                              <Label htmlFor={`edit-name-${row.rowNumber}`} required>
                                Nome do produto
                              </Label>
                              <Input
                                id={`edit-name-${row.rowNumber}`}
                                value={editDraft.name}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, name: e.target.value })
                                }
                              />
                            </div>
                            <div>
                              <Label htmlFor={`edit-price-${row.rowNumber}`} required>
                                Preço (R$)
                              </Label>
                              <Input
                                id={`edit-price-${row.rowNumber}`}
                                placeholder="29,90"
                                value={editDraft.priceRaw}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, priceRaw: e.target.value })
                                }
                              />
                            </div>
                          </div>
                          <div className="grid gap-3 sm:grid-cols-3">
                            <div className="sm:col-span-2">
                              <Label htmlFor={`edit-desc-${row.rowNumber}`}>Descrição</Label>
                              <Input
                                id={`edit-desc-${row.rowNumber}`}
                                value={editDraft.description}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, description: e.target.value })
                                }
                              />
                            </div>
                            <div>
                              <Label htmlFor={`edit-code-${row.rowNumber}`}>Código / SKU</Label>
                              <Input
                                id={`edit-code-${row.rowNumber}`}
                                value={editDraft.internalCode}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, internalCode: e.target.value })
                                }
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                            <label className="flex items-center gap-2 text-sm text-foreground">
                              <input
                                type="checkbox"
                                checked={editDraft.available}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, available: e.target.checked })
                                }
                                className="h-4 w-4 rounded border-input"
                              />
                              Disponível nesta unidade
                            </label>
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => saveEditRow(row.rowNumber)}
                            >
                              Salvar correção
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-medium text-muted-foreground">
                                Linha {row.rowNumber}
                              </span>
                              {row.status === 'ready' && (
                                <Badge variant="success">Pronto</Badge>
                              )}
                              {row.status === 'duplicate' && (
                                <Badge
                                  variant="outline"
                                  className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                >
                                  Possível duplicado
                                </Badge>
                              )}
                              {row.status === 'error' && (
                                <Badge variant="destructive">Corrigir</Badge>
                              )}
                              <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                                {row.category || 'Sem categoria'}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {row.available ? 'Disponível' : 'Indisponível'}
                              </span>
                              {row.internalCode && (
                                <span className="text-xs text-muted-foreground">
                                  Cód.: {row.internalCode}
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <p className="font-semibold text-foreground">
                                {row.name || '(Sem nome)'}
                              </p>
                              <p className="text-sm font-semibold text-foreground">
                                {row.priceCents !== null
                                  ? formatCurrencyCentsBRL(row.priceCents)
                                  : row.priceRaw || 'Sem preço'}
                              </p>
                            </div>

                            {row.description && (
                              <p className="text-xs text-muted-foreground line-clamp-2">
                                {row.description}
                              </p>
                            )}

                            {row.errors.length > 0 && (
                              <ul className="space-y-0.5 text-xs text-destructive">
                                {row.errors.map((err, i) => (
                                  <li key={`${err.field}-${i}`}>• {err.message}</li>
                                ))}
                              </ul>
                            )}

                            {row.duplicate && (
                              <div className="mt-2 flex flex-col gap-2 rounded-lg bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
                                <span>{row.duplicate.message}</span>
                                <select
                                  aria-label={`Ação para duplicado da linha ${row.rowNumber}`}
                                  value={effDup}
                                  onChange={(e) =>
                                    setRowDuplicateResolution(
                                      row.rowNumber,
                                      e.target.value as MenuImportDuplicatePolicy,
                                    )
                                  }
                                  className="h-8 rounded-md border border-amber-500/40 bg-background px-2 text-xs text-foreground"
                                >
                                  <option value="skip">Ignorar este item</option>
                                  <option value="create_copy">Criar como novo produto</option>
                                </select>
                              </div>
                            )}

                            {row.warnings.length > 0 && (
                              <p className="text-xs text-muted-foreground">
                                {row.warnings.join(' ')}
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => startEditRow(row)}
                              className="gap-1.5"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Corrigir
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => removeRow(row.rowNumber)}
                              aria-label={`Remover linha ${row.rowNumber}`}
                              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}

          {/* Decisões explícitas + confirmação */}
          <Card className="border-primary/30">
            <CardContent className="space-y-5 pt-6">
              <h3 className="text-base font-semibold text-foreground">
                Antes de confirmar a importação
              </h3>

              <div className="grid gap-4 sm:grid-cols-2">
                <fieldset className="space-y-2 rounded-xl border border-border p-4">
                  <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Possíveis duplicados
                  </legend>
                  <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="duplicatePolicy"
                      checked={duplicatePolicy === 'skip'}
                      onChange={() => setDuplicatePolicy('skip')}
                      className="mt-1 h-4 w-4"
                    />
                    <span>
                      <strong className="block text-foreground">Ignorar duplicados (recomendado)</strong>
                      <span className="text-xs text-muted-foreground">
                        Mantém seus produtos atuais intactos e importa apenas os novos.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="duplicatePolicy"
                      checked={duplicatePolicy === 'create_copy'}
                      onChange={() => setDuplicatePolicy('create_copy')}
                      className="mt-1 h-4 w-4"
                    />
                    <span>
                      <strong className="block text-foreground">Criar como novos produtos</strong>
                      <span className="text-xs text-muted-foreground">
                        Cria um novo cadastro separado sem sobrescrever o item atual.
                      </span>
                    </span>
                  </label>
                </fieldset>

                <fieldset className="space-y-2 rounded-xl border border-border p-4">
                  <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Publicação na loja ({activeStoreName})
                  </legend>
                  <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="publishMode"
                      checked={publishMode === 'draft'}
                      onChange={() => setPublishMode('draft')}
                      className="mt-1 h-4 w-4"
                    />
                    <span>
                      <strong className="block text-foreground">Salvar como rascunho (recomendado)</strong>
                      <span className="text-xs text-muted-foreground">
                        Você revisa fotos, complementos e preços antes de liberar para clientes.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="publishMode"
                      checked={publishMode === 'publish_available'}
                      onChange={() => setPublishMode('publish_available')}
                      className="mt-1 h-4 w-4"
                    />
                    <span>
                      <strong className="block text-foreground">Publicar produtos disponíveis</strong>
                      <span className="text-xs text-muted-foreground">
                        Publica nesta unidade apenas os itens marcados como disponíveis na planilha.
                      </span>
                    </span>
                  </label>
                </fieldset>
              </div>

              <div className="rounded-xl bg-muted/40 p-3.5 text-xs text-muted-foreground space-y-1">
                <p>
                  <strong>Como salvamos:</strong> os produtos válidos são importados um a um com segurança. Se alguma linha falhar, as demais já criadas são mantidas e você verá o relatório exato ao final.
                </p>
                {summaryCounts.error > 0 && (
                  <p className="text-destructive font-medium">
                    Existem {summaryCounts.error} linha(s) com erro. Elas não serão importadas a menos que você clique em “Corrigir” acima.
                  </p>
                )}
              </div>

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                <Button type="button" variant="outline" onClick={() => setStep('mapping')} disabled={busy}>
                  Voltar às colunas
                </Button>
                <Button
                  type="button"
                  disabled={busy || summaryCounts.willImport === 0}
                  onClick={handleConfirmImport}
                  className="gap-2"
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Importando...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      Confirmar e importar {summaryCounts.willImport} produto(s)
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* ETAPA 4: RESULTADO */}
      {step === 'result' && result && (
        <div className="space-y-5">
          <Card
            className={
              result.status === 'completed'
                ? 'border-emerald-500/40 bg-emerald-500/5'
                : result.status === 'partial'
                  ? 'border-amber-500/40 bg-amber-500/5'
                  : 'border-destructive/40 bg-destructive/5'
            }
          >
            <CardContent className="space-y-4 pt-6">
              <div className="flex items-start gap-3">
                {result.status === 'completed' ? (
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : result.status === 'partial' ? (
                  <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-amber-600 dark:text-amber-400" />
                ) : (
                  <AlertCircle className="mt-0.5 h-6 w-6 shrink-0 text-destructive" />
                )}
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-foreground">
                    {result.status === 'completed'
                      ? 'Importação concluída com sucesso!'
                      : result.status === 'partial'
                        ? 'Importação concluída com alguns avisos'
                        : 'Não foi possível importar os produtos'}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {result.idempotentReplay
                      ? 'Esta importação já havia sido processada anteriormente. Exibindo o resultado salvo sem criar duplicados.'
                      : result.summary.createdProductsCount > 0
                        ? `Criamos ${result.summary.createdProductsCount} produto(s) no seu catálogo.`
                        : 'Nenhum novo produto foi criado nesta tentativa.'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Categorias criadas</p>
                  <p className="mt-1 text-xl font-bold text-foreground">
                    {result.summary.createdCategoriesCount}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Produtos criados</p>
                  <p className="mt-1 text-xl font-bold text-emerald-600 dark:text-emerald-400">
                    {result.summary.createdProductsCount}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Publicados</p>
                  <p className="mt-1 text-xl font-bold text-primary">
                    {result.summary.publishedProductsCount}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Ignorados</p>
                  <p className="mt-1 text-xl font-bold text-amber-600 dark:text-amber-400">
                    {result.summary.skippedRowsCount}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-xs text-muted-foreground">Não importados</p>
                  <p className="mt-1 text-xl font-bold text-destructive">
                    {result.summary.failedRowsCount}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <Link href="/catalog/products">
                  <Button className="gap-2">
                    Ver meu cardápio
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
                <Button type="button" variant="outline" onClick={resetWizard} className="gap-2">
                  <RefreshCw className="h-4 w-4" />
                  Importar outra planilha
                </Button>
              </div>
            </CardContent>
          </Card>

          {result.rows.length > 0 && (
            <Card>
              <CardContent className="space-y-3 pt-5">
                <h3 className="text-sm font-semibold text-foreground">Detalhes por linha</h3>
                <div className="divide-y divide-border">
                  {result.rows.map((row) => (
                    <div
                      key={`${row.rowNumber}-${row.name}`}
                      className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <span className="text-xs text-muted-foreground mr-2">
                          Linha {row.rowNumber}
                        </span>
                        <span className="font-medium text-foreground">{row.name}</span>
                        <span className="ml-2 text-xs text-muted-foreground">({row.category})</span>
                        <p className="text-xs text-muted-foreground">{row.message}</p>
                      </div>
                      <Badge
                        variant={
                          row.outcome === 'created_published' || row.outcome === 'created_draft'
                            ? 'success'
                            : row.outcome === 'skipped_duplicate'
                              ? 'outline'
                              : 'destructive'
                        }
                        className={
                          row.outcome === 'skipped_duplicate'
                            ? 'w-fit shrink-0 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            : 'w-fit shrink-0'
                        }
                      >
                        {row.outcome === 'created_published'
                          ? 'Publicado'
                          : row.outcome === 'created_draft'
                            ? 'Rascunho'
                            : row.outcome === 'skipped_duplicate'
                              ? 'Ignorado'
                              : 'Não importado'}
                      </Badge>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Histórico recente (apenas na etapa inicial) */}
      {step === 'upload' && history.length > 0 && (
        <Card>
          <CardContent className="space-y-3 pt-5">
            <h3 className="text-sm font-semibold text-foreground">Importações recentes nesta unidade</h3>
            <div className="divide-y divide-border">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-col gap-1 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-foreground">{item.fileName}</p>
                    <p className="text-muted-foreground">
                      {item.createdProductsCount} criado(s) · {item.publishedProductsCount} publicado(s) · {item.skippedRowsCount} ignorado(s) · {item.failedRowsCount} com erro
                    </p>
                  </div>
                  <Badge
                    variant={
                      item.status === 'completed'
                        ? 'success'
                        : item.status === 'partial'
                          ? 'outline'
                          : 'destructive'
                    }
                    className={
                      item.status === 'partial'
                        ? 'w-fit border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'w-fit'
                    }
                  >
                    {item.status === 'completed'
                      ? 'Concluída'
                      : item.status === 'partial'
                        ? 'Parcial'
                        : item.status === 'processing'
                          ? 'Processando'
                          : 'Falhou'}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

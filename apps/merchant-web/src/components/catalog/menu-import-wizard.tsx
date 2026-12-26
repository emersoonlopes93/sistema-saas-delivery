'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  FileUp,
  Info,
  Layers,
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
  MENU_IMPORT_MAX_MEDIA_BYTES,
  MENU_IMPORT_MAX_ROWS,
  MENU_IMPORT_MAX_XLSX_BYTES,
  parseMenuImportPriceToCents,
  type MenuImportCapabilitiesResponse,
  type MenuImportColumnMapping,
  type MenuImportCommitResponse,
  type MenuImportCsvTemplateKind,
  type MenuImportDuplicatePolicy,
  type MenuImportHistoryItem,
  type MenuImportPizzaPricingPolicy,
  type MenuImportPreviewCombo,
  type MenuImportPreviewModifierGroup,
  type MenuImportPreviewPizza,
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
import { getAccessToken } from '@/lib/auth';

type WizardStep = 'upload' | 'mapping' | 'review' | 'result';
type SourceTab = 'spreadsheet' | 'media';
type ReviewFilter = 'all' | 'ready' | 'duplicate' | 'error';

interface EditableRow extends MenuImportPreviewRow {
  duplicateResolution?: MenuImportDuplicatePolicy;
  edited?: boolean;
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

const MAPPING_FIELDS: Array<{
  key: keyof MenuImportColumnMapping;
  label: string;
  required: boolean;
  hint: string;
}> = [
  { key: 'category', label: 'Categoria', required: true, hint: 'Ex.: Lanches, Bebidas, Açaí' },
  { key: 'name', label: 'Nome do produto', required: true, hint: 'Ex.: X-Burger Clássico' },
  {
    key: 'variantName',
    label: 'Tamanho / Variação',
    required: false,
    hint: 'Opcional (ex.: 300ml, 500ml, P, M, G)',
  },
  { key: 'price', label: 'Preço', required: true, hint: 'Ex.: 29,90 ou R$ 29,90' },
  { key: 'description', label: 'Descrição', required: false, hint: 'Ingredientes ou detalhes do item' },
  {
    key: 'available',
    label: 'Disponibilidade na loja',
    required: false,
    hint: 'Sim / Não (padrão: disponível)',
  },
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

function formatPizzaDivisionsLabel(divisions: number[]): string {
  if (divisions.length === 1 && divisions[0] === 1) return 'Somente inteira';
  const max = Math.max(...divisions);
  if (divisions.includes(1)) return `Inteira até ${max} sabores`;
  return `${divisions.join(', ')} sabores`;
}

function comboPricingModeLabel(mode: MenuImportPreviewCombo['pricingMode']): string {
  switch (mode) {
    case 'fixed':
      return 'Preço fixo';
    case 'fixed_plus_surcharges':
      return 'Preço fixo + acréscimos';
    case 'sum_discount_fixed':
      return 'Soma com desconto (R$)';
    case 'sum_discount_percent':
      return 'Soma com desconto (%)';
  }
}

function revalidateEditablePizza(pizza: MenuImportPreviewPizza): MenuImportPreviewPizza {
  const errors: Array<{ field: string; message: string }> = [];
  const category = pizza.category.trim();
  const name = pizza.name.trim();
  if (category.length < 2) errors.push({ field: 'category', message: 'Informe a categoria da pizza.' });
  if (name.length < 2) errors.push({ field: 'name', message: 'Informe o nome da pizza.' });
  if (pizza.sizes.length === 0) errors.push({ field: 'sizes', message: 'Adicione pelo menos um tamanho.' });
  if (pizza.flavors.length === 0) errors.push({ field: 'flavors', message: 'Adicione pelo menos um sabor.' });
  for (const sz of pizza.sizes) {
    const hasPrice = pizza.flavors.some((f) => typeof f.pricesBySize[sz.name] === 'number');
    if (!hasPrice) {
      errors.push({
        field: `size:${sz.name}`,
        message: `Informe o preço de pelo menos um sabor no tamanho "${sz.name}".`,
      });
    }
  }
  const status = errors.length > 0 ? 'error' : pizza.duplicate ? 'duplicate' : 'ready';
  return { ...pizza, category, name, errors, status };
}

function revalidateEditableRow(row: EditableRow): EditableRow {
  const errors: MenuImportRowIssue[] = [];
  const category = row.category.trim();
  const name = row.name.trim();
  const variantName = row.variantName?.trim() || null;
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
    variantName,
    description,
    internalCode,
    priceCents,
    errors,
    uncertainFields: [],
    status,
  };
}

export function MenuImportWizard() {
  const { assisted, assistedEdit, tenantId, storeId, stores, catalogEnabled, loading, can } = useMerchantAdmin();

  const canImport =
    catalogEnabled &&
    !assisted &&
    can(Permissions.CATALOG_CREATE) &&
    can(Permissions.CATALOG_UPDATE);

  const activeStoreName =
    stores.find((s) => s.id === storeId)?.name || 'Unidade ativa';

  const [step, setStep] = React.useState<WizardStep>('upload');
  const [sourceTab, setSourceTab] = React.useState<SourceTab>('spreadsheet');
  const [capabilities, setCapabilities] = React.useState<MenuImportCapabilitiesResponse | null>(null);
  const [mediaConsent, setMediaConsent] = React.useState(false);

  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [selectedSheet, setSelectedSheet] = React.useState<string>('');
  const [dragActive, setDragActive] = React.useState(false);
  const [preview, setPreview] = React.useState<MenuImportPreviewResponse | null>(null);
  const [mapping, setMapping] = React.useState<MenuImportColumnMapping>({
    category: null,
    name: null,
    variantName: null,
    price: null,
    description: null,
    available: null,
    internalCode: null,
  });
  const [rows, setRows] = React.useState<EditableRow[]>([]);
  const [modifierGroups, setModifierGroups] = React.useState<MenuImportPreviewModifierGroup[]>([]);
  const [pizzas, setPizzas] = React.useState<MenuImportPreviewPizza[]>([]);
  const [combos, setCombos] = React.useState<MenuImportPreviewCombo[]>([]);
  const [dismissPizzeriaBanner, setDismissPizzeriaBanner] = React.useState(false);
  const [filter, setFilter] = React.useState<ReviewFilter>('all');
  const [editingRowNumber, setEditingRowNumber] = React.useState<number | null>(null);
  const [editDraft, setEditDraft] = React.useState<{
    category: string;
    name: string;
    variantName: string;
    priceRaw: string;
    description: string;
    available: boolean;
    internalCode: string;
  } | null>(null);

  const [duplicatePolicy, setDuplicatePolicy] = React.useState<MenuImportDuplicatePolicy>('skip');
  const [publishMode, setPublishMode] = React.useState<MenuImportPublishMode>('draft');
  const [idempotencyKey, setIdempotencyKey] = React.useState<string>(() =>
    generateClientIdempotencyKey(),
  );
  const [result, setResult] = React.useState<MenuImportCommitResponse | null>(null);

  const [busy, setBusy] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [history, setHistory] = React.useState<MenuImportHistoryItem[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const mediaInputRef = React.useRef<HTMLInputElement>(null);

  const loadMeta = React.useCallback(async () => {
    if (!tenantId || !storeId || !catalogEnabled || !can(Permissions.CATALOG_VIEW)) return;
    try {
      const [capRes, histRes] = await Promise.all([
        apiClient<MenuImportCapabilitiesResponse>('/catalog/import/capabilities', {
          tenantId,
          storeId,
        }).catch(() => null),
        apiClient<{ items: MenuImportHistoryItem[] }>('/catalog/import/history', {
          tenantId,
          storeId,
        }).catch(() => null),
      ]);
      if (capRes) setCapabilities(capRes);
      if (histRes && Array.isArray(histRes.items)) setHistory(histRes.items);
    } catch {
      // Metadados opcionais; não bloqueiam a tela
    }
  }, [tenantId, storeId, catalogEnabled, can]);

  React.useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  React.useEffect(() => {
    setStep('upload');
    setSelectedFile(null);
    setSelectedSheet('');
    setPreview(null);
    setRows([]);
    setModifierGroups([]);
    setPizzas([]);
    setCombos([]);
    setDismissPizzeriaBanner(false);
    setResult(null);
    setErrorMessage(null);
    setStatusMessage(null);
    setEditingRowNumber(null);
    setEditDraft(null);
    setMediaConsent(false);
    setIdempotencyKey(generateClientIdempotencyKey());
  }, [tenantId, storeId]);

  const handleDownloadCsvTemplate = (kind: MenuImportCsvTemplateKind = 'products') => {
    const csv = generateMenuImportCsvTemplate(kind);
    const filename =
      kind === 'pizzas'
        ? 'modelo-pizzas-pedehub.csv'
        : kind === 'combos'
          ? 'modelo-combos-pedehub.csv'
          : 'modelo-cardapio-pedehub.csv';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatusMessage(
      kind === 'pizzas'
        ? 'Planilha modelo CSV de Pizzas baixada. Preencha tamanhos, divisões e sabores e envie aqui.'
        : kind === 'combos'
          ? 'Planilha modelo CSV de Combos baixada. Preencha etapas e produtos e envie aqui.'
          : 'Planilha modelo CSV baixada. Preencha seus produtos e envie o arquivo aqui.',
    );
  };

  const handleDownloadXlsxTemplate = async () => {
    setErrorMessage(null);
    setStatusMessage('Preparando planilha modelo em Excel (.xlsx)...');
    try {
      const res = assistedEdit
        ? await fetch('/api/assistance/edit-import?action=template&format=xlsx', {
            method: 'GET',
            credentials: 'same-origin',
            cache: 'no-store',
          })
        : await (async () => {
            const token = await getAccessToken();
            return fetch(`${API_URL}/catalog/import/template?format=xlsx`, {
              method: 'GET',
              headers: {
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
                ...(storeId ? { 'x-store-id': storeId } : {}),
              },
            });
          })();
      if (!res.ok) {
        throw new Error('Não foi possível baixar o modelo Excel agora. Tente o modelo CSV.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'modelo-cardapio-pedehub.xlsx';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setStatusMessage(
        'Planilha modelo Excel (.xlsx) baixada com abas de Cardápio, Complementos e Instruções.',
      );
    } catch (err) {
      setStatusMessage(null);
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível baixar o modelo Excel agora. Tente novamente.',
      );
    }
  };

  const requestServerPreview = async (
    file: File,
    overrideMapping?: MenuImportColumnMapping,
    sheetName?: string,
    targetStep: 'mapping' | 'review' = 'mapping',
  ) => {
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage('Lendo sua planilha com segurança...');
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (overrideMapping) {
        formData.append('columnMapping', JSON.stringify(overrideMapping));
      }
      if (sheetName) {
        formData.append('sheetName', sheetName);
      }
      const data = await apiClient<MenuImportPreviewResponse>('/catalog/import/preview', {
        method: 'POST',
        body: formData,
        tenantId,
        storeId,
      });
      setPreview(data);
      setSelectedSheet(data.selectedSheet ?? '');
      setMapping({
        category: data.mapping.category,
        name: data.mapping.name,
        variantName: data.mapping.variantName ?? null,
        price: data.mapping.price,
        description: data.mapping.description,
        available: data.mapping.available,
        internalCode: data.mapping.internalCode,
      });
      setRows(data.rows.map((r) => ({ ...r })));
      setModifierGroups(data.modifierGroups ? [...data.modifierGroups] : []);
      setPizzas(data.pizzas ? [...data.pizzas] : []);
      setCombos(data.combos ? [...data.combos] : []);
      setDismissPizzeriaBanner(false);
      setIdempotencyKey(generateClientIdempotencyKey());
      setEditingRowNumber(null);
      setEditDraft(null);

      const hasStructuredOnly =
        data.rows.length === 0 &&
        ((data.pizzas?.length ?? 0) > 0 || (data.combos?.length ?? 0) > 0);
      const hasRequiredMapped = Boolean(data.mapping.category && data.mapping.name && data.mapping.price);
      if (targetStep === 'mapping' && (hasRequiredMapped || hasStructuredOnly) && !overrideMapping) {
        setStep('review');
        setStatusMessage(
          hasStructuredOnly
            ? 'Estrutura de pizzas/combos identificada automaticamente. Confira os dados antes de importar.'
            : data.sheets && data.sheets.length > 1
              ? `Aba "${data.selectedSheet}" lida automaticamente. Você pode trocar de aba ou ajustar as colunas se precisar.`
              : 'Colunas identificadas automaticamente. Confira os produtos antes de importar.',
        );
      } else {
        setStep(targetStep);
        setStatusMessage(null);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível ler o arquivo enviado. Verifique se está no formato Excel (.xlsx) ou CSV UTF-8.';
      setErrorMessage(msg);
      setStatusMessage(null);
    } finally {
      setBusy(false);
    }
  };

  const handleSpreadsheetChosen = (file: File | null | undefined) => {
    if (!file) return;
    setErrorMessage(null);
    setStatusMessage(null);
    if (file.size === 0) {
      setErrorMessage('O arquivo selecionado está vazio.');
      return;
    }
    const lowerName = file.name.toLowerCase();
    const isXlsx = lowerName.endsWith('.xlsx');
    const isCsv = lowerName.endsWith('.csv') || lowerName.endsWith('.txt');
    if (!isXlsx && !isCsv) {
      setErrorMessage(
        'Escolha uma planilha Excel (.xlsx) ou CSV (.csv). Para fotos ou PDF, use a aba "Foto ou PDF".',
      );
      return;
    }
    const maxLimit = isXlsx ? MENU_IMPORT_MAX_XLSX_BYTES : MENU_IMPORT_MAX_FILE_BYTES;
    if (file.size > maxLimit) {
      const maxMb = Math.round(maxLimit / (1024 * 1024));
      setErrorMessage(`O arquivo ultrapassa o limite de ${maxMb} MB. Divida em planilhas menores.`);
      return;
    }
    setSelectedFile(file);
    void requestServerPreview(file, undefined, undefined, 'mapping');
  };

  const handleMediaChosen = async (file: File | null | undefined) => {
    if (!file) return;
    setErrorMessage(null);
    setStatusMessage(null);
    if (!mediaConsent) {
      setErrorMessage('Marque a caixa de confirmação antes de enviar a foto ou o PDF.');
      return;
    }
    if (file.size === 0) {
      setErrorMessage('O arquivo selecionado está vazio.');
      return;
    }
    if (file.size > MENU_IMPORT_MAX_MEDIA_BYTES) {
      setErrorMessage('O arquivo ultrapassa o limite de 10 MB.');
      return;
    }

    setBusy(true);
    setStatusMessage('Lendo seu cardápio... Isso pode levar alguns segundos.');
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('externalProcessingConsent', 'true');
      const data = await apiClient<MenuImportPreviewResponse>('/catalog/import/preview-media', {
        method: 'POST',
        body: formData,
        tenantId,
        storeId,
      });
      setPreview(data);
      setRows(data.rows.map((r) => ({ ...r })));
      setModifierGroups(data.modifierGroups ? [...data.modifierGroups] : []);
      setPizzas(data.pizzas ? [...data.pizzas] : []);
      setCombos(data.combos ? [...data.combos] : []);
      setDismissPizzeriaBanner(false);
      setIdempotencyKey(generateClientIdempotencyKey());
      setEditingRowNumber(null);
      setEditDraft(null);
      setStep('review');
      setStatusMessage(
        'Leitura concluída! Confira todos os itens, preços e tamanhos com atenção antes de confirmar.',
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error && err.message
          ? err.message
          : 'Não foi possível ler o cardápio agora. Tente uma foto mais nítida ou use uma planilha.',
      );
      setStatusMessage(null);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) return;
    if (!mapping.category || !mapping.name || !mapping.price) {
      setErrorMessage('Selecione as colunas de Categoria, Nome do produto e Preço para continuar.');
      return;
    }
    await requestServerPreview(selectedFile, mapping, selectedSheet || undefined, 'review');
  };

  const handleChangeSheet = async (nextSheet: string) => {
    if (!selectedFile || !nextSheet || nextSheet === selectedSheet) return;
    setSelectedSheet(nextSheet);
    await requestServerPreview(selectedFile, undefined, nextSheet, 'mapping');
  };

  const startEditRow = (row: EditableRow) => {
    setEditingRowNumber(row.rowNumber);
    setEditDraft({
      category: row.category,
      name: row.name,
      variantName: row.variantName ?? '',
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
          variantName: editDraft.variantName.trim() || null,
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

  const removeModifierGroup = (groupId: string) => {
    setModifierGroups((prev) => prev.filter((g) => g.id !== groupId));
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const removePizza = (pizzaId: string) => {
    setPizzas((prev) => prev.filter((p) => p.id !== pizzaId));
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const updatePizzaField = (
    pizzaId: string,
    patch: Partial<Pick<MenuImportPreviewPizza, 'name' | 'category' | 'pricingPolicy' | 'available'>>,
  ) => {
    setPizzas((prev) =>
      prev.map((p) => (p.id === pizzaId ? revalidateEditablePizza({ ...p, ...patch }) : p)),
    );
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const updatePizzaFlavorPrice = (
    pizzaId: string,
    flavorIndex: number,
    sizeName: string,
    rawValue: string,
  ) => {
    const trimmed = rawValue.trim();
    const parsed = trimmed ? parseMenuImportPriceToCents(trimmed) : null;
    setPizzas((prev) =>
      prev.map((p) => {
        if (p.id !== pizzaId) return p;
        const nextFlavors = p.flavors.map((f, idx) =>
          idx === flavorIndex
            ? { ...f, pricesBySize: { ...f.pricesBySize, [sizeName]: parsed } }
            : f,
        );
        return revalidateEditablePizza({ ...p, flavors: nextFlavors });
      }),
    );
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const removePizzaFlavor = (pizzaId: string, flavorIndex: number) => {
    setPizzas((prev) =>
      prev.map((p) => {
        if (p.id !== pizzaId) return p;
        return revalidateEditablePizza({
          ...p,
          flavors: p.flavors.filter((_, idx) => idx !== flavorIndex),
        });
      }),
    );
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const removeCombo = (comboId: string) => {
    setCombos((prev) => prev.filter((c) => c.id !== comboId));
    setIdempotencyKey(generateClientIdempotencyKey());
  };

  const canImportStructured = preview?.structuredAccess?.canImportPizzas !== false;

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
    const willImportSimple = rows.filter((r) => {
      if (r.status === 'error') return false;
      if (r.status === 'ready') return true;
      const eff = r.duplicateResolution ?? duplicatePolicy;
      return eff === 'create_copy';
    }).length;
    const willImportPizzas = canImportStructured
      ? pizzas.filter(
          (p) =>
            p.status !== 'error' &&
            (p.status === 'ready' || (p.duplicateResolution ?? duplicatePolicy) === 'create_copy'),
        ).length
      : 0;
    const willImportCombos = canImportStructured
      ? combos.filter(
          (c) =>
            c.status !== 'error' &&
            (c.status === 'ready' || (c.duplicateResolution ?? duplicatePolicy) === 'create_copy'),
        ).length
      : 0;
    return {
      total: rows.length,
      ready,
      duplicate,
      error,
      willImportSimple,
      willImportPizzas,
      willImportCombos,
      willImport: willImportSimple + willImportPizzas + willImportCombos,
    };
  }, [rows, pizzas, combos, duplicatePolicy, canImportStructured]);

  const filteredRows = React.useMemo(() => {
    if (filter === 'all') return rows;
    return rows.filter((r) => r.status === filter);
  }, [rows, filter]);

  const handleConfirmImport = async () => {
    if (!preview || busy) return;
    const submittable = rows.filter((r) => r.status !== 'error' && r.priceCents !== null);
    const submittablePizzas = canImportStructured
      ? pizzas.filter((p) => p.status !== 'error')
      : [];
    const submittableCombos = canImportStructured
      ? combos.filter((c) => c.status !== 'error')
      : [];

    if (
      submittable.length === 0 &&
      submittablePizzas.length === 0 &&
      submittableCombos.length === 0
    ) {
      setErrorMessage(
        'Corrija os erros ou adicione pelo menos um produto, pizza ou combo válido antes de confirmar.',
      );
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    setStatusMessage('Salvando seu cardápio com segurança...');

    try {
      const response = await apiClient<MenuImportCommitResponse>('/catalog/import/commit', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          idempotencyKey,
          sourceType: preview.sourceType,
          fileName: preview.fileName,
          fileHash: preview.fileHash,
          duplicatePolicy,
          publishMode,
          items: submittable.map((r) => ({
            rowNumber: r.rowNumber,
            category: r.category,
            name: r.name,
            variantName: r.variantName ?? null,
            priceCents: r.priceCents!,
            description: r.description,
            available: r.available,
            internalCode: r.internalCode,
            ...(r.duplicateResolution ? { duplicateResolution: r.duplicateResolution } : {}),
          })),
          ...(modifierGroups.length > 0
            ? {
                modifierGroups: modifierGroups.map((g) => ({
                  name: g.name,
                  description: g.description ?? null,
                  required: g.required,
                  minQuantity: g.minQuantity,
                  maxQuantity: g.maxQuantity,
                  freeQuantity: g.freeQuantity,
                  maxPerOption: g.maxPerOption,
                  linkedProductNames: g.linkedProductNames,
                  options: g.options,
                })),
              }
            : {}),
          ...(submittablePizzas.length > 0
            ? {
                pizzas: submittablePizzas.map((p) => ({
                  id: p.id,
                  category: p.category,
                  name: p.name,
                  description: p.description ?? null,
                  available: p.available,
                  pricingPolicy: p.pricingPolicy,
                  sizes: p.sizes,
                  flavors: p.flavors,
                  ...(p.duplicateResolution ? { duplicateResolution: p.duplicateResolution } : {}),
                })),
              }
            : {}),
          ...(submittableCombos.length > 0
            ? {
                combos: submittableCombos.map((c) => ({
                  id: c.id,
                  category: c.category,
                  name: c.name,
                  description: c.description ?? null,
                  available: c.available,
                  pricingMode: c.pricingMode,
                  basePriceCents: c.basePriceCents,
                  discountValue: c.discountValue,
                  groups: c.groups,
                  ...(c.duplicateResolution ? { duplicateResolution: c.duplicateResolution } : {}),
                })),
              }
            : {}),
        }),
      });
      setResult(response);
      setStep('result');
      setStatusMessage(null);
      void loadMeta();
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
    setSelectedSheet('');
    setPreview(null);
    setRows([]);
    setModifierGroups([]);
    setPizzas([]);
    setCombos([]);
    setDismissPizzeriaBanner(false);
    setResult(null);
    setFilter('all');
    setEditingRowNumber(null);
    setEditDraft(null);
    setErrorMessage(null);
    setStatusMessage(null);
    setIdempotencyKey(generateClientIdempotencyKey());
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (mediaInputRef.current) mediaInputRef.current.value = '';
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
          description="Cadastre categorias, produtos, variações e complementos em poucos passos."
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

  const photoPdfEnabled = capabilities?.formats.photoPdf ?? false;

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-10">
      <PageHeader
        eyebrow="Cardápio"
        title="Importar cardápio"
        description={`Envie uma planilha Excel (.xlsx) ou CSV, confira todos os itens e confirme antes de salvar · Unidade: ${activeStoreName}`}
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
          { id: 'upload', label: '1. Enviar arquivo' },
          { id: 'mapping', label: '2. Abas e colunas' },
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
              {/* Seletor de origem */}
              <div className="flex flex-wrap gap-2" role="tablist" aria-label="Tipo de arquivo do cardápio">
                <Button
                  type="button"
                  size="sm"
                  role="tab"
                  aria-selected={sourceTab === 'spreadsheet'}
                  variant={sourceTab === 'spreadsheet' ? 'primary' : 'outline'}
                  onClick={() => {
                    setSourceTab('spreadsheet');
                    setErrorMessage(null);
                  }}
                  className="gap-1.5"
                >
                  <FileSpreadsheet className="h-4 w-4" />
                  Planilha (Excel ou CSV)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  role="tab"
                  aria-selected={sourceTab === 'media'}
                  variant={sourceTab === 'media' ? 'primary' : 'outline'}
                  onClick={() => {
                    setSourceTab('media');
                    setErrorMessage(null);
                  }}
                  className="gap-1.5"
                >
                  <Camera className="h-4 w-4" />
                  Foto ou PDF do cardápio
                </Button>
              </div>

              {sourceTab === 'spreadsheet' ? (
                <>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h2 className="text-base font-semibold text-foreground">
                        Envie sua planilha de cardápio
                      </h2>
                      <p className="text-sm text-muted-foreground">
                        Aceita <strong>Excel (.xlsx)</strong> até 5 MB ou <strong>CSV (.csv)</strong> até 2 MB, com até {MENU_IMPORT_MAX_ROWS} linhas.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleDownloadXlsxTemplate}
                        className="shrink-0 gap-1.5"
                      >
                        <Download className="h-4 w-4" />
                        Modelo Excel completo (.xlsx)
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleDownloadCsvTemplate('products')}
                        className="shrink-0 gap-1.5"
                      >
                        <Download className="h-4 w-4" />
                        CSV Produtos
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleDownloadCsvTemplate('pizzas')}
                        className="shrink-0 gap-1.5"
                      >
                        <Download className="h-4 w-4" />
                        CSV Pizzas
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleDownloadCsvTemplate('combos')}
                        className="shrink-0 gap-1.5"
                      >
                        <Download className="h-4 w-4" />
                        CSV Combos
                      </Button>
                    </div>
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
                      handleSpreadsheetChosen(e.dataTransfer.files?.[0]);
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
                      {busy
                        ? 'Lendo sua planilha...'
                        : 'Toque para escolher Excel (.xlsx) ou CSV, ou arraste aqui'}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      O modelo Excel já vem pronto com abas de Cardápio, Complementos, Pizzas (com sabores e divisões) e Combos.
                    </p>
                    <input
                      ref={fileInputRef}
                      id="menu-import-file-input"
                      type="file"
                      accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      disabled={busy}
                      onChange={(e) => handleSpreadsheetChosen(e.target.files?.[0])}
                      className="sr-only"
                    />
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                      className="mt-4 gap-2"
                    >
                      <Upload className="h-4 w-4" />
                      Selecionar planilha
                    </Button>
                  </div>
                </>
              ) : (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-foreground">
                      Leitura de foto ou PDF do cardápio físico
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      {capabilities?.mediaNotice ||
                        'A leitura automática por foto ou PDF ainda não está ativada neste ambiente.'}
                    </p>
                  </div>

                  {!photoPdfEnabled ? (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-900 dark:text-amber-200 space-y-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                        <div className="space-y-1">
                          <p className="font-semibold">
                            Recurso ainda não ativado neste ambiente
                          </p>
                          <p className="text-xs opacity-90">
                            Para evitar cobranças inesperadas ou envio de arquivos sem configuração, a leitura de fotos e PDFs permanece desligada até ser habilitada pela administração. Enquanto isso, você pode importar seu cardápio usando Excel (.xlsx) ou CSV.
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setSourceTab('spreadsheet')}
                      >
                        Usar planilha Excel ou CSV
                      </Button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <label className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/30 p-3.5 text-xs text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          checked={mediaConsent}
                          onChange={(e) => setMediaConsent(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-input"
                        />
                        <span>
                          Concordo em enviar esta imagem ou PDF para leitura segura dos itens do cardápio. O arquivo não fica salvo após a leitura e eu vou revisar tudo antes de criar os produtos.
                        </span>
                      </label>

                      <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-border bg-muted/20 p-8 text-center">
                        <Camera className="mb-3 h-10 w-10 text-primary" aria-hidden="true" />
                        <p className="text-sm font-medium text-foreground">
                          Tire uma foto nítida do cardápio ou escolha um PDF (até 10 MB)
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Nunca inventamos preços ou tamanhos — qualquer campo pouco legível aparecerá destacado para você preencher.
                        </p>
                        <input
                          ref={mediaInputRef}
                          id="menu-import-media-input"
                          type="file"
                          accept="image/jpeg,image/png,image/webp,application/pdf"
                          disabled={busy || !mediaConsent}
                          onChange={(e) => void handleMediaChosen(e.target.files?.[0])}
                          className="sr-only"
                        />
                        <Button
                          type="button"
                          disabled={busy || !mediaConsent}
                          onClick={() => mediaInputRef.current?.click()}
                          className="mt-4 gap-2"
                        >
                          {busy ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Camera className="h-4 w-4" />
                          )}
                          Escolher foto ou PDF
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-border bg-muted/30 p-4 text-xs text-muted-foreground space-y-2">
                <p className="font-semibold text-foreground">O que é importado com segurança:</p>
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
                  <li>Baixe o modelo Excel (.xlsx) ou use sua própria planilha.</li>
                  <li>Se tiver várias abas ou nomes diferentes de colunas, ajuste na próxima tela.</li>
                  <li>Revise produtos, tamanhos e complementos e corrija qualquer erro inline.</li>
                  <li>Escolha entre salvar como rascunho ou publicar os itens disponíveis.</li>
                </ol>
              </CardContent>
            </Card>

            <Card className="border-dashed">
              <CardContent className="space-y-2 pt-5 text-xs text-muted-foreground">
                <p className="font-semibold text-foreground">Trazendo cardápio de outra plataforma?</p>
                <p>
                  Se você já tem seus produtos em outra ferramenta ou planilha própria, exporte o arquivo em <strong>Excel (.xlsx)</strong> ou <strong>CSV</strong> e envie aqui. Nosso mapeamento ajuda a relacionar cada coluna sem precisar digitar tudo novamente.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* ETAPA 2: ABAS E MAPEAMENTO DE COLUNAS */}
      {step === 'mapping' && preview && (
        <Card>
          <CardContent className="space-y-5 pt-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Confira as colunas da planilha
                </h2>
                <p className="text-sm text-muted-foreground">
                  Arquivo: <strong>{preview.fileName}</strong> · {preview.summary.totalRows} linha(s) encontrada(s).
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={resetWizard}>
                Trocar arquivo
              </Button>
            </div>

            {preview.sheets && preview.sheets.length > 1 && (
              <div className="rounded-xl border border-primary/25 bg-primary/5 p-4 space-y-2">
                <Label htmlFor="sheet-selector">Esta planilha tem várias abas. Qual aba contém seus produtos?</Label>
                <select
                  id="sheet-selector"
                  value={selectedSheet}
                  disabled={busy}
                  onChange={(e) => void handleChangeSheet(e.target.value)}
                  className="h-10 w-full max-w-sm rounded-lg border border-input bg-background px-3 text-sm text-foreground"
                >
                  {preview.sheets.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                {modifierGroups.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Também identificamos automaticamente a aba de complementos com {modifierGroups.length} grupo(s).
                  </p>
                )}
              </div>
            )}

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
                  <p className="font-semibold">Colunas ou avisos importantes:</p>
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
                <p className="text-xs text-muted-foreground">Itens / Variações</p>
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

          {/* Banner inteligente para pizzarias */}
          {preview.structuredNotice && !dismissPizzeriaBanner && (
            <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-950 dark:text-amber-100 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="space-y-1">
                  <p className="font-semibold">Você vende pizzas com vários sabores?</p>
                  <p className="text-xs opacity-90">{preview.structuredNotice}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleDownloadXlsxTemplate}
                  className="gap-1.5 bg-background"
                >
                  <Download className="h-3.5 w-3.5" />
                  Baixar modelo Excel completo
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleDownloadCsvTemplate('pizzas')}
                  className="gap-1.5 bg-background"
                >
                  <Download className="h-3.5 w-3.5" />
                  Baixar CSV de Pizzas
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDismissPizzeriaBanner(true)}
                >
                  Continuar mesmo assim
                </Button>
              </div>
            </div>
          )}

          {/* Aviso de permissão para pizzas/combos */}
          {(pizzas.length > 0 || combos.length > 0) &&
            preview.structuredAccess &&
            !preview.structuredAccess.canImportPizzas && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:text-amber-100 flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{preview.structuredAccess.reason}</span>
              </div>
            )}

          {/* Barra de filtros + ajuste de colunas/abas */}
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
              {(preview.sourceType === 'csv' || preview.sourceType === 'xlsx') && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setStep('mapping')}
                >
                  {preview.sheets && preview.sheets.length > 1
                    ? 'Trocar aba / colunas'
                    : 'Ajustar colunas'}
                </Button>
              )}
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
                const hasUncertain = Boolean(row.uncertainFields && row.uncertainFields.length > 0);
                return (
                  <Card
                    key={row.rowNumber}
                    className={
                      row.status === 'error'
                        ? 'border-destructive/40'
                        : row.status === 'duplicate' || hasUncertain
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
                          <div className="grid gap-3 sm:grid-cols-4">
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
                              <Label htmlFor={`edit-var-${row.rowNumber}`}>
                                Tamanho / Variação
                              </Label>
                              <Input
                                id={`edit-var-${row.rowNumber}`}
                                placeholder="Ex.: 300ml, G (opcional)"
                                value={editDraft.variantName}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, variantName: e.target.value })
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
                              {row.variantName && (
                                <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                                  {row.variantName}
                                </span>
                              )}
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

                            {hasUncertain && (
                              <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                                Confira com atenção: alguns dados deste item ficaram pouco legíveis na leitura.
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

          {/* Pizzas fracionadas detectadas */}
          {pizzas.length > 0 && (
            <Card>
              <CardContent className="space-y-4 pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">
                      Pizzas com sabores ({pizzas.length})
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Confira tamanhos, regra de cobrança e preços por sabor. Sabores já cadastrados são reutilizados automaticamente.
                    </p>
                  </div>
                </div>

                <div className="space-y-4">
                  {pizzas.map((pizza) => (
                    <div
                      key={pizza.id}
                      className={`rounded-xl border p-4 space-y-3 ${
                        pizza.status === 'error'
                          ? 'border-destructive/40'
                          : pizza.status === 'duplicate'
                            ? 'border-amber-500/40'
                            : 'border-border'
                      }`}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="grid flex-1 gap-2.5 sm:grid-cols-3">
                          <div>
                            <Label htmlFor={`pizza-name-${pizza.id}`}>Nome da pizza</Label>
                            <Input
                              id={`pizza-name-${pizza.id}`}
                              value={pizza.name}
                              onChange={(e) =>
                                updatePizzaField(pizza.id, { name: e.target.value })
                              }
                            />
                          </div>
                          <div>
                            <Label htmlFor={`pizza-cat-${pizza.id}`}>Categoria</Label>
                            <Input
                              id={`pizza-cat-${pizza.id}`}
                              value={pizza.category}
                              onChange={(e) =>
                                updatePizzaField(pizza.id, { category: e.target.value })
                              }
                            />
                          </div>
                          <div>
                            <Label htmlFor={`pizza-policy-${pizza.id}`}>Regra de cobrança</Label>
                            <select
                              id={`pizza-policy-${pizza.id}`}
                              value={pizza.pricingPolicy}
                              onChange={(e) =>
                                updatePizzaField(pizza.id, {
                                  pricingPolicy: e.target.value as MenuImportPizzaPricingPolicy,
                                })
                              }
                              className="flex h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground"
                            >
                              <option value="highest">Cobrar o sabor mais caro</option>
                              <option value="proportional">Cobrar a média dos sabores</option>
                            </select>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <Badge
                            variant={
                              pizza.status === 'ready'
                                ? 'success'
                                : pizza.status === 'duplicate'
                                  ? 'outline'
                                  : 'destructive'
                            }
                          >
                            {pizza.status === 'ready'
                              ? 'Pronta'
                              : pizza.status === 'duplicate'
                                ? 'Duplicada'
                                : 'Corrigir'}
                          </Badge>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => removePizza(pizza.id)}
                            aria-label={`Remover pizza ${pizza.name}`}
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>

                      {/* Tamanhos */}
                      <div className="flex flex-wrap gap-2 text-xs">
                        {pizza.sizes.map((sz) => (
                          <span
                            key={sz.name}
                            className="rounded-lg bg-muted px-2.5 py-1 text-foreground"
                          >
                            <strong>{sz.name}</strong>
                            {sz.slices ? ` · ${sz.slices} fatias` : ''} ·{' '}
                            {formatPizzaDivisionsLabel(sz.divisions)}
                          </span>
                        ))}
                      </div>

                      {/* Matriz Sabores × Tamanhos editável */}
                      {pizza.sizes.length > 0 && pizza.flavors.length > 0 && (
                        <div className="overflow-x-auto rounded-lg border border-border">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-muted/50 text-muted-foreground">
                              <tr>
                                <th className="px-3 py-2 font-medium">Sabor</th>
                                {pizza.sizes.map((sz) => (
                                  <th key={sz.name} className="px-3 py-2 font-medium">
                                    {sz.name} (R$)
                                  </th>
                                ))}
                                <th className="px-2 py-2 text-right font-medium">Ação</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                              {pizza.flavors.map((flv, fIdx) => (
                                <tr key={`${pizza.id}-flv-${fIdx}`}>
                                  <td className="px-3 py-2 align-top">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-medium text-foreground">{flv.name}</span>
                                      {flv.willReuseFlavor && (
                                        <Badge variant="outline" className="text-[10px]">
                                          Reutilizar sabor existente
                                        </Badge>
                                      )}
                                    </div>
                                    {flv.description && (
                                      <p className="mt-0.5 text-[11px] text-muted-foreground line-clamp-1">
                                        {flv.description}
                                      </p>
                                    )}
                                  </td>
                                  {pizza.sizes.map((sz) => (
                                    <td key={sz.name} className="px-3 py-2 align-top">
                                      <Input
                                        aria-label={`Preço de ${flv.name} tamanho ${sz.name}`}
                                        defaultValue={centsToInputText(flv.pricesBySize[sz.name] ?? null)}
                                        placeholder="—"
                                        onBlur={(e) =>
                                          updatePizzaFlavorPrice(
                                            pizza.id,
                                            fIdx,
                                            sz.name,
                                            e.target.value,
                                          )
                                        }
                                        className="h-8 w-24 text-xs"
                                      />
                                    </td>
                                  ))}
                                  <td className="px-2 py-2 text-right align-top">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      aria-label={`Remover sabor ${flv.name}`}
                                      onClick={() => removePizzaFlavor(pizza.id, fIdx)}
                                      className="h-8 w-8 p-0 text-destructive hover:bg-destructive/10"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {pizza.errors.length > 0 && (
                        <ul className="space-y-0.5 text-xs text-destructive">
                          {pizza.errors.map((err, i) => (
                            <li key={`${err.field}-${i}`}>• {err.message}</li>
                          ))}
                        </ul>
                      )}
                      {pizza.duplicate && (
                        <p className="text-xs text-amber-700 dark:text-amber-300">
                          {pizza.duplicate.message}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Combos detectados */}
          {combos.length > 0 && (
            <Card>
              <CardContent className="space-y-4 pt-5">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    Combos ({combos.length})
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Combos vinculam automaticamente produtos desta planilha ou já cadastrados no seu catálogo.
                  </p>
                </div>

                <div className="space-y-3">
                  {combos.map((combo) => (
                    <div
                      key={combo.id}
                      className={`rounded-xl border p-4 space-y-3 ${
                        combo.status === 'error'
                          ? 'border-destructive/40'
                          : combo.status === 'duplicate'
                            ? 'border-amber-500/40'
                            : 'border-border'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">
                              {combo.name}
                            </span>
                            <Badge variant="secondary">{combo.category}</Badge>
                            <Badge variant="outline">
                              {comboPricingModeLabel(combo.pricingMode)}
                            </Badge>
                            <span className="text-xs font-semibold text-foreground">
                              {formatCurrencyCentsBRL(combo.basePriceCents)}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge
                            variant={
                              combo.status === 'ready'
                                ? 'success'
                                : combo.status === 'duplicate'
                                  ? 'outline'
                                  : 'destructive'
                            }
                          >
                            {combo.status === 'ready'
                              ? 'Pronto'
                              : combo.status === 'duplicate'
                                ? 'Duplicado'
                                : 'Ajuste necessário'}
                          </Badge>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => removeCombo(combo.id)}
                            aria-label={`Remover combo ${combo.name}`}
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>

                      <div className="space-y-2">
                        {combo.groups.map((grp, gIdx) => (
                          <div
                            key={`${combo.id}-grp-${gIdx}`}
                            className="rounded-lg bg-muted/40 p-2.5 text-xs space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-foreground">{grp.name}</span>
                              <span className="text-muted-foreground">
                                {grp.kind === 'fixed'
                                  ? 'Item fixo'
                                  : `Cliente escolhe (mín. ${grp.minQuantity} / máx. ${grp.maxQuantity})`}
                              </span>
                            </div>
                            <ul className="space-y-1">
                              {grp.items.map((it, iIdx) => (
                                <li
                                  key={`${combo.id}-g${gIdx}-i${iIdx}`}
                                  className="flex flex-wrap items-center justify-between gap-2"
                                >
                                  <span>
                                    {it.quantity}× {it.productName}
                                    {it.variantName ? ` (${it.variantName})` : ''}
                                    {it.surchargeCents > 0
                                      ? ` · +${formatCurrencyCentsBRL(it.surchargeCents)}`
                                      : ''}
                                  </span>
                                  <Badge
                                    variant={
                                      it.resolutionStatus === 'matched_catalog' ||
                                      it.resolutionStatus === 'matched_import'
                                        ? 'success'
                                        : it.resolutionStatus === 'unsupported_pizza'
                                          ? 'outline'
                                          : 'destructive'
                                    }
                                    className={
                                      it.resolutionStatus === 'unsupported_pizza'
                                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                                        : ''
                                    }
                                  >
                                    {it.resolutionStatus === 'matched_catalog'
                                      ? 'No catálogo'
                                      : it.resolutionStatus === 'matched_import'
                                        ? 'Nesta planilha'
                                        : it.resolutionStatus === 'unsupported_pizza'
                                          ? 'Pizza (ajuste manual depois)'
                                          : 'Produto não encontrado'}
                                  </Badge>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>

                      {combo.errors.length > 0 && (
                        <ul className="space-y-0.5 text-xs text-destructive">
                          {combo.errors.map((err, i) => (
                            <li key={`${err.field}-${i}`}>• {err.message}</li>
                          ))}
                        </ul>
                      )}
                      {combo.warnings.length > 0 && (
                        <p className="text-xs text-amber-700 dark:text-amber-300">
                          {combo.warnings.join(' ')}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Grupos de complementos detectados */}
          {modifierGroups.length > 0 && (
            <Card>
              <CardContent className="space-y-3 pt-5">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-semibold text-foreground">
                    Grupos de complementos ({modifierGroups.length})
                  </h3>
                </div>
                <p className="text-xs text-muted-foreground">
                  Grupos com o mesmo nome de um grupo já existente serão reutilizados sem sobrescrever suas opções atuais.
                </p>
                <div className="space-y-2.5">
                  {modifierGroups.map((group) => (
                    <div
                      key={group.id}
                      className="flex flex-col gap-2 rounded-xl border border-border p-3.5 sm:flex-row sm:items-start sm:justify-between"
                    >
                      <div className="space-y-1 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">{group.name}</span>
                          <Badge variant={group.willCreateGroup ? 'secondary' : 'outline'}>
                            {group.willCreateGroup ? 'Novo grupo' : 'Reutilizar existente'}
                          </Badge>
                          <span className="text-muted-foreground">
                            {group.required ? 'Obrigatório' : 'Opcional'} · mín. {group.minQuantity} / máx. {group.maxQuantity}
                            {group.freeQuantity > 0 ? ` · ${group.freeQuantity} grátis` : ''}
                          </span>
                        </div>
                        <p className="text-muted-foreground">
                          Opções:{' '}
                          {group.options
                            .map((o) => `${o.name} (${formatCurrencyCentsBRL(o.priceCents)})`)
                            .join(', ')}
                        </p>
                        {group.linkedProductNames.length > 0 && (
                          <p className="text-muted-foreground">
                            Vinculado a: {group.linkedProductNames.join(', ')}
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => removeModifierGroup(group.id)}
                        aria-label={`Remover grupo ${group.name}`}
                        className="w-fit text-destructive hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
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
                        Publica nesta unidade apenas os itens marcados como disponíveis.
                      </span>
                    </span>
                  </label>
                </fieldset>
              </div>

              <div className="rounded-xl bg-muted/40 p-3.5 text-xs text-muted-foreground space-y-1">
                <p>
                  <strong>Como salvamos:</strong> os produtos válidos são importados de forma segura item a item (agrupando automaticamente tamanhos do mesmo produto). Se alguma linha falhar, as demais já salvas são mantidas e você verá o relatório exato ao final.
                </p>
                {summaryCounts.error > 0 && (
                  <p className="text-destructive font-medium">
                    Existem {summaryCounts.error} item(ns) com erro. Eles não serão importados a menos que você clique em “Corrigir” acima.
                  </p>
                )}
              </div>

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                {(preview.sourceType === 'csv' || preview.sourceType === 'xlsx') ? (
                  <Button type="button" variant="outline" onClick={() => setStep('mapping')} disabled={busy}>
                    Voltar às colunas
                  </Button>
                ) : (
                  <Button type="button" variant="outline" onClick={resetWizard} disabled={busy}>
                    Enviar outro arquivo
                  </Button>
                )}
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
                      Confirmar e importar {summaryCounts.willImport} item(ns)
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
                      : result.summary.createdProductsCount > 0 ||
                          (result.summary.createdPizzasCount ?? 0) > 0 ||
                          (result.summary.createdCombosCount ?? 0) > 0
                        ? [
                            result.summary.createdProductsCount > 0
                              ? `${result.summary.createdProductsCount} produto(s)${
                                  result.summary.createdVariantsCount &&
                                  result.summary.createdVariantsCount >
                                    result.summary.createdProductsCount
                                    ? ` (${result.summary.createdVariantsCount} variações)`
                                    : ''
                                }`
                              : null,
                            (result.summary.createdPizzasCount ?? 0) > 0
                              ? `${result.summary.createdPizzasCount} pizza(s) (${
                                  result.summary.createdPizzaFlavorsCount ?? 0
                                } sabor(es) novo(s), ${
                                  result.summary.reusedPizzaFlavorsCount ?? 0
                                } reutilizado(s))`
                              : null,
                            (result.summary.createdCombosCount ?? 0) > 0
                              ? `${result.summary.createdCombosCount} combo(s)`
                              : null,
                            (result.summary.createdModifierGroupsCount ?? 0) > 0
                              ? `${result.summary.createdModifierGroupsCount} grupo(s) de complementos`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : 'Nenhum novo item foi criado nesta tentativa.'}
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
                {!assistedEdit&&<Link href="/catalog/categories">
                  <Button className="gap-2">
                    Organizar cardápio
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>}
                <Link href="/catalog/products"><Button type="button" variant="outline">Revisar produtos</Button></Link>
                {(result.summary.createdCombosCount??0)>0&&<Link href="/catalog/combos"><Button type="button" variant="outline">Gerenciar combos</Button></Link>}
                <Button type="button" variant="outline" onClick={resetWizard} className="gap-2">
                  <RefreshCw className="h-4 w-4" />
                  Importar outro arquivo
                </Button>
              </div>
            </CardContent>
          </Card>

          {((result.pizzaResults && result.pizzaResults.length > 0) ||
            (result.comboResults && result.comboResults.length > 0)) && (
            <Card>
              <CardContent className="space-y-3 pt-5">
                <h3 className="text-sm font-semibold text-foreground">
                  Pizzas e combos processados
                </h3>
                <div className="divide-y divide-border">
                  {[...(result.pizzaResults ?? []), ...(result.comboResults ?? [])].map((item) => (
                    <div
                      key={`${item.kind}-${item.id}`}
                      className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <Badge variant="outline" className="mr-2 text-[10px]">
                          {item.kind === 'pizza' ? 'Pizza' : 'Combo'}
                        </Badge>
                        <span className="font-medium text-foreground">{item.name}</span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          ({item.category})
                        </span>
                        <p className="text-xs text-muted-foreground">{item.message}</p>
                      </div>
                      <Badge
                        variant={
                          item.outcome === 'created_published' || item.outcome === 'created_draft'
                            ? 'success'
                            : item.outcome === 'skipped_duplicate'
                              ? 'outline'
                              : 'destructive'
                        }
                        className="w-fit shrink-0"
                      >
                        {item.outcome === 'created_published'
                          ? 'Publicado'
                          : item.outcome === 'created_draft'
                            ? 'Rascunho'
                            : item.outcome === 'skipped_duplicate'
                              ? 'Ignorado'
                              : 'Não importado'}
                      </Badge>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {result.rows.length > 0 && (
            <Card>
              <CardContent className="space-y-3 pt-5">
                <h3 className="text-sm font-semibold text-foreground">Detalhes por item</h3>
                <div className="divide-y divide-border">
                  {result.rows.map((row) => (
                    <div
                      key={`${row.rowNumber}-${row.name}-${row.variantName ?? ''}`}
                      className="flex flex-col gap-1 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <span className="text-xs text-muted-foreground mr-2">
                          Linha {row.rowNumber}
                        </span>
                        <span className="font-medium text-foreground">{row.name}</span>
                        {row.variantName && (
                          <span className="ml-1.5 text-xs font-medium text-primary">
                            · {row.variantName}
                          </span>
                        )}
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

      {/* Histórico recente */}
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

'use client';

import * as React from 'react';
import { Button, Input, Label } from '@saas/ui';
import { ImagePlus, Plus, Trash2, UploadCloud } from 'lucide-react';
import { CategoryModal } from './category-modal';
import { apiClient } from '@/lib/api-client';

export interface CategoryOption {
  id: string;
  name: string;
  active: boolean;
}

export interface SectionBasicsProps {
  productId?: string;
  name: string;
  onNameChange: (val: string) => void;
  description: string;
  onDescriptionChange: (val: string) => void;
  internalCode: string;
  onInternalCodeChange: (val: string) => void;
  categoryId: string;
  onCategoryChange: (id: string) => void;
  categories: CategoryOption[];
  onCategoryCreated: (category: { id: string; name: string }) => void;
  imageUrl: string | null;
  expectedUpdatedAt?: string | null;
  onImageUploaded: (url: string, newUpdatedAt?: string) => void;
  onImageRemoved: (newUpdatedAt?: string) => void;
  onImageFileSelected?: (file: File | null) => void;
  disabled?: boolean;
}

export function SectionBasics({
  productId,
  name,
  onNameChange,
  description,
  onDescriptionChange,
  internalCode,
  onInternalCodeChange,
  categoryId,
  onCategoryChange,
  categories,
  onCategoryCreated,
  imageUrl,
  expectedUpdatedAt,
  onImageUploaded,
  onImageRemoved,
  onImageFileSelected,
  disabled,
}: SectionBasicsProps) {
  const [showCategoryModal, setShowCategoryModal] = React.useState(false);
  const [uploadingImage, setUploadingImage] = React.useState(false);
  const [imageError, setImageError] = React.useState('');
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!productId) {
      // Local preview + preserve File for automatic upload on save
      const url = URL.createObjectURL(file);
      onImageFileSelected?.(file);
      onImageUploaded(url);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setUploadingImage(true);
    setImageError('');

    try {
      const formData = new FormData();
      formData.append('image', file);

      const uploadRes = await apiClient<{ cleanupPending: boolean; updated_at?: string }>(`/catalog/products/${productId}/image`, {
        method: 'POST',
        body: formData,
        headers: expectedUpdatedAt ? { 'x-expected-updated-at': expectedUpdatedAt } : undefined,
      });

      // Refresh signed URL
      const signed = await apiClient<{ url: string | null }>(`/catalog/products/${productId}/image`);
      if (signed.url) {
        onImageUploaded(signed.url, uploadRes.updated_at);
      }
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Falha ao enviar imagem');
    } finally {
      setUploadingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleRemoveImage() {
    if (!productId) {
      onImageFileSelected?.(null);
      onImageRemoved();
      return;
    }

    setUploadingImage(true);
    setImageError('');

    try {
      const removeRes = await apiClient<{ removed: boolean; cleanupPending: boolean; updated_at?: string }>(`/catalog/products/${productId}/image`, {
        method: 'DELETE',
        headers: expectedUpdatedAt ? { 'x-expected-updated-at': expectedUpdatedAt } : undefined,
      });
      onImageRemoved(removeRes.updated_at);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Falha ao remover imagem');
    } finally {
      setUploadingImage(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Section Header */}
      <div>
        <h2 className="text-lg font-semibold text-foreground">Informações Básicas</h2>
        <p className="text-sm text-muted-foreground">
          Identifique seu produto, escolha a categoria e adicione uma foto atrativa.
        </p>
      </div>

      {/* Image Upload Block */}
      <div className="space-y-2">
        <Label>Foto do produto (PNG, JPEG ou WebP de até 5 MB)</Label>
        {imageError && (
          <p role="alert" className="text-xs text-destructive font-medium">
            {imageError}
          </p>
        )}

        <div className="flex flex-col sm:flex-row items-center gap-4 rounded-xl border border-dashed border-border p-4 bg-muted/20">
          <div className="relative h-28 w-28 shrink-0 overflow-hidden rounded-lg border border-border bg-muted flex items-center justify-center">
            {imageUrl ? (
              <img src={imageUrl} alt="Foto do produto" className="h-full w-full object-cover" />
            ) : (
              <ImagePlus className="h-8 w-8 text-muted-foreground/40" />
            )}
          </div>

          <div className="flex-1 space-y-2 text-center sm:text-left">
            <div>
              <p className="text-sm font-medium text-foreground">
                {imageUrl ? 'Foto cadastrada' : 'Adicione uma imagem do prato'}
              </p>
              <p className="text-xs text-muted-foreground">
                Resolução recomendada: 1200 x 800 px para melhor exibição no cardápio digital.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={handleFileSelect}
                disabled={disabled || uploadingImage}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={disabled || uploadingImage}
                className="gap-1.5"
              >
                <UploadCloud className="h-4 w-4" />
                {uploadingImage ? 'Enviando...' : imageUrl ? 'Substituir foto' : 'Enviar foto'}
              </Button>

              {imageUrl && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleRemoveImage}
                  disabled={disabled || uploadingImage}
                  className="text-destructive hover:bg-destructive/10 gap-1.5"
                >
                  <Trash2 className="h-4 w-4" />
                  Remover
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Product Name */}
      <div className="space-y-1.5">
        <Label htmlFor="product-name" required>
          Nome do produto
        </Label>
        <Input
          id="product-name"
          value={name}
          onChange={e => onNameChange(e.target.value)}
          placeholder="Ex: X-Salada Especial, Pizza Margherita, Coca-Cola 350ml"
          required
          minLength={2}
          maxLength={120}
          disabled={disabled}
        />
      </div>

      {/* Category Selection with In-Context Creator */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="product-category" required>
            Categoria do cardápio
          </Label>
          <button
            type="button"
            onClick={() => setShowCategoryModal(true)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline focus:outline-none"
          >
            <Plus className="h-3.5 w-3.5" />
            Nova categoria
          </button>
        </div>

        <select
          id="product-category"
          value={categoryId}
          onChange={e => onCategoryChange(e.target.value)}
          disabled={disabled}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          required
        >
          <option value="">Selecione uma categoria...</option>
          {categories.map(cat => (
            <option key={cat.id} value={cat.id}>
              {cat.name}{!cat.active ? ' (Inativa)' : ''}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">
          A categoria define em qual seção do cardápio digital o produto será exibido para o cliente.
        </p>
      </div>

      {/* Description */}
      <div className="space-y-1.5">
        <Label htmlFor="product-description">Descrição comercial</Label>
        <textarea
          id="product-description"
          value={description}
          onChange={e => onDescriptionChange(e.target.value)}
          placeholder="Ex: Pão brioche selado na manteiga, hambúrguer 160g, queijo prato derretido, alface americana fresca e maionese verde artesanal."
          rows={3}
          maxLength={4000}
          disabled={disabled}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring resize-y"
        />
        <p className="text-xs text-muted-foreground">
          Detalhes sobre ingredientes, modo de preparo e avisos alérgicos.
        </p>
      </div>

      {/* Internal Code / SKU */}
      <div className="space-y-1.5">
        <Label htmlFor="product-code">Código interno / SKU (opcional)</Label>
        <Input
          id="product-code"
          value={internalCode}
          onChange={e => onInternalCodeChange(e.target.value)}
          placeholder="Ex: BURG-001, ACAI-330"
          maxLength={100}
          disabled={disabled}
        />
        <p className="text-xs text-muted-foreground">
          Código único usado para controle no PDV e identificação automática em pedidos da 99Food e outros marketplaces (para produtos com múltiplos tamanhos, preencha o SKU em cada variação).
        </p>
      </div>

      {/* In-Context Category Modal */}
      <CategoryModal
        open={showCategoryModal}
        onOpenChange={setShowCategoryModal}
        onCreated={cat => {
          onCategoryCreated(cat);
          onCategoryChange(cat.id);
        }}
      />
    </div>
  );
}


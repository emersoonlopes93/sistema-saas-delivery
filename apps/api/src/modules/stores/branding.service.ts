import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_STORE_BRANDING_COLORS,
  type BrandingAssetSlot,
  type StoreBrandingPublic,
  type StoreBrandingUpdateInput,
  type StorePublicIdentityResponse,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  decodeAndSanitizeBrandingImage,
  generatePwaIconVariants,
} from '../../core/security/image-upload.validator.js';

const BRANDING_BUCKET = 'store-branding';
const CLEANUP_INTERVAL_MS = 120_000;
const SLOT_COLUMN_MAP: Record<BrandingAssetSlot, 'logo_path' | 'cover_path' | 'app_icon_path' | 'share_image_path'> = {
  logo: 'logo_path',
  cover: 'cover_path',
  app_icon: 'app_icon_path',
  share_image: 'share_image_path',
};

function formatAddressSummary(address: unknown): string | null {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return null;
  const a = address as Record<string, unknown>;
  const parts = [
    a.street && a.number ? `${a.street}, ${a.number}` : a.street,
    a.neighborhood,
    a.city && a.state ? `${a.city}/${a.state}` : a.city,
  ]
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
  return parts.length > 0 ? parts.join(' · ') : null;
}

@Injectable()
export class BrandingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BrandingService.name);
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private cleanupInFlight = false;

  constructor(private readonly supabase: SupabaseService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      void this.runCleanupBatch().catch((err) => {
        this.logger.warn(`Branding cleanup batch error: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, CLEANUP_INTERVAL_MS);
    if (typeof (this.cleanupTimer as any).unref === 'function') {
      (this.cleanupTimer as any).unref();
    }
  }

  onModuleDestroy() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  private get db() {
    return this.supabase.getAdminClient();
  }

  private resolvePublicAssetUrl(tenantId: string, storeId: string, path: unknown): string | null {
    if (typeof path !== 'string' || !path.startsWith(`${tenantId}/${storeId}/`)) {
      return null;
    }
    const { data } = this.db.storage.from(BRANDING_BUCKET).getPublicUrl(path);
    return data?.publicUrl ?? null;
  }

  buildPublicBranding(
    tenantId: string,
    storeId: string,
    storeName: string,
    row: Record<string, any> | null,
  ): StoreBrandingPublic {
    const logoUrl = this.resolvePublicAssetUrl(tenantId, storeId, row?.logo_path);
    const coverUrl = this.resolvePublicAssetUrl(tenantId, storeId, row?.cover_path);
    const appIconUrl = this.resolvePublicAssetUrl(tenantId, storeId, row?.app_icon_path);
    const shareImageUrl = this.resolvePublicAssetUrl(tenantId, storeId, row?.share_image_path);
    const pwaIconUrls = {
      '192': this.resolvePublicAssetUrl(tenantId, storeId, row?.pwa_icon_192_path),
      '512': this.resolvePublicAssetUrl(tenantId, storeId, row?.pwa_icon_512_path),
      maskable: this.resolvePublicAssetUrl(tenantId, storeId, row?.pwa_icon_maskable_path),
      apple: this.resolvePublicAssetUrl(tenantId, storeId, row?.pwa_icon_apple_path),
    };

    const hasCustomBranding = Boolean(
      row &&
        (row.display_name ||
          row.description ||
          logoUrl ||
          coverUrl ||
          appIconUrl ||
          shareImageUrl ||
          row.primary_color ||
          row.accent_color ||
          row.background_color ||
          row.surface_color ||
          row.text_color),
    );

    return {
      displayName: (typeof row?.display_name === 'string' && row.display_name.trim()) || storeName,
      description: typeof row?.description === 'string' && row.description.trim() ? row.description.trim() : null,
      primaryColor: row?.primary_color || DEFAULT_STORE_BRANDING_COLORS.primaryColor,
      accentColor: row?.accent_color || DEFAULT_STORE_BRANDING_COLORS.accentColor,
      backgroundColor: row?.background_color || DEFAULT_STORE_BRANDING_COLORS.backgroundColor,
      surfaceColor: row?.surface_color || DEFAULT_STORE_BRANDING_COLORS.surfaceColor,
      textColor: row?.text_color || DEFAULT_STORE_BRANDING_COLORS.textColor,
      logoUrl,
      coverUrl,
      appIconUrl,
      appIconMime:
        appIconUrl &&
        (row?.app_icon_mime === 'image/png' ||
          row?.app_icon_mime === 'image/jpeg' ||
          row?.app_icon_mime === 'image/webp')
          ? row.app_icon_mime
          : null,
      pwaIconUrls,
      shareImageUrl,
      hasCustomBranding,
      updatedAt: row?.updated_at ? String(row.updated_at) : null,
    };
  }

  async getStoreIdentityAndBrandingByIds(
    tenantId: string,
    storeId: string,
  ): Promise<StorePublicIdentityResponse & { updatedAt: string | null }> {
    const [tenantRes, storeRes, brandingRes] = await Promise.all([
      this.db.from('tenants').select('id, name, slug, status').eq('id', tenantId).maybeSingle(),
      this.db
        .from('stores')
        .select('id, tenant_id, name, slug, phone, address, status')
        .eq('tenant_id', tenantId)
        .eq('id', storeId)
        .maybeSingle(),
      this.db
        .from('store_branding')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle(),
    ]);

    if (tenantRes.error || storeRes.error || brandingRes.error) {
      throw new InternalServerErrorException('Erro ao carregar identidade visual da loja.');
    }
    if (!tenantRes.data || !storeRes.data) {
      throw new NotFoundException('Loja não encontrada.');
    }

    const branding = this.buildPublicBranding(
      tenantId,
      storeId,
      String(storeRes.data.name),
      brandingRes.data ?? null,
    );

    return {
      store: {
        id: String(storeRes.data.id),
        name: String(storeRes.data.name),
        slug: String(storeRes.data.slug),
        businessName: String(tenantRes.data.name),
        tenantSlug: String(tenantRes.data.slug),
        phone: storeRes.data.phone ? String(storeRes.data.phone) : null,
        addressSummary: formatAddressSummary(storeRes.data.address),
      },
      branding,
      updatedAt: branding.updatedAt,
    };
  }

  async updateBranding(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: StoreBrandingUpdateInput,
  ) {
    const patch: Record<string, unknown> = {};
    if (input.displayName !== undefined) patch.display_name = input.displayName;
    if (input.description !== undefined) patch.description = input.description;
    if (input.primaryColor !== undefined) patch.primary_color = input.primaryColor;
    if (input.accentColor !== undefined) patch.accent_color = input.accentColor;
    if (input.backgroundColor !== undefined) patch.background_color = input.backgroundColor;
    if (input.surfaceColor !== undefined) patch.surface_color = input.surfaceColor;
    if (input.textColor !== undefined) patch.text_color = input.textColor;

    const { error: rpcErr } = await this.db.rpc('update_store_branding_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_user_id: actorUserId,
      p_patch: patch,
      p_expected_updated_at: input.expectedUpdatedAt ?? null,
      p_expect_uncreated: input.expectedUpdatedAt === null,
    });

    if (rpcErr?.message?.includes('branding_version_conflict')) {
      throw new ConflictException(
        'A identidade visual foi alterada por outro operador. Recarregue antes de salvar.',
      );
    }
    if (rpcErr) {
      throw new InternalServerErrorException('Não foi possível salvar a identidade visual.');
    }

    await this.db
      .from('audit_logs')
      .insert({
        tenant_id: tenantId,
        user_id: actorUserId,
        action: 'STORE_BRANDING_UPDATED',
        entity_type: 'store_branding',
        entity_id: storeId,
        new_values: {
          displayName: input.displayName,
          primaryColor: input.primaryColor,
          accentColor: input.accentColor,
        },
      })
      .then(({ error }) => {
        if (error) this.logger.warn(`Audit log STORE_BRANDING_UPDATED failed: ${error.code ?? error.message}`);
      });

    return this.getStoreIdentityAndBrandingByIds(tenantId, storeId);
  }

  private async enqueuePendingCleanup(tenantId: string, storeId: string, paths: string[], delayMs = 0) {
    if (!paths.length) return;
    const nextAttempt = new Date(Date.now() + delayMs).toISOString();
    const rows = paths.map((objectPath) => ({
      tenant_id: tenantId,
      store_id: storeId,
      object_path: objectPath,
      state: 'pending',
      attempts: 0,
      next_attempt_at: nextAttempt,
      last_error: null,
    }));
    const { error } = await this.db.from('store_branding_cleanup').upsert(rows, {
      onConflict: 'object_path',
    });
    if (error) {
      throw new InternalServerErrorException('Não foi possível preparar a fila de controle de mídia.');
    }
  }

  private async isPathStillReferenced(objectPath: string): Promise<boolean> {
    const columns = [
      'logo_path',
      'cover_path',
      'app_icon_path',
      'share_image_path',
      'pwa_icon_192_path',
      'pwa_icon_512_path',
      'pwa_icon_maskable_path',
      'pwa_icon_apple_path',
    ];
    const filter = columns.map((c) => `${c}.eq.${objectPath}`).join(',');
    const { data, error } = await this.db
      .from('store_branding')
      .select('store_id')
      .or(filter)
      .limit(1)
      .maybeSingle();
    if (error) return true; // Fail-closed: nunca remove se não puder confirmar desvinculação
    return Boolean(data);
  }

  private async tryCleanupObject(tenantId: string, storeId: string, objectPath: string): Promise<boolean> {
    try {
      if (await this.isPathStillReferenced(objectPath)) {
        return false;
      }
      const { error } = await this.db.storage.from(BRANDING_BUCKET).remove([objectPath]);
      if (error) {
        await this.db.from('store_branding_cleanup').upsert(
          {
            tenant_id: tenantId,
            store_id: storeId,
            object_path: objectPath,
            state: 'pending',
            last_error: error.message?.slice(0, 300) || 'Erro ao excluir objeto de branding',
          },
          { onConflict: 'object_path' },
        );
        return false;
      }
      await this.db
        .from('store_branding_cleanup')
        .update({ state: 'completed', last_error: null })
        .eq('object_path', objectPath);
      return true;
    } catch {
      return false;
    }
  }

  async runCleanupBatch(limit = 25): Promise<{ processed: number; deleted: number; failed: number }> {
    if (this.cleanupInFlight) return { processed: 0, deleted: 0, failed: 0 };
    this.cleanupInFlight = true;
    let processed = 0;
    let deleted = 0;
    let failed = 0;
    try {
      const { data: batch, error } = await this.db.rpc('claim_store_branding_cleanup_batch', {
        p_limit: limit,
      });
      if (error || !Array.isArray(batch)) {
        return { processed: 0, deleted: 0, failed: 0 };
      }

      for (const item of batch as Array<{ id: string; object_path: string; attempts: number }>) {
        processed += 1;
        if (await this.isPathStillReferenced(item.object_path)) {
          await this.db
            .from('store_branding_cleanup')
            .update({ state: 'completed', last_error: null })
            .eq('id', item.id);
          continue;
        }
        const { error: remErr } = await this.db.storage.from(BRANDING_BUCKET).remove([item.object_path]);
        if (!remErr) {
          deleted += 1;
          await this.db
            .from('store_branding_cleanup')
            .update({ state: 'completed', last_error: null })
            .eq('id', item.id);
        } else {
          failed += 1;
          await this.db
            .from('store_branding_cleanup')
            .update({
              state: item.attempts >= 5 ? 'failed' : 'pending',
              last_error: remErr.message?.slice(0, 300) || 'Storage remove failed',
            })
            .eq('id', item.id);
        }
      }
      return { processed, deleted, failed };
    } finally {
      this.cleanupInFlight = false;
    }
  }

  async uploadAsset(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    slot: BrandingAssetSlot,
    file?: { buffer?: Buffer; originalname?: string; mimetype?: string },
  ) {
    const sanitized = await decodeAndSanitizeBrandingImage(slot, file);

    const { data: current, error: currentErr } = await this.db
      .from('store_branding')
      .select('app_icon_path, background_color, surface_color, primary_color')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (currentErr) {
      throw new InternalServerErrorException('Erro ao consultar branding da loja.');
    }

    const fileId = randomUUID();
    const objectPath = `${tenantId}/${storeId}/${slot}/${fileId}.${sanitized.ext}`;
    const shouldGeneratePwa = slot === 'app_icon' || (slot === 'logo' && !current?.app_icon_path);

    let pwaUploads: Array<{ key: '192' | '512' | 'maskable' | 'apple'; path: string; buffer: Buffer }> = [];
    let pwaPathsMap: Record<'192' | '512' | 'maskable' | 'apple', string> | null = null;
    if (shouldGeneratePwa) {
      const generated = await generatePwaIconVariants(sanitized.buffer, {
        backgroundColor: current?.surface_color || current?.background_color || DEFAULT_STORE_BRANDING_COLORS.surfaceColor,
        primaryColor: current?.primary_color || DEFAULT_STORE_BRANDING_COLORS.primaryColor,
      });
      pwaPathsMap = {
        '192': `${tenantId}/${storeId}/pwa/${fileId}-192.png`,
        '512': `${tenantId}/${storeId}/pwa/${fileId}-512.png`,
        maskable: `${tenantId}/${storeId}/pwa/${fileId}-maskable.png`,
        apple: `${tenantId}/${storeId}/pwa/${fileId}-apple.png`,
      };
      pwaUploads = [
        { key: '192', path: pwaPathsMap['192'], buffer: generated['192'] },
        { key: '512', path: pwaPathsMap['512'], buffer: generated['512'] },
        { key: 'maskable', path: pwaPathsMap.maskable, buffer: generated.maskable },
        { key: 'apple', path: pwaPathsMap.apple, buffer: generated.apple },
      ];
    }

    const stagedPaths = [objectPath, ...pwaUploads.map((p) => p.path)];
    await this.enqueuePendingCleanup(tenantId, storeId, stagedPaths, 10 * 60_000);

    const bucket = this.db.storage.from(BRANDING_BUCKET);
    const uploadedPaths: string[] = [];

    try {
      const { error: uploadError } = await bucket.upload(objectPath, sanitized.buffer, {
        contentType: sanitized.mimeType,
        cacheControl: '31536000',
        upsert: false,
      });
      if (uploadError) {
        throw new InternalServerErrorException('Não foi possível armazenar a imagem enviada.');
      }
      uploadedPaths.push(objectPath);

      for (const variant of pwaUploads) {
        const { error: varErr } = await bucket.upload(variant.path, variant.buffer, {
          contentType: 'image/png',
          cacheControl: '31536000',
          upsert: false,
        });
        if (varErr) {
          throw new InternalServerErrorException('Não foi possível gerar e armazenar os ícones PWA da loja.');
        }
        uploadedPaths.push(variant.path);
      }

      const { data: rpcRes, error: saveErr } = await this.db.rpc('set_store_branding_asset_atomic', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_actor_user_id: actorUserId,
        p_slot: slot,
        p_object_path: objectPath,
        p_app_icon_mime: slot === 'app_icon' ? sanitized.mimeType : null,
        p_pwa_paths: pwaPathsMap,
      });

      if (saveErr) {
        throw new InternalServerErrorException('Não foi possível vincular a imagem ao estabelecimento.');
      }

      const obsoletePaths: string[] = Array.isArray(rpcRes?.obsoletePaths) ? rpcRes.obsoletePaths : [];
      for (const oldPath of obsoletePaths) {
        await this.tryCleanupObject(tenantId, storeId, oldPath);
      }

      if (slot === 'logo' && !shouldGeneratePwa) {
        await this.reconcilePwaAfterLogoMutation(tenantId, storeId, actorUserId, objectPath);
      }
    } catch (err) {
      for (const p of uploadedPaths) {
        await this.tryCleanupObject(tenantId, storeId, p);
      }
      throw err;
    }

    await this.db
      .from('audit_logs')
      .insert({
        tenant_id: tenantId,
        user_id: actorUserId,
        action: 'STORE_BRANDING_ASSET_UPLOADED',
        entity_type: 'store_branding',
        entity_id: storeId,
        new_values: { slot, format: sanitized.format, width: sanitized.width, height: sanitized.height },
      })
      .then(() => undefined);

    return this.getStoreIdentityAndBrandingByIds(tenantId, storeId);
  }

  private async generateAndUploadPwaFromLogoPath(
    tenantId: string,
    storeId: string,
    logoPath: string,
    surfaceColor: string,
    primaryColor: string,
  ): Promise<{
    pwaPathsMap: Record<'192' | '512' | 'maskable' | 'apple', string>;
    uploadedPaths: string[];
  }> {
    const bucket = this.db.storage.from(BRANDING_BUCKET);
    const { data: logoBlob, error: dlErr } = await bucket.download(logoPath);
    if (dlErr || !logoBlob) {
      throw new InternalServerErrorException('Não foi possível regenerar os ícones PWA a partir do logotipo principal.');
    }
    const logoBuffer = Buffer.from(await logoBlob.arrayBuffer());
    const generated = await generatePwaIconVariants(logoBuffer, {
      backgroundColor: surfaceColor,
      primaryColor,
    });
    const fileId = randomUUID();
    const pwaPathsMap = {
      '192': `${tenantId}/${storeId}/pwa/${fileId}-192.png`,
      '512': `${tenantId}/${storeId}/pwa/${fileId}-512.png`,
      maskable: `${tenantId}/${storeId}/pwa/${fileId}-maskable.png`,
      apple: `${tenantId}/${storeId}/pwa/${fileId}-apple.png`,
    };
    await this.enqueuePendingCleanup(tenantId, storeId, Object.values(pwaPathsMap), 10 * 60_000);
    const uploadedPaths: string[] = [];
    try {
      for (const [key, variantPath] of Object.entries(pwaPathsMap) as Array<['192' | '512' | 'maskable' | 'apple', string]>) {
        const { error: varErr } = await bucket.upload(variantPath, generated[key], {
          contentType: 'image/png',
          cacheControl: '31536000',
          upsert: false,
        });
        if (varErr) {
          throw new InternalServerErrorException('Não foi possível salvar os ícones PWA derivados do logotipo.');
        }
        uploadedPaths.push(variantPath);
      }
    } catch (err) {
      for (const p of uploadedPaths) {
        await this.tryCleanupObject(tenantId, storeId, p);
      }
      throw err;
    }
    return { pwaPathsMap, uploadedPaths };
  }

  private async reconcilePwaAfterLogoMutation(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    expectedLogoPath: string,
  ): Promise<void> {
    const { data: latest } = await this.db
      .from('store_branding')
      .select('logo_path, app_icon_path, surface_color, background_color, primary_color')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();
    if (!latest || latest.app_icon_path || latest.logo_path !== expectedLogoPath) return;

    const surface = latest.surface_color || latest.background_color || DEFAULT_STORE_BRANDING_COLORS.surfaceColor;
    const primary = latest.primary_color || DEFAULT_STORE_BRANDING_COLORS.primaryColor;
    const { pwaPathsMap, uploadedPaths } = await this.generateAndUploadPwaFromLogoPath(
      tenantId,
      storeId,
      expectedLogoPath,
      surface,
      primary,
    );
    const { data: rpcRes, error: rpcErr } = await this.db.rpc('set_store_branding_asset_atomic', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_actor_user_id: actorUserId,
      p_slot: 'app_icon',
      p_object_path: null,
      p_app_icon_mime: null,
      p_pwa_paths: pwaPathsMap,
    });
    if (rpcErr) {
      for (const p of uploadedPaths) await this.tryCleanupObject(tenantId, storeId, p);
      throw new InternalServerErrorException('Não foi possível sincronizar os ícones PWA da loja.');
    }
    const obsoletePaths: string[] = Array.isArray(rpcRes?.obsoletePaths) ? rpcRes.obsoletePaths : [];
    for (const oldPath of obsoletePaths) {
      await this.tryCleanupObject(tenantId, storeId, oldPath);
    }
  }

  async removeAsset(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    slot: BrandingAssetSlot,
  ) {
    const column = SLOT_COLUMN_MAP[slot];
    const maxAttempts = 4;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const { data: current, error: currentErr } = await this.db
        .from('store_branding')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle();

      if (currentErr) {
        throw new InternalServerErrorException('Erro ao consultar branding da loja.');
      }

      if (!current || (!current[column] && attempt === 1)) {
        return this.getStoreIdentityAndBrandingByIds(tenantId, storeId);
      }
      if (attempt > 1 && slot === 'app_icon' && current.app_icon_path) {
        // Another request re-uploaded a custom app_icon; do not overwrite its PWA icons.
        break;
      }

      const shouldClearPwa =
        (slot === 'app_icon' && !current.logo_path) ||
        (slot === 'logo' && !current.app_icon_path);
      const shouldRegeneratePwaFromLogo =
        slot === 'app_icon' &&
        typeof current.logo_path === 'string' &&
        current.logo_path.startsWith(`${tenantId}/${storeId}/`);

      const sourceLogoPath = shouldRegeneratePwaFromLogo ? String(current.logo_path) : null;
      const sourceSurface =
        current.surface_color || current.background_color || DEFAULT_STORE_BRANDING_COLORS.surfaceColor;
      const sourcePrimary = current.primary_color || DEFAULT_STORE_BRANDING_COLORS.primaryColor;

      let pwaPathsMap: Record<'192' | '512' | 'maskable' | 'apple', string> | null = shouldClearPwa
        ? { '192': '', '512': '', maskable: '', apple: '' }
        : null;
      let regeneratedUploadedPaths: string[] = [];

      if (shouldRegeneratePwaFromLogo && sourceLogoPath) {
        const gen = await this.generateAndUploadPwaFromLogoPath(
          tenantId,
          storeId,
          sourceLogoPath,
          sourceSurface,
          sourcePrimary,
        );
        pwaPathsMap = gen.pwaPathsMap;
        regeneratedUploadedPaths = gen.uploadedPaths;

        // Pre-commit CAS check across instances: if logo or colors changed while generating, discard stale variants and retry
        const { data: preCheck, error: preErr } = await this.db
          .from('store_branding')
          .select('logo_path, app_icon_path, surface_color, background_color, primary_color')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .maybeSingle();
        if (preErr) {
          for (const p of regeneratedUploadedPaths) await this.tryCleanupObject(tenantId, storeId, p);
          throw new InternalServerErrorException('Erro ao validar consistência do logotipo.');
        }
        const preSurface =
          preCheck?.surface_color || preCheck?.background_color || DEFAULT_STORE_BRANDING_COLORS.surfaceColor;
        const prePrimary = preCheck?.primary_color || DEFAULT_STORE_BRANDING_COLORS.primaryColor;
        if (
          !preCheck ||
          preCheck.logo_path !== sourceLogoPath ||
          preSurface !== sourceSurface ||
          prePrimary !== sourcePrimary
        ) {
          for (const p of regeneratedUploadedPaths) await this.tryCleanupObject(tenantId, storeId, p);
          if (attempt === maxAttempts) {
            throw new ConflictException('O logotipo foi alterado simultaneamente. Tente remover o ícone novamente.');
          }
          continue;
        }
      }

      const { data: rpcRes, error: rpcErr } = await this.db.rpc('set_store_branding_asset_atomic', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_actor_user_id: actorUserId,
        p_slot: slot,
        p_object_path: null,
        p_app_icon_mime: null,
        p_pwa_paths: pwaPathsMap,
      });

      if (rpcErr) {
        for (const p of regeneratedUploadedPaths) {
          await this.tryCleanupObject(tenantId, storeId, p);
        }
        throw new InternalServerErrorException('Não foi possível remover a imagem.');
      }

      const obsoletePaths: string[] = Array.isArray(rpcRes?.obsoletePaths) ? rpcRes.obsoletePaths : [];
      for (const oldPath of obsoletePaths) {
        await this.tryCleanupObject(tenantId, storeId, oldPath);
      }

      if (shouldRegeneratePwaFromLogo && sourceLogoPath) {
        const { data: after } = await this.db
          .from('store_branding')
          .select('logo_path, app_icon_path, surface_color, background_color, primary_color')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .maybeSingle();
        const afterSurface =
          after?.surface_color || after?.background_color || DEFAULT_STORE_BRANDING_COLORS.surfaceColor;
        const afterPrimary = after?.primary_color || DEFAULT_STORE_BRANDING_COLORS.primaryColor;
        if (
          after &&
          !after.app_icon_path &&
          after.logo_path &&
          (after.logo_path !== sourceLogoPath || afterSurface !== sourceSurface || afterPrimary !== sourcePrimary)
        ) {
          if (attempt === maxAttempts) {
            throw new ConflictException('O logotipo foi alterado simultaneamente. Tente remover o ícone novamente.');
          }
          continue;
        }
      }
      break;
    }

    await this.db
      .from('audit_logs')
      .insert({
        tenant_id: tenantId,
        user_id: actorUserId,
        action: 'STORE_BRANDING_ASSET_REMOVED',
        entity_type: 'store_branding',
        entity_id: storeId,
        new_values: { slot },
      })
      .then(() => undefined);

    return this.getStoreIdentityAndBrandingByIds(tenantId, storeId);
  }
}

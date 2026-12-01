import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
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
import { validateBrandingImageUpload } from '../../core/security/image-upload.validator.js';
import { versionMatches } from '../settings-audit.js';

const BRANDING_BUCKET = 'store-branding';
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
export class BrandingService {
  private readonly logger = new Logger(BrandingService.name);

  constructor(private readonly supabase: SupabaseService) {}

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
    const { data: current, error: currentErr } = await this.db
      .from('store_branding')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (currentErr) {
      throw new InternalServerErrorException('Erro ao consultar identidade visual atual.');
    }

    if (current && input.expectedUpdatedAt === null) {
      throw new ConflictException('A identidade visual já foi cadastrada por outro operador. Recarregue antes de salvar.');
    }
    if (current && input.expectedUpdatedAt && !versionMatches(current.updated_at, input.expectedUpdatedAt)) {
      throw new ConflictException('A identidade visual foi alterada por outro operador. Recarregue antes de salvar.');
    }
    if (!current && input.expectedUpdatedAt) {
      throw new ConflictException('A identidade visual foi alterada. Recarregue antes de salvar.');
    }

    const nextPayload = {
      tenant_id: tenantId,
      store_id: storeId,
      display_name: input.displayName !== undefined ? input.displayName : (current?.display_name ?? null),
      description: input.description !== undefined ? input.description : (current?.description ?? null),
      primary_color: input.primaryColor !== undefined ? input.primaryColor : (current?.primary_color ?? null),
      accent_color: input.accentColor !== undefined ? input.accentColor : (current?.accent_color ?? null),
      background_color:
        input.backgroundColor !== undefined ? input.backgroundColor : (current?.background_color ?? null),
      surface_color: input.surfaceColor !== undefined ? input.surfaceColor : (current?.surface_color ?? null),
      text_color: input.textColor !== undefined ? input.textColor : (current?.text_color ?? null),
      updated_by_user_id: actorUserId,
    };

    const { error: upsertErr } = await this.db
      .from('store_branding')
      .upsert(nextPayload, { onConflict: 'tenant_id,store_id' });

    if (upsertErr) {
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
          displayName: nextPayload.display_name,
          primaryColor: nextPayload.primary_color,
          accentColor: nextPayload.accent_color,
        },
      })
      .then(({ error }) => {
        if (error) this.logger.warn(`Audit log STORE_BRANDING_UPDATED failed: ${error.code ?? error.message}`);
      });

    return this.getStoreIdentityAndBrandingByIds(tenantId, storeId);
  }

  private async tryCleanupObject(tenantId: string, storeId: string, objectPath: string): Promise<boolean> {
    try {
      const { error } = await this.db.storage.from(BRANDING_BUCKET).remove([objectPath]);
      if (error) {
        await this.db
          .from('store_branding_cleanup')
          .upsert(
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

  async uploadAsset(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    slot: BrandingAssetSlot,
    file?: { buffer?: Buffer; originalname?: string; mimetype?: string },
  ) {
    const validated = validateBrandingImageUpload(slot, file);
    const column = SLOT_COLUMN_MAP[slot];

    const { data: current, error: currentErr } = await this.db
      .from('store_branding')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (currentErr) {
      throw new InternalServerErrorException('Erro ao consultar branding da loja.');
    }

    const fileName = `${randomUUID()}.${validated.ext}`;
    const objectPath = `${tenantId}/${storeId}/${slot}/${fileName}`;

    const queued = await this.db.from('store_branding_cleanup').upsert(
      {
        tenant_id: tenantId,
        store_id: storeId,
        object_path: objectPath,
        state: 'pending',
        attempts: 0,
        next_attempt_at: new Date(Date.now() + 60 * 60_000).toISOString(),
        last_error: null,
      },
      { onConflict: 'object_path' },
    );
    if (queued.error) {
      throw new InternalServerErrorException('Não foi possível preparar o envio da imagem.');
    }

    const bucket = this.db.storage.from(BRANDING_BUCKET);
    const { error: uploadError } = await bucket.upload(objectPath, file!.buffer!, {
      contentType: validated.mimeType,
      cacheControl: '31536000',
      upsert: false,
    });
    if (uploadError) {
      await this.tryCleanupObject(tenantId, storeId, objectPath);
      throw new InternalServerErrorException('Não foi possível armazenar a imagem enviada.');
    }

    const upsertRow: Record<string, unknown> = {
      tenant_id: tenantId,
      store_id: storeId,
      [column]: objectPath,
      updated_by_user_id: actorUserId,
    };
    if (slot === 'app_icon') {
      upsertRow.app_icon_mime = validated.mimeType;
    }

    const { error: saveErr } = await this.db
      .from('store_branding')
      .upsert(upsertRow, { onConflict: 'tenant_id,store_id' });

    if (saveErr) {
      await this.tryCleanupObject(tenantId, storeId, objectPath);
      throw new InternalServerErrorException('Não foi possível vincular a imagem ao estabelecimento.');
    }

    await this.db
      .from('store_branding_cleanup')
      .update({ state: 'completed', last_error: null })
      .eq('object_path', objectPath);

    const previousPath = current?.[column];
    if (typeof previousPath === 'string' && previousPath && previousPath !== objectPath) {
      await this.tryCleanupObject(tenantId, storeId, previousPath);
    }

    await this.db
      .from('audit_logs')
      .insert({
        tenant_id: tenantId,
        user_id: actorUserId,
        action: 'STORE_BRANDING_ASSET_UPLOADED',
        entity_type: 'store_branding',
        entity_id: storeId,
        new_values: { slot, format: validated.format, width: validated.width, height: validated.height },
      })
      .then(() => undefined);

    return this.getStoreIdentityAndBrandingByIds(tenantId, storeId);
  }

  async removeAsset(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    slot: BrandingAssetSlot,
  ) {
    const column = SLOT_COLUMN_MAP[slot];
    const { data: current, error: currentErr } = await this.db
      .from('store_branding')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (currentErr) {
      throw new InternalServerErrorException('Erro ao consultar branding da loja.');
    }

    if (!current || !current[column]) {
      return this.getStoreIdentityAndBrandingByIds(tenantId, storeId);
    }

    const previousPath = String(current[column]);
    const patch: Record<string, unknown> = {
      [column]: null,
      updated_by_user_id: actorUserId,
    };
    if (slot === 'app_icon') {
      patch.app_icon_mime = null;
    }

    const { error: updateErr } = await this.db
      .from('store_branding')
      .update(patch)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId);

    if (updateErr) {
      throw new InternalServerErrorException('Não foi possível remover a imagem.');
    }

    await this.tryCleanupObject(tenantId, storeId, previousPath);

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

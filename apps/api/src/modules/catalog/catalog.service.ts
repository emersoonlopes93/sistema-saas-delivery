import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { calculateCatalogPrice, InvalidCatalogSelection, PricedGroup, Selection } from './catalog-pricing.js';
import { randomUUID } from 'node:crypto';

type Table = 'catalog_categories' | 'catalog_products' | 'catalog_variants' | 'catalog_modifier_groups' | 'catalog_modifier_options';
@Injectable()
export class CatalogService {
  constructor(private readonly supabase: SupabaseService) {}
  private get db() { return this.supabase.getAdminClient(); }
  private fail(error: any): never {
    if (error?.code === '23505') throw new ConflictException('Já existe um registro com este identificador');
    if (error?.code === '23503' || error?.code === '23514') throw new BadRequestException('Relacionamento ou dados de catálogo inválidos');
    throw new InternalServerErrorException('Não foi possível acessar o catálogo');
  }
  async list(table: Table, tenantId: string, filters: Record<string, string> = {}, limit = 50, offset = 0) {
    let query = this.db.from(table).select('*', { count: 'exact' }).eq('tenant_id', tenantId);
    for (const [key, value] of Object.entries(filters)) query = query.eq(key, value);
    const { data, error, count } = await query.order('position').range(offset, offset + limit - 1);
    if (error) this.fail(error);
    return { items: data ?? [], total: count ?? 0, limit, offset };
  }
  async get(table: Table, tenantId: string, id: string) {
    const { data, error } = await this.db.from(table).select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new NotFoundException('Registro não encontrado');
    return data;
  }
  async create(table: Table, tenantId: string, value: Record<string, unknown>) {
    const { data, error } = await this.db.from(table).insert({ ...value, tenant_id: tenantId }).select().single();
    if (error || !data) this.fail(error);
    return data;
  }
  async update(table: Table, tenantId: string, id: string, value: Record<string, unknown>) {
    const { data, error } = await this.db.from(table).update(value).eq('tenant_id', tenantId).eq('id', id).select().maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new NotFoundException('Registro não encontrado');
    return data;
  }
  async image(tenantId: string, productId: string) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (!product.image_path) return { url: null };
    const { data, error } = await this.db.storage.from('catalog-images').createSignedUrl(product.image_path, 60);
    if (error || !data) throw new InternalServerErrorException('Não foi possível carregar a imagem');
    return { url: data.signedUrl };
  }
  private async swapImage(tenantId: string, productId: string, previous: string | null, next: string | null) {
    let query = this.db.from('catalog_products').update({ image_path: next }).eq('tenant_id', tenantId).eq('id', productId);
    query = previous === null ? query.is('image_path', null) : query.eq('image_path', previous);
    const { data, error } = await query.select('id').maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new ConflictException('A imagem foi alterada; atualize e tente novamente');
  }
  async uploadImage(tenantId: string, productId: string, file?: { buffer: Buffer; originalname: string; mimetype: string }) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (!file || !file.buffer?.length || file.buffer.length > 5 * 1024 * 1024) throw new BadRequestException('Imagem inválida ou maior que 5 MB');
    const ext = file.originalname.toLowerCase().split('.').pop();
    const png = ext === 'png' && file.mimetype === 'image/png' && file.buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const jpeg = (ext === 'jpg' || ext === 'jpeg') && file.mimetype === 'image/jpeg' && file.buffer.subarray(0, 3).equals(Buffer.from([255,216,255]));
    const webp = ext === 'webp' && file.mimetype === 'image/webp' && file.buffer.subarray(0, 4).toString('ascii') === 'RIFF' && file.buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    if (!png && !jpeg && !webp) throw new BadRequestException('Use uma imagem PNG, JPEG ou WebP válida');
    const path = `${tenantId}/${productId}/${randomUUID()}.${png ? 'png' : jpeg ? 'jpg' : 'webp'}`;
    const bucket = this.db.storage.from('catalog-images');
    const { error } = await bucket.upload(path, file.buffer, { contentType: file.mimetype, upsert: false });
    if (error) throw new InternalServerErrorException('Não foi possível enviar a imagem');
    try { await this.swapImage(tenantId, productId, product.image_path, path); }
    catch (failure) { await bucket.remove([path]); throw failure; }
    const cleanup = product.image_path ? await bucket.remove([product.image_path]) : null;
    return { uploaded: true, cleanupPending: !!cleanup?.error };
  }
  async removeImage(tenantId: string, productId: string) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (!product.image_path) return { removed: true, cleanupPending: false };
    await this.swapImage(tenantId, productId, product.image_path, null);
    const { error } = await this.db.storage.from('catalog-images').remove([product.image_path]);
    return { removed: true, cleanupPending: !!error };
  }
  async associate(tenantId: string, productId: string, groupId: string) {
    const { data, error } = await this.db.from('catalog_product_groups').insert({ tenant_id: tenantId, product_id: productId, group_id: groupId }).select().single();
    if (error || !data) this.fail(error);
    return data;
  }
  async availability(tenantId: string, storeId: string, productId: string, variantId: string, value: Record<string, unknown>) {
    const { data, error } = await this.db.from('catalog_store_variants').upsert({ ...value, tenant_id: tenantId, store_id: storeId, product_id: productId, variant_id: variantId }, { onConflict: 'tenant_id,store_id,variant_id' }).select().single();
    if (error || !data) this.fail(error);
    return data;
  }
  async price(tenantId: string, storeId: string, productId: string, variantId: string, selections: Selection[]) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (product.status !== 'active') throw new BadRequestException('Produto indisponível');
    const category = await this.get('catalog_categories', tenantId, product.category_id);
    if (!category.active) throw new BadRequestException('Categoria indisponível');
    const { data: variant, error: variantError } = await this.db.from('catalog_variants').select('*').eq('tenant_id', tenantId).eq('product_id', productId).eq('id', variantId).eq('active', true).maybeSingle();
    if (variantError) this.fail(variantError);
    if (!variant) throw new BadRequestException('Variação indisponível');
    const { data: storeVariant, error: availabilityError } = await this.db.from('catalog_store_variants').select('*').eq('tenant_id', tenantId).eq('store_id', storeId).eq('product_id', productId).eq('variant_id', variantId).eq('available', true).maybeSingle();
    if (availabilityError) this.fail(availabilityError);
    if (!storeVariant) throw new BadRequestException('Variação indisponível nesta loja');
    const { data: links, error: linkError } = await this.db.from('catalog_product_groups').select('group_id').eq('tenant_id', tenantId).eq('product_id', productId);
    if (linkError) this.fail(linkError);
    const ids = (links ?? []).map(link => link.group_id);
    let groups: PricedGroup[] = [];
    if (ids.length) {
      const { data, error } = await this.db.from('catalog_modifier_groups').select('id,min_quantity,max_quantity,free_quantity,max_per_option,active').eq('tenant_id', tenantId).in('id', ids);
      if (error) this.fail(error);
      const { data: options, error: optionError } = await this.db.from('catalog_modifier_options').select('id,group_id,price_cents,max_quantity,active').eq('tenant_id', tenantId).in('group_id', ids);
      if (optionError) this.fail(optionError);
      groups = (data ?? []).map(g => ({ ...g, options: (options ?? []).filter(o => o.group_id === g.id) }));
    }
    try { return calculateCatalogPrice(storeVariant.price_override_cents ?? variant.price_cents, groups, selections); }
    catch (error) { if (error instanceof InvalidCatalogSelection) throw new BadRequestException(error.message); throw error; }
  }
}

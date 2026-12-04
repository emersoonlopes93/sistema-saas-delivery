import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CommercialActor, CommercialScopeService } from './commercial-scope.js';

export interface ProductLabelView {
  id: string;
  name: string;
  tone: string;
}

@Injectable()
export class LabelsService {
  constructor(private readonly supabase: SupabaseService, private readonly scope: CommercialScopeService) {}
  private get db() { return this.supabase.getAdminClient(); }

  async list(tenantId: string, activeOnly = false) {
    let query = this.db.from('catalog_labels').select('id,name,tone,active,created_at,updated_at').eq('tenant_id', tenantId);
    if (activeOnly) query = query.eq('active', true);
    const { data, error } = await query.order('name').order('id');
    if (error) throw new InternalServerErrorException('Não foi possível listar as etiquetas.');
    return { items: data ?? [] };
  }

  async create(actor: CommercialActor, input: { name: string; tone: string; active: boolean }) {
    await this.scope.assertTenantWide(actor);
    const { data, error } = await this.db
      .from('catalog_labels')
      .insert({ tenant_id: actor.tenantId, name: input.name.trim(), tone: input.tone, active: input.active })
      .select('id,name,tone,active,created_at,updated_at')
      .single();
    if (error) {
      if (error.code === '23505') throw new ConflictException('Já existe uma etiqueta com este nome.');
      throw new InternalServerErrorException('Não foi possível criar a etiqueta.');
    }
    return data;
  }

  async update(actor: CommercialActor, id: string, input: { name: string; tone: string; active: boolean }) {
    await this.scope.assertTenantWide(actor);
    const { data, error } = await this.db
      .from('catalog_labels')
      .update({ name: input.name.trim(), tone: input.tone, active: input.active })
      .eq('tenant_id', actor.tenantId)
      .eq('id', id)
      .select('id,name,tone,active,created_at,updated_at')
      .maybeSingle();
    if (error) {
      if (error.code === '23505') throw new ConflictException('Já existe uma etiqueta com este nome.');
      throw new InternalServerErrorException('Não foi possível atualizar a etiqueta.');
    }
    if (!data) throw new NotFoundException('Etiqueta não encontrada.');
    return data;
  }

  async getProductLabels(tenantId: string, productId: string) {
    const prod = await this.db.from('catalog_products').select('id').eq('tenant_id', tenantId).eq('id', productId).maybeSingle();
    if (prod.error) throw new InternalServerErrorException('Não foi possível consultar as etiquetas do produto.');
    if (!prod.data) throw new NotFoundException('Produto não encontrado.');
    const map = await this.getLabelsByProducts(tenantId, [productId], false);
    return { items: map.get(productId) ?? [] };
  }

  async getLabelsByProducts(tenantId: string, productIds: string[], activeOnly = true): Promise<Map<string, ProductLabelView[]>> {
    const out = new Map<string, ProductLabelView[]>();
    if (!productIds.length) return out;
    const links = await this.db
      .from('catalog_product_labels')
      .select('product_id,label_id')
      .eq('tenant_id', tenantId)
      .in('product_id', productIds);
    if (links.error) throw new InternalServerErrorException('Não foi possível carregar as etiquetas.');
    const labelIds = [...new Set((links.data ?? []).map((r: any) => r.label_id))];
    if (!labelIds.length) return out;
    let labelsQuery = this.db.from('catalog_labels').select('id,name,tone,active').eq('tenant_id', tenantId).in('id', labelIds);
    if (activeOnly) labelsQuery = labelsQuery.eq('active', true);
    const labelsRes = await labelsQuery;
    if (labelsRes.error) throw new InternalServerErrorException('Não foi possível carregar as etiquetas.');
    const labelMap = new Map((labelsRes.data ?? []).map((l: any) => [l.id, { id: l.id, name: l.name, tone: l.tone }]));
    for (const row of links.data ?? []) {
      const label = labelMap.get((row as any).label_id);
      if (!label) continue;
      const pid = (row as any).product_id;
      const list = out.get(pid) ?? [];
      list.push(label);
      out.set(pid, list);
    }
    return out;
  }

  async setProductLabels(actor: CommercialActor, productId: string, labelIds: string[]) {
    await this.scope.assertTenantWide(actor);
    const uniqueIds = [...new Set(labelIds)];
    const prod = await this.db.from('catalog_products').select('id,status').eq('tenant_id', actor.tenantId).eq('id', productId).maybeSingle();
    if (prod.error) throw new InternalServerErrorException('Não foi possível validar o produto.');
    if (!prod.data) throw new NotFoundException('Produto não encontrado.');
    if (prod.data.status === 'archived') throw new ConflictException('Produtos arquivados não podem ser alterados.');

    if (uniqueIds.length) {
      const valid = await this.db.from('catalog_labels').select('id').eq('tenant_id', actor.tenantId).in('id', uniqueIds);
      if (valid.error) throw new InternalServerErrorException('Não foi possível validar as etiquetas.');
      if ((valid.data ?? []).length !== uniqueIds.length) {
        throw new BadRequestException('Uma ou mais etiquetas são inválidas para este tenant.');
      }
    }

    const del = await this.db.from('catalog_product_labels').delete().eq('tenant_id', actor.tenantId).eq('product_id', productId);
    if (del.error) throw new InternalServerErrorException('Não foi possível atualizar as etiquetas.');
    if (uniqueIds.length) {
      const ins = await this.db.from('catalog_product_labels').insert(
        uniqueIds.map((labelId) => ({ tenant_id: actor.tenantId, product_id: productId, label_id: labelId })),
      );
      if (ins.error) throw new InternalServerErrorException('Não foi possível vincular as etiquetas.');
    }
    return this.getProductLabels(actor.tenantId, productId);
  }
}

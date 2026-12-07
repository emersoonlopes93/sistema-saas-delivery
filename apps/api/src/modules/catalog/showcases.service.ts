import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException, UnprocessableEntityException, Optional, Inject } from '@nestjs/common';
import type { ShowcaseInput } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CommercialActor, CommercialScopeService } from './commercial-scope.js';
import { LabelsService, type ProductLabelView } from './labels.service.js';
import { PizzasService } from './pizzas.service.js';

interface EligibleEntry {
  id: string;
  productKind: 'simple' | 'combo' | 'pizza';
  name: string;
  description: string | null;
  categoryId: string;
  imagePath: string | null;
  createdAt: string;
  minPriceCents: number;
  priceFrom?: boolean;
  originalPriceCents: number | null;
  hasRealOffer: boolean;
  savingsCents: number;
  comboVersion: number | null;
}

export interface ShowcaseItemView {
  id: string;
  productKind: 'simple' | 'combo' | 'pizza';
  name: string;
  description: string | null;
  categoryId: string;
  minPriceCents: number;
  priceFrom?: boolean;
  originalPriceCents: number | null;
  savingsCents: number;
  comboVersion: number | null;
  imageUrl: string | null;
  labels: ProductLabelView[];
}

export interface ResolvedShowcaseView {
  id: string;
  name: string;
  kind: string;
  sortMode: string;
  maxItems: number;
  label: ProductLabelView | null;
  items: ShowcaseItemView[];
  emptyReason?: string;
}

@Injectable()
export class ShowcasesService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly scope: CommercialScopeService,
    private readonly labels: LabelsService,
    @Optional() @Inject(PizzasService) private readonly pizzas?: PizzasService,
  ) {}
  private get db() { return this.supabase.getAdminClient(); }

  private mapRpcError(error: { message?: string } | null): never {
    const msg = String(error?.message ?? '');
    if (msg.includes('showcase_revision_conflict')) {
      throw new ConflictException('A vitrine foi alterada por outra pessoa. Recarregue e tente novamente.');
    }
    if (msg.includes('showcase_not_found')) throw new NotFoundException('Vitrine não encontrada.');
    if (msg.includes('showcase_archived')) throw new ConflictException('Esta vitrine está arquivada.');
    throw new InternalServerErrorException('Não foi possível salvar a vitrine.');
  }

  private async validateReferences(tenantId: string, input: ShowcaseInput) {
    if (input.labelId) {
      const lbl = await this.db.from('catalog_labels').select('id').eq('tenant_id', tenantId).eq('id', input.labelId).maybeSingle();
      if (lbl.error) throw new InternalServerErrorException('Não foi possível validar a etiqueta.');
      if (!lbl.data) throw new BadRequestException('Etiqueta inválida.');
    }
    if (input.productIds.length) {
      const prods = await this.db.from('catalog_products').select('id,status').eq('tenant_id', tenantId).in('id', input.productIds);
      if (prods.error) throw new InternalServerErrorException('Não foi possível validar os produtos da vitrine.');
      const valid = new Map((prods.data ?? []).map((p: any) => [p.id, p]));
      for (const pid of input.productIds) {
        const row: any = valid.get(pid);
        if (!row) throw new BadRequestException('Produto inválido para esta vitrine.');
        if (row.status === 'archived') throw new UnprocessableEntityException('Não é possível incluir produtos arquivados na vitrine.');
      }
    }
  }

  async list(tenantId: string, storeId: string, filters: { status?: string; search?: string } = {}) {
    let query = this.db
      .from('catalog_showcases')
      .select('id,name,kind,status,max_items,sort_mode,period_days,min_evidence,label_id,position,revision,valid_from,valid_until,days_of_week,time_start,time_end,updated_at')
      .eq('tenant_id', tenantId);
    if (filters.status) query = query.eq('status', filters.status);
    const showcases = await query.order('position').order('id');
    if (showcases.error) throw new InternalServerErrorException('Não foi possível listar as vitrines.');
    const rows = showcases.data ?? [];
    const ids = rows.map((r: any) => r.id);
    const labelIds = [...new Set(rows.map((r: any) => r.label_id).filter(Boolean))];
    const [storeLinks, itemLinks, labelRows] = await Promise.all([
      ids.length ? this.db.from('catalog_showcase_stores').select('showcase_id').eq('tenant_id', tenantId).eq('store_id', storeId).in('showcase_id', ids) : { data: [], error: null },
      ids.length ? this.db.from('catalog_showcase_items').select('showcase_id,product_id').eq('tenant_id', tenantId).in('showcase_id', ids) : { data: [], error: null },
      labelIds.length ? this.db.from('catalog_labels').select('id,name,tone').eq('tenant_id', tenantId).in('id', labelIds) : { data: [], error: null },
    ]);
    if (storeLinks.error || itemLinks.error || labelRows.error) throw new InternalServerErrorException('Não foi possível carregar as vitrines.');
    const storeSet = new Set((storeLinks.data ?? []).map((s: any) => s.showcase_id));
    const countMap = new Map<string, number>();
    for (const link of itemLinks.data ?? []) {
      const sid = (link as any).showcase_id;
      countMap.set(sid, (countMap.get(sid) ?? 0) + 1);
    }
    const labelMap = new Map((labelRows.data ?? []).map((l: any) => [l.id, { id: l.id, name: l.name, tone: l.tone }]));
    const needle = filters.search?.trim().toLowerCase();
    const items = rows
      .filter((r: any) => !needle || String(r.name).toLowerCase().includes(needle))
      .map((r: any) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        status: r.status,
        maxItems: r.max_items,
        sortMode: r.sort_mode,
        periodDays: r.period_days,
        minEvidence: r.min_evidence,
        position: r.position,
        revision: r.revision,
        appliesToStore: storeSet.has(r.id),
        itemCount: countMap.get(r.id) ?? 0,
        label: r.label_id ? labelMap.get(r.label_id) ?? null : null,
        schedule: { validFrom: r.valid_from, validUntil: r.valid_until, daysOfWeek: r.days_of_week, timeStart: r.time_start, timeEnd: r.time_end },
        updatedAt: r.updated_at,
      }));
    return { items };
  }

  async get(tenantId: string, storeId: string, id: string) {
    const row = await this.db.from('catalog_showcases').select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
    if (row.error) throw new InternalServerErrorException('Não foi possível carregar a vitrine.');
    if (!row.data) throw new NotFoundException('Vitrine não encontrada.');
    const [items, storeLink] = await Promise.all([
      this.db.from('catalog_showcase_items').select('product_id,position').eq('tenant_id', tenantId).eq('showcase_id', id).order('position'),
      this.db.from('catalog_showcase_stores').select('store_id').eq('tenant_id', tenantId).eq('showcase_id', id).eq('store_id', storeId).maybeSingle(),
    ]);
    if (items.error || storeLink.error) throw new InternalServerErrorException('Não foi possível carregar os itens da vitrine.');
    return {
      id: row.data.id,
      name: row.data.name,
      kind: row.data.kind,
      status: row.data.status,
      maxItems: row.data.max_items,
      sortMode: row.data.sort_mode,
      periodDays: row.data.period_days,
      minEvidence: row.data.min_evidence,
      labelId: row.data.label_id ?? null,
      position: row.data.position,
      revision: row.data.revision,
      appliesToStore: Boolean(storeLink.data),
      productIds: (items.data ?? []).map((i: any) => i.product_id),
      schedule: { validFrom: row.data.valid_from, validUntil: row.data.valid_until, daysOfWeek: row.data.days_of_week, timeStart: row.data.time_start, timeEnd: row.data.time_end },
      updatedAt: row.data.updated_at,
    };
  }

  async create(actor: CommercialActor, input: ShowcaseInput) {
    await this.scope.assertTenantWide(actor);
    await this.validateReferences(actor.tenantId, input);
    const { data, error } = await this.db.rpc('save_showcase', {
      p_tenant_id: actor.tenantId,
      p_showcase_id: null,
      p_expected_revision: null,
      p_fields: {
        name: input.name,
        kind: input.kind,
        maxItems: input.maxItems,
        sortMode: input.sortMode,
        periodDays: input.periodDays,
        minEvidence: input.minEvidence,
        labelId: input.labelId ?? null,
        position: input.position,
        schedule: input.schedule ?? {},
      },
      p_product_ids: input.productIds,
    });
    if (error) this.mapRpcError(error);
    return data;
  }

  async update(actor: CommercialActor, id: string, input: ShowcaseInput) {
    await this.scope.assertTenantWide(actor);
    if (!input.expectedRevision) throw new BadRequestException('Informe expectedRevision para editar a vitrine.');
    await this.validateReferences(actor.tenantId, input);
    const { data, error } = await this.db.rpc('save_showcase', {
      p_tenant_id: actor.tenantId,
      p_showcase_id: id,
      p_expected_revision: input.expectedRevision,
      p_fields: {
        name: input.name,
        kind: input.kind,
        maxItems: input.maxItems,
        sortMode: input.sortMode,
        periodDays: input.periodDays,
        minEvidence: input.minEvidence,
        labelId: input.labelId ?? null,
        position: input.position,
        schedule: input.schedule ?? {},
      },
      p_product_ids: input.productIds,
    });
    if (error) this.mapRpcError(error);
    return data;
  }

  async setStatus(actor: CommercialActor, id: string, status: 'draft' | 'active' | 'paused' | 'archived', expectedRevision?: number) {
    await this.scope.assertTenantWide(actor);
    const existing = await this.db.from('catalog_showcases').select('id,status,revision').eq('tenant_id', actor.tenantId).eq('id', id).maybeSingle();
    if (existing.error) throw new InternalServerErrorException('Não foi possível atualizar a vitrine.');
    if (!existing.data) throw new NotFoundException('Vitrine não encontrada.');
    if (existing.data.status === 'archived') throw new ConflictException('Esta vitrine está arquivada.');
    if (expectedRevision !== undefined && existing.data.revision !== expectedRevision) {
      throw new ConflictException('A vitrine foi alterada por outra pessoa. Recarregue e tente novamente.');
    }
    let query = this.db
      .from('catalog_showcases')
      .update({ status, revision: existing.data.revision + 1 })
      .eq('tenant_id', actor.tenantId)
      .eq('id', id)
      .eq('revision', existing.data.revision);
    const upd = await query.select('id,status,revision').maybeSingle();
    if (upd.error) throw new InternalServerErrorException('Não foi possível atualizar o status da vitrine.');
    if (!upd.data) throw new ConflictException('A vitrine foi alterada por outra pessoa. Recarregue e tente novamente.');
    return upd.data;
  }

  /** Aplicabilidade da vitrine na unidade ativa (sem afetar outras lojas). */
  async setStoreApplicability(actor: CommercialActor, id: string, applies: boolean) {
    await this.scope.assertStoreScope(actor, actor.storeId);
    const existing = await this.db.from('catalog_showcases').select('id,status').eq('tenant_id', actor.tenantId).eq('id', id).maybeSingle();
    if (existing.error) throw new InternalServerErrorException('Não foi possível validar a vitrine.');
    if (!existing.data) throw new NotFoundException('Vitrine não encontrada.');
    if (existing.data.status === 'archived') throw new ConflictException('Esta vitrine está arquivada.');

    if (applies) {
      const up = await this.db.from('catalog_showcase_stores').upsert(
        { tenant_id: actor.tenantId, showcase_id: id, store_id: actor.storeId },
        { onConflict: 'tenant_id,showcase_id,store_id' },
      );
      if (up.error) throw new InternalServerErrorException('Não foi possível vincular a vitrine à unidade.');
    } else {
      const del = await this.db.from('catalog_showcase_stores').delete()
        .eq('tenant_id', actor.tenantId).eq('showcase_id', id).eq('store_id', actor.storeId);
      if (del.error) throw new InternalServerErrorException('Não foi possível desvincular a vitrine da unidade.');
    }
    return { showcaseId: id, storeId: actor.storeId, applies };
  }

  async preview(tenantId: string, storeId: string, id: string): Promise<ResolvedShowcaseView> {
    const resolved = await this.resolveShowcasesForStore(tenantId, storeId, { previewShowcaseId: id });
    if (!resolved.length) throw new NotFoundException('Vitrine não encontrada.');
    return resolved[0];
  }

  /** Resolve vitrines elegíveis na loja (sem duplicar produtos, sem descontos fictícios e sem rankings falsos). */
  async resolveShowcasesForStore(tenantId: string, storeId: string, opts?: { previewShowcaseId?: string }): Promise<ResolvedShowcaseView[]> {
    const isPreview = Boolean(opts?.previewShowcaseId);
    let showcaseRows: any[] = [];
    if (opts?.previewShowcaseId) {
      const res = await this.db.from('catalog_showcases').select('*').eq('tenant_id', tenantId).eq('id', opts.previewShowcaseId).maybeSingle();
      if (res.error) throw new InternalServerErrorException('Não foi possível carregar a vitrine.');
      if (!res.data) return [];
      showcaseRows = [res.data];
    } else {
      const res = await this.db.rpc('showcases_for_store', { p_tenant_id: tenantId, p_store_id: storeId });
      if (res.error) throw new InternalServerErrorException('Não foi possível carregar as vitrines.');
      showcaseRows = (res.data as any[]) ?? [];
    }
    if (!showcaseRows.length) return [];

    // Carrega produtos simples elegíveis + combos vendáveis na loja.
    const [categoriesRes, comboSummaryRes] = await Promise.all([
      this.db.from('catalog_categories').select('id').eq('tenant_id', tenantId).eq('active', true),
      this.db.rpc('combo_storefront_summary', { p_tenant_id: tenantId, p_store_id: storeId }),
    ]);
    if (categoriesRes.error || comboSummaryRes.error) throw new InternalServerErrorException('Não foi possível carregar o catálogo elegível.');
    const activeCatIds = (categoriesRes.data ?? []).map((c: any) => c.id);

    const eligibleMap = new Map<string, EligibleEntry>();
    if (activeCatIds.length) {
      const simpleRes = await this.db
        .from('catalog_products')
        .select('id,name,description,category_id,image_path,created_at')
        .eq('tenant_id', tenantId)
        .eq('product_kind', 'simple')
        .eq('status', 'active')
        .in('category_id', activeCatIds);
      if (simpleRes.error) throw new InternalServerErrorException('Não foi possível carregar os produtos elegíveis.');
      const simpleProds = simpleRes.data ?? [];
      const simpleIds = simpleProds.map((p: any) => p.id);
      const commercial = simpleIds.length ? await this.db.rpc('catalog_public_price_summaries', { p_tenant_id: tenantId, p_store_id: storeId, p_product_ids: simpleIds }) : { data: [], error: null };
      if (commercial.error) throw new InternalServerErrorException('Não foi possível consultar os preços.');
      const commercialById = new Map<string, any>(((commercial.data as any[]) ?? []).map(p => [p.id,p]));
      const [availRes, varRes] = await Promise.all([
        simpleIds.length
          ? this.db.from('catalog_store_variants').select('product_id,variant_id,price_override_cents').eq('tenant_id', tenantId).eq('store_id', storeId).eq('available', true).in('product_id', simpleIds)
          : { data: [], error: null },
        simpleIds.length
          ? this.db.from('catalog_variants').select('id,product_id,price_cents').eq('tenant_id', tenantId).eq('active', true).in('product_id', simpleIds)
          : { data: [], error: null },
      ]);
      if (availRes.error || varRes.error) throw new InternalServerErrorException('Não foi possível carregar preços da loja.');
      const varMap = new Map((varRes.data ?? []).map((v: any) => [v.id, v]));
      const byProd = new Map<string, Array<{ price: number; original: number | null }>>();
      for (const sv of availRes.data ?? []) {
        const v: any = varMap.get((sv as any).variant_id);
        if (!v || v.product_id !== (sv as any).product_id) continue;
        const effective = (sv as any).price_override_cents ?? v.price_cents;
        const realDiscount = (sv as any).price_override_cents !== null && (sv as any).price_override_cents < v.price_cents;
        const list = byProd.get(v.product_id) ?? [];
        list.push({ price: effective, original: realDiscount ? v.price_cents : null });
        byProd.set(v.product_id, list);
      }
      for (const p of simpleProds) {
        const offers = byProd.get(p.id);
        if (!offers?.length || !commercialById.has(p.id)) continue;
        offers.sort((a, b) => a.price - b.price);
        const best = offers[0];
        const discounted = best.original !== null && commercialById.get(p.id).minPriceCents === best.price ? best : null;
        eligibleMap.set(p.id, {
          id: p.id,
          productKind: 'simple',
          name: p.name,
          description: p.description ?? null,
          categoryId: p.category_id,
          imagePath: p.image_path ?? null,
          createdAt: p.created_at,
          minPriceCents: commercialById.get(p.id).minPriceCents,
          priceFrom: commercialById.get(p.id).priceFrom,
          originalPriceCents: discounted ? discounted.original : null,
          hasRealOffer: Boolean(discounted),
          savingsCents: discounted && discounted.original ? Math.max(0, discounted.original - discounted.price) : 0,
          comboVersion: null,
        });
      }
    }

    const comboSummaries = (comboSummaryRes.data as any[]) ?? [];
    if (comboSummaries.length) {
      const comboIds = comboSummaries.map((c) => c.productId);
      const comboProdsRes = await this.db
        .from('catalog_products')
        .select('id,name,description,category_id,image_path,created_at')
        .eq('tenant_id', tenantId)
        .in('id', comboIds);
      if (comboProdsRes.error) throw new InternalServerErrorException('Não foi possível carregar combos elegíveis.');
      const cpMap = new Map((comboProdsRes.data ?? []).map((p: any) => [p.id, p]));
      for (const cs of comboSummaries) {
        const cp: any = cpMap.get(cs.productId);
        if (!cp) continue;
        eligibleMap.set(cs.productId, {
          id: cs.productId,
          productKind: 'combo',
          name: cp.name,
          description: cp.description ?? null,
          categoryId: cp.category_id,
          imagePath: cp.image_path ?? null,
          createdAt: cp.created_at,
          minPriceCents: cs.minPriceCents,
          priceFrom: Boolean(cs.priceFrom),
          originalPriceCents: cs.savingsCents > 0 ? cs.referenceCents : null,
          hasRealOffer: cs.savingsCents > 0,
          savingsCents: cs.savingsCents ?? 0,
          comboVersion: cs.version,
        });
      }
    }

    const pizzas=await this.pizzas?.publicMenu(tenantId,storeId)??[];
    if(pizzas.length){
      const products=await this.db.from('catalog_products').select('id,image_path,created_at').eq('tenant_id',tenantId).in('id',pizzas.map((p)=>p.id));
      if(products.error)throw new InternalServerErrorException('Não foi possível carregar pizzas da vitrine.');
      const byId=new Map<string,any>((products.data??[]).map((p:any)=>[p.id,p]));
      for(const pizza of pizzas){const product=byId.get(pizza.id);if(!product)continue;
        eligibleMap.set(pizza.id,{id:pizza.id,productKind:'pizza',name:pizza.name,description:pizza.description,categoryId:pizza.categoryId,
          imagePath:product.image_path??null,createdAt:product.created_at,minPriceCents:pizza.minPriceCents,priceFrom:pizza.priceFrom??true,
          originalPriceCents:null,hasRealOffer:false,savingsCents:0,comboVersion:null});
      }
    }
    // Itens manuais e etiquetas das vitrines
    const manualShowcaseIds = showcaseRows.filter((s) => ['manual', 'featured', 'recommended', 'custom'].includes(s.kind)).map((s) => s.id);
    const showcaseLabelIds = [...new Set(showcaseRows.map((s) => s.label_id).filter(Boolean))];
    const [manualItemsRes, showcaseLabelsRes] = await Promise.all([
      manualShowcaseIds.length
        ? this.db.from('catalog_showcase_items').select('showcase_id,product_id,position').eq('tenant_id', tenantId).in('showcase_id', manualShowcaseIds).order('position')
        : { data: [], error: null },
      showcaseLabelIds.length
        ? this.db.from('catalog_labels').select('id,name,tone,active').eq('tenant_id', tenantId).eq('active', true).in('id', showcaseLabelIds)
        : { data: [], error: null },
    ]);
    if (manualItemsRes.error || showcaseLabelsRes.error) throw new InternalServerErrorException('Não foi possível resolver os itens das vitrines.');
    const showcaseLabelMap = new Map((showcaseLabelsRes.data ?? []).map((l: any) => [l.id, { id: l.id, name: l.name, tone: l.tone }]));
    const manualByShowcase = new Map<string, string[]>();
    for (const mi of manualItemsRes.data ?? []) {
      const sid = (mi as any).showcase_id;
      const list = manualByShowcase.get(sid) ?? [];
      list.push((mi as any).product_id);
      manualByShowcase.set(sid, list);
    }

    const nowMs = Date.now();
    const resolvedEntriesByShowcase: Array<{ row: any; entries: EligibleEntry[]; emptyReason?: string }> = [];
    const referencedProductIds = new Set<string>();

    for (const row of showcaseRows) {
      let entries: EligibleEntry[] = [];
      let emptyReason: string | undefined;

      if (['manual', 'featured', 'recommended', 'custom'].includes(row.kind)) {
        const seen = new Set<string>();
        for (const pid of manualByShowcase.get(row.id) ?? []) {
          if (seen.has(pid)) continue;
          const entry = eligibleMap.get(pid);
          if (entry) {
            seen.add(pid);
            entries.push(entry);
          }
        }
        if (!entries.length) emptyReason = 'Nenhum produto selecionado está ativo e disponível nesta unidade.';
      } else if (row.kind === 'best_sellers') {
        const since = new Date(nowMs - row.period_days * 86_400_000).toISOString();
        const bsRes = await this.db.rpc('showcase_best_sellers', {
          p_tenant_id: tenantId,
          p_store_id: storeId,
          p_since: since,
          p_limit: Math.min(50, row.max_items * 2),
          p_min_units: row.min_evidence,
        });
        if (bsRes.error) throw new InternalServerErrorException('Não foi possível apurar os mais vendidos.');
        for (const r of (bsRes.data as any[]) ?? []) {
          const entry = eligibleMap.get(r.product_id);
          if (entry) entries.push(entry);
        }
        if (!entries.length) emptyReason = `Sem evidência mínima de vendas (${row.min_evidence} unid.) nos últimos ${row.period_days} dias.`;
      } else if (row.kind === 'new_arrivals') {
        const cutoff = nowMs - row.period_days * 86_400_000;
        entries = [...eligibleMap.values()]
          .filter((e) => new Date(e.createdAt).getTime() >= cutoff)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || a.id.localeCompare(b.id));
        if (!entries.length) emptyReason = `Nenhum produto elegível cadastrado nos últimos ${row.period_days} dias.`;
      } else if (row.kind === 'combos') {
        entries = [...eligibleMap.values()].filter((e) => e.productKind === 'combo');
        if (!entries.length) emptyReason = 'Nenhum combo publicado e disponível nesta unidade.';
      } else if (row.kind === 'offers') {
        entries = [...eligibleMap.values()].filter((e) => e.hasRealOffer);
        if (!entries.length) emptyReason = 'Nenhuma oferta real vigente nesta unidade (combo com economia ou variação com preço promocional).';
      }

      if (row.sort_mode === 'name') {
        entries = [...entries].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      } else if (row.sort_mode === 'price_asc') {
        entries = [...entries].sort((a, b) => a.minPriceCents - b.minPriceCents || a.name.localeCompare(b.name, 'pt-BR'));
      } else if (row.sort_mode === 'price_desc') {
        entries = [...entries].sort((a, b) => b.minPriceCents - a.minPriceCents || a.name.localeCompare(b.name, 'pt-BR'));
      }

      entries = entries.slice(0, row.max_items);
      if (isPreview || entries.length > 0) {
        for (const e of entries) referencedProductIds.add(e.id);
        resolvedEntriesByShowcase.push({ row, entries, emptyReason: entries.length === 0 ? emptyReason : undefined });
      }
    }

    if (!resolvedEntriesByShowcase.length) return [];

    const allPids = [...referencedProductIds];
    const imagePaths = [...eligibleMap.values()]
      .filter((e) => referencedProductIds.has(e.id) && e.imagePath?.startsWith(`${tenantId}/${e.id}/`))
      .map((e) => e.imagePath as string);

    const signed = new Map<string, string>();
    if (imagePaths.length) {
      const batch = await this.db.storage.from('catalog-images').createSignedUrls(imagePaths, 600);
      if (!batch.error) {
        for (const item of batch.data ?? []) {
          if (!item.error && item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
        }
      }
    }
    const labelsByProduct = await this.labels.getLabelsByProducts(tenantId, allPids, true);

    return resolvedEntriesByShowcase.map(({ row, entries, emptyReason }) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      sortMode: row.sort_mode,
      maxItems: row.max_items,
      label: row.label_id ? showcaseLabelMap.get(row.label_id) ?? null : null,
      items: entries.map((e) => ({
        id: e.id,
        productKind: e.productKind,
        name: e.name,
        description: e.description,
        categoryId: e.categoryId,
        minPriceCents: e.minPriceCents,
        priceFrom: e.priceFrom,
        originalPriceCents: e.originalPriceCents,
        savingsCents: e.savingsCents,
        comboVersion: e.comboVersion,
        imageUrl: e.imagePath ? signed.get(e.imagePath) ?? null : null,
        labels: labelsByProduct.get(e.id) ?? [],
      })),
      ...(emptyReason ? { emptyReason } : {}),
    }));
  }
}

import { BadRequestException, ConflictException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import type { CatalogCategoriesOverviewResponse, ModifierGroupOverviewItem, ProductComplementsResponse, UnifiedCatalogQuery, UnifiedCatalogResponse } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { calculateCatalogPrice, InvalidCatalogSelection, PricedGroup, Selection } from './catalog-pricing.js';
import {
  loadProductOptionOverrides,
  resolveEffectiveGroupForProduct,
  type ProductGroupLinkRow,
} from './modifier-rules-resolver.js';
import { randomUUID } from 'node:crypto';

type Table = 'catalog_categories' | 'catalog_products' | 'catalog_variants' | 'catalog_modifier_groups' | 'catalog_modifier_options';
@Injectable()
export class CatalogService implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly supabase: SupabaseService) {}
  private readonly logger = new Logger(CatalogService.name);
  private cleanupTimer?: NodeJS.Timeout;
  private cleanupRunning = false;
  onModuleInit() {
    const isProduction = process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';
    if (isProduction && process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH === 'true') {
      throw new Error('CONFIGURAÇÃO INVÁLIDA DE SEGURANÇA: ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH não pode ser ativado em ambiente de produção.');
    }
    if (process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH === 'true' && !CatalogService.nonTransactionalFallbackPolicy().allowed) {
      this.logger.warn('ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=true ignorada: o fallback exige NODE_ENV=test (teste isolado).');
    }
    if (process.env.MAINTENANCE_MODE === 'true') return;
    this.cleanupTimer = setInterval(() => { void this.processCleanupQueue(); }, 60_000);
    this.cleanupTimer.unref();
  }
  onModuleDestroy() { if (this.cleanupTimer) clearInterval(this.cleanupTimer); }
  async processCleanupQueue(tenantId?: string) {
    if (this.cleanupRunning) return;
    this.cleanupRunning = true;
    try {
      let query = this.db.from('catalog_image_cleanup').select('id,tenant_id,attempts,next_attempt_at').eq('state', 'pending').lte('next_attempt_at', new Date().toISOString()).lt('attempts', 5);
      if (tenantId) query = query.eq('tenant_id', tenantId);
      const { data, error } = await query.order('next_attempt_at').limit(20);
      if (error) throw error;
      for (const task of data ?? []) {
        try { await this.cleanupImage(task.tenant_id, task.id); }
        catch {
          const attempts = task.attempts + 1;
          await this.db.from('catalog_image_cleanup').update({ attempts, state: attempts >= 5 ? 'failed' : 'pending', last_error: 'Falha ao processar limpeza', next_attempt_at: new Date(Date.now() + Math.min(60, 2 ** attempts) * 60_000).toISOString(), updated_at: new Date().toISOString() }).eq('id', task.id).eq('state', 'pending').eq('next_attempt_at', task.next_attempt_at);
          this.logger.warn('Não foi possível processar uma limpeza de imagem.');
        }
      }
    } catch { this.logger.warn('Não foi possível consultar a fila de limpeza de imagens.'); }
    finally { this.cleanupRunning = false; }
  }
  private get db() { return this.supabase.getAdminClient(); }
  private normalizeCatalogCode(value?: string | null): string | null {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed.length > 0 ? trimmed : null;
  }
  private escapeIlike(value: string): string {
    return value.replace(/[\\%_]/g, '\\$&');
  }
  private async findProductsByCode(tenantId: string, code: string) {
    let query: any = this.db
      .from('catalog_products')
      .select('id,name,internal_code')
      .eq('tenant_id', tenantId);
    if (typeof query.ilike === 'function') query = query.ilike('internal_code', this.escapeIlike(code));
    if (typeof query.limit === 'function') query = query.limit(10);
    const { data, error } = await query;
    if (error) this.fail(error);
    return (data ?? []).filter(
      (row: any) => String(row?.internal_code ?? '').trim().toLowerCase() === code.toLowerCase(),
    );
  }
  private async findVariantsBySku(tenantId: string, code: string) {
    let query: any = this.db
      .from('catalog_variants')
      .select('id,product_id,name,sku')
      .eq('tenant_id', tenantId);
    if (typeof query.ilike === 'function') query = query.ilike('sku', this.escapeIlike(code));
    if (typeof query.limit === 'function') query = query.limit(10);
    const { data, error } = await query;
    if (error) this.fail(error);
    return (data ?? []).filter(
      (row: any) => String(row?.sku ?? '').trim().toLowerCase() === code.toLowerCase(),
    );
  }
  private async assertUniqueInternalCode(tenantId: string, code: string, excludeProductId?: string) {
    const [products, variants] = await Promise.all([
      this.findProductsByCode(tenantId, code),
      this.findVariantsBySku(tenantId, code),
    ]);
    const prodConflict = products.find((row: any) => row.id !== excludeProductId);
    if (prodConflict) {
      throw new ConflictException(
        `O código / SKU "${code}" já está em uso pelo produto "${prodConflict.name}".`,
      );
    }
    const varConflict = variants.find((row: any) => row.product_id !== excludeProductId);
    if (varConflict) {
      throw new ConflictException(
        `O código / SKU "${code}" já está em uso pela variação "${varConflict.name}" de outro produto.`,
      );
    }
  }
  private async assertUniqueVariantSku(
    tenantId: string,
    productId: string,
    sku: string,
    excludeVariantId?: string,
  ) {
    const [variants, products] = await Promise.all([
      this.findVariantsBySku(tenantId, sku),
      this.findProductsByCode(tenantId, sku),
    ]);
    const varConflict = variants.find((row: any) => row.id !== excludeVariantId);
    if (varConflict) {
      throw new ConflictException(
        `O SKU "${sku}" já está em uso pela variação "${varConflict.name}".`,
      );
    }
    const prodConflict = products.find((row: any) => row.id !== productId);
    if (prodConflict) {
      throw new ConflictException(
        `O código / SKU "${sku}" já está em uso pelo produto "${prodConflict.name}".`,
      );
    }
  }
  private fail(error: any): never {
    if (error?.message === 'duplicate_request_conflict') throw new ConflictException('Esta tentativa pertence a outro produto ou unidade.');
    if (error?.message === 'product_not_found') throw new NotFoundException('Produto não encontrado.');
    if (error?.code === '23505') throw new ConflictException('Já existe um registro com este identificador');
    if (error?.code === '23503' || error?.code === '23514') throw new BadRequestException('Relacionamento ou dados de catálogo inválidos');
    throw new InternalServerErrorException('Não foi possível acessar o catálogo');
  }
  async list(table: Table, tenantId: string, filters: Record<string, string | boolean> = {}, limit = 50, offset = 0, search = '') {
    let query = this.db.from(table).select('*', { count: 'exact' }).eq('tenant_id', tenantId);
    for (const [key, value] of Object.entries(filters)) query = query.eq(key, value);
    if (search) query = query.ilike('name', `%${search.replace(/[\\%_]/g, '\\$&')}%`);
    const { data, error, count } = await query.order('position').order('id').range(offset, offset + limit - 1);
    if (error) this.fail(error);
    return { items: data ?? [], total: count ?? 0, limit, offset };
  }
  async get(table: Table, tenantId: string, id: string) {
    const { data, error } = await this.db.from(table).select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new NotFoundException('Registro não encontrado');
    return data;
  }
  async searchProducts(tenantId: string, storeId: string, input: { status?: string; categoryId?: string; search: string; availability?: string; limit: number; offset: number }) {
    const { data, error } = await this.db.rpc('catalog_search_products', { p_tenant_id: tenantId, p_store_id: storeId, p_status: input.status ?? null, p_category_id: input.categoryId ?? null, p_search: input.search, p_availability: input.availability ?? null, p_limit: input.limit, p_offset: input.offset });
    if (error) this.fail(error);
    return data;
  }
  async categoriesOverview(tenantId: string, storeId: string): Promise<CatalogCategoriesOverviewResponse> {
    const { data, error } = await this.db.rpc('catalog_categories_overview', { p_tenant_id: tenantId, p_store_id: storeId });
    if (error) this.fail(error);
    return data as CatalogCategoriesOverviewResponse;
  }
  async searchUnified(tenantId: string, storeId: string, input: UnifiedCatalogQuery): Promise<UnifiedCatalogResponse> {
    const { data, error } = await this.db.rpc('catalog_unified_search', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_category_id: input.categoryId ?? null,
      p_product_kind: input.productKind && input.productKind !== 'all' ? input.productKind : null,
      p_status: input.status ?? null,
      p_availability: input.availability ?? null,
      p_search: input.search ?? '',
      p_limit: input.limit,
      p_offset: input.offset,
    });
    if (error) this.fail(error);
    const rawItems: Array<Record<string, any>> = Array.isArray(data?.items) ? data.items : [];
    const validPaths = rawItems
      .filter((item) => typeof item.image_path === 'string' && item.image_path.startsWith(`${tenantId}/${item.id}/`))
      .map((item) => item.image_path as string);
    const signedByPath = new Map<string, string>();
    if (validPaths.length > 0 && this.db.storage) {
      const batch = await this.db.storage.from('catalog-images').createSignedUrls(validPaths, 600);
      if (!batch.error) {
        for (const entry of batch.data ?? []) {
          if (!entry.error && entry.path && entry.signedUrl) signedByPath.set(entry.path, entry.signedUrl);
        }
      }
    }
    const items = rawItems.map((row) => {
      const { image_path, ...rest } = row;
      return {
        ...rest,
        image_url: typeof image_path === 'string' ? signedByPath.get(image_path) ?? null : null,
      };
    }) as UnifiedCatalogResponse['items'];
    return {
      items,
      total: Number(data?.total ?? 0),
      limit: Number(data?.limit ?? input.limit),
      offset: Number(data?.offset ?? input.offset),
    };
  }
  private async buildModifierGroupOverviews(
    tenantId: string,
    groups: Array<Record<string, any>>,
    includeOptions: boolean,
  ): Promise<ModifierGroupOverviewItem[]> {
    if (!groups.length) return [];
    const groupIds = groups.map((g) => String(g.id));
    const [allGroupsRes, optionsRes, simpleLinksRes, pizzaDirectRes, pizzaSizesRes] = await Promise.all([
      this.db.from('catalog_modifier_groups').select('id,name').eq('tenant_id', tenantId).limit(1000),
      this.db
        .from('catalog_modifier_options')
        .select('id,group_id,name,description,price_cents,max_quantity,position,active,updated_at')
        .eq('tenant_id', tenantId)
        .in('group_id', groupIds)
        .order('position')
        .order('id'),
      this.db.from('catalog_product_groups').select('product_id,group_id').eq('tenant_id', tenantId).in('group_id', groupIds),
      this.db.from('catalog_pizza_size_groups').select('product_id,group_id,state').eq('tenant_id', tenantId).in('group_id', groupIds),
      this.db.from('catalog_pizza_sizes').select('product_id,modifier_product_id,state').eq('tenant_id', tenantId).not('modifier_product_id', 'is', null),
    ]);
    if (allGroupsRes.error) this.fail(allGroupsRes.error);
    if (optionsRes.error) this.fail(optionsRes.error);
    if (simpleLinksRes.error) this.fail(simpleLinksRes.error);

    const nameCounts = new Map<string, number>();
    for (const row of allGroupsRes.data ?? []) {
      const key = String(row.name ?? '').trim().toLowerCase();
      if (key) nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }

    // Also include pizzas that inherit groups via modifier_product_id
    const inheritedSimpleIds = [...new Set((pizzaSizesRes.data ?? []).map((r: any) => String(r.modifier_product_id)).filter(Boolean))];
    const inheritedGroupsBySimpleProd = new Map<string, string[]>();
    if (inheritedSimpleIds.length > 0) {
      for (const link of simpleLinksRes.data ?? []) {
        const pid = String(link.product_id);
        if (!inheritedSimpleIds.includes(pid)) continue;
        const arr = inheritedGroupsBySimpleProd.get(pid) ?? [];
        arr.push(String(link.group_id));
        inheritedGroupsBySimpleProd.set(pid, arr);
      }
    }

    const candidateProductIds = new Set<string>();
    for (const l of simpleLinksRes.data ?? []) candidateProductIds.add(String(l.product_id));
    for (const l of pizzaDirectRes.data ?? []) candidateProductIds.add(String(l.product_id));
    for (const s of pizzaSizesRes.data ?? []) {
      const modPid = String(s.modifier_product_id ?? '');
      if (inheritedGroupsBySimpleProd.has(modPid)) candidateProductIds.add(String(s.product_id));
    }

    const validProductsById = new Map<string, { name: string; kind: string }>();
    if (candidateProductIds.size > 0) {
      const pids = [...candidateProductIds];
      const [prodsRes, pdefsRes] = await Promise.all([
        this.db.from('catalog_products').select('id,name,status,product_kind').eq('tenant_id', tenantId).in('id', pids),
        this.db.from('catalog_pizza_definitions').select('product_id,status,draft').eq('tenant_id', tenantId).in('product_id', pids),
      ]);
      if (prodsRes.error) this.fail(prodsRes.error);
      const pdefMap = new Map((pdefsRes.data ?? []).map((d: any) => [String(d.product_id), d]));
      for (const p of prodsRes.data ?? []) {
        if (p.status === 'archived') continue;
        const def: any = pdefMap.get(String(p.id));
        if (p.product_kind === 'pizza' && def?.status === 'archived') continue;
        const displayName =
          p.product_kind === 'pizza' && def?.status === 'draft' && typeof def?.draft?.name === 'string' && def.draft.name.trim()
            ? def.draft.name.trim()
            : String(p.name);
        validProductsById.set(String(p.id), { name: displayName, kind: String(p.product_kind ?? 'simple') });
      }
    }

    const linkedProductsByGroup = new Map<string, Set<string>>();
    const addLink = (gid: string, pid: string) => {
      if (!validProductsById.has(pid)) return;
      const set = linkedProductsByGroup.get(gid) ?? new Set<string>();
      set.add(pid);
      linkedProductsByGroup.set(gid, set);
    };

    for (const l of simpleLinksRes.data ?? []) {
      const pid = String(l.product_id);
      const meta = validProductsById.get(pid);
      // Only count direct simple product associations here; pizza links are counted from catalog_pizza_size_groups
      if (meta?.kind === 'simple') addLink(String(l.group_id), pid);
    }
    for (const l of pizzaDirectRes.data ?? []) {
      addLink(String(l.group_id), String(l.product_id));
    }
    for (const s of pizzaSizesRes.data ?? []) {
      const gids = inheritedGroupsBySimpleProd.get(String(s.modifier_product_id ?? '')) ?? [];
      for (const gid of gids) addLink(gid, String(s.product_id));
    }

    const optionsByGroup = new Map<string, Array<Record<string, any>>>();
    for (const opt of optionsRes.data ?? []) {
      const gid = String(opt.group_id);
      const arr = optionsByGroup.get(gid) ?? [];
      arr.push(opt);
      optionsByGroup.set(gid, arr);
    }

    return groups.map((g) => {
      const gid = String(g.id);
      const opts = optionsByGroup.get(gid) ?? [];
      const linkedIds = [...(linkedProductsByGroup.get(gid) ?? [])];
      const linkedNames = linkedIds
        .map((pid) => validProductsById.get(pid)?.name ?? '')
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'pt-BR'));
      const normName = String(g.name ?? '').trim().toLowerCase();
      return {
        id: gid,
        name: String(g.name),
        description: g.description ?? null,
        min_quantity: Number(g.min_quantity ?? 0),
        max_quantity: Number(g.max_quantity ?? 1),
        free_quantity: Number(g.free_quantity ?? 0),
        max_per_option: Number(g.max_per_option ?? 1),
        position: Number(g.position ?? 0),
        active: Boolean(g.active),
        updated_at: g.updated_at,
        options_count: opts.length,
        active_options_count: opts.filter((o) => o.active).length,
        option_preview_names: opts.slice(0, 5).map((o) => String(o.name)),
        linked_products_count: linkedNames.length,
        linked_product_names: linkedNames.slice(0, 6),
        is_shared: linkedNames.length > 1,
        duplicate_name_count: nameCounts.get(normName) ?? 1,
        ...(includeOptions
          ? {
              options: opts.map((o) => ({
                id: String(o.id),
                group_id: gid,
                name: String(o.name),
                description: o.description ?? null,
                price_cents: Number(o.price_cents ?? 0),
                max_quantity: o.max_quantity != null ? Number(o.max_quantity) : null,
                position: Number(o.position ?? 0),
                active: Boolean(o.active),
                updated_at: o.updated_at,
              })),
            }
          : {}),
      };
    });
  }
  async modifierGroupsOverview(tenantId: string, input: { limit: number; offset: number; search: string; includeOptions?: boolean }) {
    const listed = await this.list('catalog_modifier_groups', tenantId, {}, input.limit, input.offset, input.search);
    const items = await this.buildModifierGroupOverviews(tenantId, listed.items as Array<Record<string, any>>, Boolean(input.includeOptions));
    return { items, total: listed.total, limit: listed.limit, offset: listed.offset };
  }
  async productComplements(tenantId: string, productId: string): Promise<ProductComplementsResponse> {
    const product = await this.get('catalog_products', tenantId, productId);
    const kind = (product.product_kind ?? 'simple') as 'simple' | 'pizza' | 'combo';
    const scopeNotice =
      'Os grupos de complementos são reutilizáveis no catálogo da empresa. Alterar o preço ou pausar uma opção atualiza todos os produtos e unidades que utilizam este grupo.';
    if (kind === 'combo') {
      return {
        productId,
        productKind: 'combo',
        scope: 'global_tenant',
        scopeNotice: 'Os complementos de um combo pertencem aos produtos tradicionais configurados em cada etapa.',
        groups: [],
      };
    }

    if (kind === 'simple') {
      const linksRes = await this.db
        .from('catalog_product_groups')
        .select('product_id,group_id,position,min_quantity,max_quantity,free_quantity,max_per_option,active,display_name,display_description')
        .eq('tenant_id', tenantId)
        .eq('product_id', productId)
        .order('position');
      if (linksRes.error) this.fail(linksRes.error);
      const linkRows = (linksRes.data ?? []) as ProductGroupLinkRow[];
      const orderedIds = linkRows.map((r) => String(r.group_id));
      if (!orderedIds.length) {
        return { productId, productKind: 'simple', scope: 'global_tenant', scopeNotice, groups: [] };
      }
      const [groupsRes, overridesMap] = await Promise.all([
        this.db.from('catalog_modifier_groups').select('*').eq('tenant_id', tenantId).in('id', orderedIds),
        loadProductOptionOverrides(this.db, tenantId, [productId]),
      ]);
      if (groupsRes.error) this.fail(groupsRes.error);
      const byId = new Map((groupsRes.data ?? []).map((g: any) => [String(g.id), g]));
      const linkByGroupId = new Map(linkRows.map((l) => [String(l.group_id), l]));
      const orderedGroups = orderedIds.map((gid) => byId.get(gid)).filter(Boolean) as Array<Record<string, any>>;
      const enriched = await this.buildModifierGroupOverviews(tenantId, orderedGroups, true);
      const resolvedGroups = enriched.map((g) => {
        const link = linkByGroupId.get(g.id) ?? { product_id: productId, group_id: g.id, position: g.position, active: true };
        const eff = resolveEffectiveGroupForProduct(
          g,
          link,
          g.options ?? [],
          overridesMap.get(`${productId}::${g.id}`) ?? new Map(),
        );
        return {
          ...g,
          name: eff.name,
          description: eff.description,
          default_name: eff.default_name,
          default_description: eff.default_description,
          display_name: eff.display_name,
          display_description: eff.display_description,
          min_quantity: eff.min_quantity,
          max_quantity: eff.max_quantity,
          free_quantity: eff.free_quantity,
          max_per_option: eff.max_per_option,
          position: eff.link_position,
          active: eff.active,
          link_active: eff.link_active,
          link_position: eff.link_position,
          has_custom_rules: eff.has_custom_rules,
          default_rules: eff.default_rules,
          custom_rules: eff.custom_rules,
          options: eff.options,
          active_options_count: eff.options.filter((o) => o.active).length,
        };
      });
      return { productId, productKind: 'simple', scope: 'global_tenant', scopeNotice, groups: resolvedGroups };
    }

    // Pizza: resolve groups per size from current definition (draft or published_snapshot)
    const defRes = await this.db
      .from('catalog_pizza_definitions')
      .select('draft,published_snapshot,published_version')
      .eq('tenant_id', tenantId)
      .eq('product_id', productId)
      .maybeSingle();
    if (defRes.error) this.fail(defRes.error);
    const activeDef = (defRes.data?.published_version ?? 0) > 0 && defRes.data?.published_snapshot
      ? defRes.data.published_snapshot
      : defRes.data?.draft;
    const sizes: Array<any> = Array.isArray(activeDef?.sizes) ? activeDef.sizes : [];

    const sizeNamesByGroup = new Map<string, string[]>();
    const inheritedFromByGroup = new Map<string, string>();
    const orderedGroupIds: string[] = [];
    const registerGroup = (gid: string, sizeName: string, inheritedFrom?: string) => {
      if (!orderedGroupIds.includes(gid)) orderedGroupIds.push(gid);
      const list = sizeNamesByGroup.get(gid) ?? [];
      if (sizeName && !list.includes(sizeName)) list.push(sizeName);
      sizeNamesByGroup.set(gid, list);
      if (inheritedFrom && !inheritedFromByGroup.has(gid)) inheritedFromByGroup.set(gid, inheritedFrom);
    };

    const refProdIds = [...new Set(sizes.map((s) => (typeof s?.modifierProductId === 'string' ? s.modifierProductId : '')).filter(Boolean))];
    const refProdNames = new Map<string, string>();
    const refProdGroups = new Map<string, string[]>();
    if (refProdIds.length > 0) {
      const [rpRes, rpgRes] = await Promise.all([
        this.db.from('catalog_products').select('id,name').eq('tenant_id', tenantId).in('id', refProdIds),
        this.db.from('catalog_product_groups').select('product_id,group_id,position').eq('tenant_id', tenantId).in('product_id', refProdIds).order('position'),
      ]);
      if (rpRes.error) this.fail(rpRes.error);
      if (rpgRes.error) this.fail(rpgRes.error);
      for (const rp of rpRes.data ?? []) refProdNames.set(String(rp.id), String(rp.name));
      for (const link of rpgRes.data ?? []) {
        const pid = String(link.product_id);
        const arr = refProdGroups.get(pid) ?? [];
        arr.push(String(link.group_id));
        refProdGroups.set(pid, arr);
      }
    }

    for (const s of sizes) {
      const sizeLabel = String(s?.name || 'Tamanho');
      if (typeof s?.modifierProductId === 'string' && s.modifierProductId) {
        const inheritedName = refProdNames.get(s.modifierProductId) ?? 'Produto de referência';
        for (const gid of refProdGroups.get(s.modifierProductId) ?? []) {
          registerGroup(gid, sizeLabel, inheritedName);
        }
      } else if (Array.isArray(s?.modifierGroupIds)) {
        for (const gid of s.modifierGroupIds) {
          if (typeof gid === 'string') registerGroup(gid, sizeLabel);
        }
      }
    }

    if (!orderedGroupIds.length) {
      return { productId, productKind: 'pizza', scope: 'global_tenant', scopeNotice, groups: [] };
    }
    const groupsRes = await this.db.from('catalog_modifier_groups').select('*').eq('tenant_id', tenantId).in('id', orderedGroupIds);
    if (groupsRes.error) this.fail(groupsRes.error);
    const byId = new Map((groupsRes.data ?? []).map((g: any) => [String(g.id), g]));
    const orderedGroups = orderedGroupIds.map((gid) => byId.get(gid)).filter(Boolean) as Array<Record<string, any>>;
    const enriched = await this.buildModifierGroupOverviews(tenantId, orderedGroups, true);
    return {
      productId,
      productKind: 'pizza',
      scope: 'global_tenant',
      scopeNotice,
      groups: enriched.map((g) => ({
        ...g,
        pizza_sizes: sizeNamesByGroup.get(g.id) ?? [],
        inherited_from_product_name: inheritedFromByGroup.get(g.id) ?? null,
      })),
    };
  }
  async creationContext(tenantId: string, storeId: string) {
    const result = await this.db.from('stores').select('id').eq('tenant_id', tenantId).eq('status', 'active').limit(2);
    if (result.error) this.fail(result.error);
    return { singleStore: result.data?.length === 1 && result.data[0].id === storeId };
  }
  async setSalesMode(tenantId: string, productId: string, input: { mode: string; priceCents: number | null; expectedUpdatedAt: string; expectedVariantUpdatedAt?: string | null }) {
    const { data, error } = await this.db.rpc('catalog_set_sales_mode', { p_tenant_id: tenantId, p_product_id: productId, p_mode: input.mode, p_price: input.priceCents, p_expected_updated_at: input.expectedUpdatedAt, p_expected_variant_updated_at: input.expectedVariantUpdatedAt ?? null });
    if (error?.message?.includes('revision_conflict')) throw new ConflictException('O produto foi alterado. Reabra o editor.');
    if (error?.message?.includes('requires_one_option')) throw new BadRequestException('Preço único exige uma única opção. As opções existentes e seus vínculos foram preservados.');
    if (error) this.fail(error);
    return data;
  }
  async duplicateProduct(tenantId: string, storeId: string, actorId: string, sourceId: string, requestId: string) {
    const prior = await this.db.from('catalog_product_copies').select('source_id,product_id,store_id').eq('tenant_id', tenantId).eq('request_id', requestId).maybeSingle();
    if (prior.error) this.fail(prior.error);
    if (prior.data) {
      if (prior.data.source_id !== sourceId || prior.data.store_id !== storeId) throw new ConflictException('Esta tentativa pertence a outro produto ou unidade.');
      return { id: prior.data.product_id };
    }
    await this.assertSimpleProduct(tenantId, sourceId);
    const source = await this.get('catalog_products', tenantId, sourceId);
    const id = randomUUID();
    let imagePath: string | null = null;
    if (source.image_path) {
      if (!source.image_path.startsWith(`${tenantId}/${sourceId}/`)) throw new BadRequestException('Imagem original inválida.');
      const downloaded = await this.db.storage.from('catalog-images').download(source.image_path);
      if (downloaded.error || !downloaded.data) throw new ServiceUnavailableException('Não foi possível copiar a imagem. Tente novamente.');
      const ext = source.image_path.split('.').pop()!.toLowerCase();
      const staged = await this.stageCatalogImage(tenantId, id, { buffer: Buffer.from(await downloaded.data.arrayBuffer()), originalname: `copy.${ext}`, mimetype: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` });
      imagePath = staged.stagedPath;
    }
    try {
      const { data, error } = await this.db.rpc('catalog_duplicate_product', { p_tenant_id: tenantId, p_store_id: storeId, p_source_id: sourceId, p_request_id: requestId, p_product_id: id, p_image_path: imagePath, p_actor_id: actorId });
      if (error) this.fail(error);
      return data;
    } finally {
      // Durable staging queue retains compensation even if the process terminates here.
      if (imagePath) await this.runCleanupForPath(tenantId, imagePath);
    }
  }
  async create(table: Table, tenantId: string, value: Record<string, unknown>) {
    const { expectedUpdatedAt: _ignored, ...insertValue } = value;
    const { data, error } = await this.db.from(table).insert({ ...insertValue, tenant_id: tenantId }).select().single();
    if (error || !data) this.fail(error);
    return data;
  }
  async createProduct(tenantId: string, value: { id?: string; name: string; category_id: string; description?: string | null; internal_code?: string | null; status?: 'draft' | 'active' | 'inactive' | 'archived'; position?: number }) {
    if (value.status && value.status !== 'draft') {
      throw new BadRequestException('Novo produto deve ser criado exclusivamente como rascunho (draft). Para ativá-lo, utilize a rota de publicação.');
    }
    if (value.id) {
      const { data: existing, error } = await this.db.from('catalog_products').select('*').eq('id', value.id).maybeSingle();
      if (error) this.fail(error);
      if (existing) {
        if (existing.tenant_id !== tenantId) {
          throw new ConflictException('Identificador de produto indisponível.');
        }
        const isSameName = existing.name.trim() === value.name.trim();
        const isSameCategory = existing.category_id === value.category_id;
        if (isSameName && isSameCategory) {
          return existing;
        }
        throw new ConflictException('O identificador informado já pertence a outro produto com dados divergentes.');
      }
    }
    await this.get('catalog_categories', tenantId, value.category_id);
    const normalizedCode = this.normalizeCatalogCode(value.internal_code);
    if (normalizedCode) {
      await this.assertUniqueInternalCode(tenantId, normalizedCode, value.id);
    }
    const createPayload = {
      ...value,
      ...(value.internal_code !== undefined ? { internal_code: normalizedCode } : {}),
      status: 'draft' as const,
    };
    return this.create('catalog_products', tenantId, createPayload as Record<string, unknown>);
  }
  async update(table: Table, tenantId: string, id: string, value: Record<string, unknown>) {
    const { expectedUpdatedAt, ...updateValue } = value as Record<string, unknown> & { expectedUpdatedAt?: string };
    let query = this.db.from(table).update(updateValue).eq('tenant_id', tenantId).eq('id', id);
    if (expectedUpdatedAt) {
      query = query.eq('updated_at', expectedUpdatedAt);
    }
    const { data, error } = await query.select().maybeSingle();
    if (error) this.fail(error);
    if (!data) {
      if (expectedUpdatedAt) {
        throw new ConflictException('Conflito de concorrência: o registro foi modificado durante a atualização.');
      }
      throw new NotFoundException('Registro não encontrado');
    }
    return data;
  }
  private async assertSimpleProduct(tenantId: string, productId: string) {
    const { data, error } = await this.db
      .from('catalog_products')
      .select('product_kind')
      .eq('tenant_id', tenantId)
      .eq('id', productId)
      .maybeSingle();
    if (error) this.fail(error);
    if (data?.product_kind && data.product_kind !== 'simple') {
      throw new UnprocessableEntityException(
        data.product_kind === 'pizza'
          ? 'Este item é uma pizza configurável. Utilize o editor de pizzas no catálogo.'
          : 'Este item é um combo. Use o editor de combos para editá-lo.',
      );
    }
  }
  async updateProduct(tenantId: string, storeId: string, id: string, value: { name: string; category_id: string; description?: string | null; internal_code?: string | null; status?: 'draft' | 'active' | 'inactive' | 'archived'; position?: number; expectedUpdatedAt?: string }) {
    const current = await this.get('catalog_products', tenantId, id);
    if (current.product_kind && current.product_kind !== 'simple') {
      throw new UnprocessableEntityException(
        current.product_kind === 'pizza'
          ? 'Este item é uma pizza configurável. Utilize o editor de pizzas no catálogo.'
          : 'Este item é um combo. Use o editor de combos para editá-lo.',
      );
    }
    if (current.status === 'archived') {
      throw new BadRequestException('Produtos arquivados não podem ser alterados.');
    }

    if (value.expectedUpdatedAt && current.updated_at !== value.expectedUpdatedAt) {
      throw new ConflictException('O produto foi alterado por outro processo. Atualize e tente novamente.');
    }

    const targetStatus = value.status ?? current.status;

    // Activation from non-active status MUST go through authoritative publication gate!
    if (targetStatus === 'active' && current.status !== 'active') {
      return this.publishProduct(tenantId, storeId, id, { expectedUpdatedAt: value.expectedUpdatedAt });
    }

    if (targetStatus === 'active' && current.status === 'active') {
      if (value.category_id && value.category_id !== current.category_id) {
        const cat = await this.get('catalog_categories', tenantId, value.category_id);
        if (!cat.active) {
          throw new BadRequestException(`A categoria "${cat.name}" vinculada está inativa.`);
        }
      }
    }

    const { expectedUpdatedAt, ...updatePayload } = value;
    if (updatePayload.internal_code !== undefined) {
      const normalizedCode = this.normalizeCatalogCode(updatePayload.internal_code);
      if (normalizedCode) {
        await this.assertUniqueInternalCode(tenantId, normalizedCode, id);
      }
      updatePayload.internal_code = normalizedCode;
    }
    if (!updatePayload.status) {
      updatePayload.status = current.status;
    }

    let query = this.db.from('catalog_products').update(updatePayload).eq('tenant_id', tenantId).eq('id', id);
    if (expectedUpdatedAt) {
      query = query.eq('updated_at', expectedUpdatedAt);
    }
    const { data, error } = await query.select().maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new ConflictException('Conflito de concorrência: o produto foi modificado durante a atualização.');
    return data;
  }
  async createVariant(
    tenantId: string,
    productId: string,
    value: { id?: string; name: string; sku?: string | null; price_cents: number; active: boolean; position: number },
  ) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (product.product_kind && product.product_kind !== 'simple') {
      throw new UnprocessableEntityException(
        product.product_kind === 'pizza'
          ? 'Este item é uma pizza configurável. Utilize o editor de pizzas no catálogo.'
          : 'Este item é um combo. Use o editor de combos para editá-lo.',
      );
    }
    const normalizedSku = this.normalizeCatalogCode(value.sku);
    const insertValue = {
      ...value,
      product_id: productId,
      ...(value.sku !== undefined ? { sku: normalizedSku } : {}),
    };
    const matchesRequest = (existing: {
      tenant_id: string;
      product_id: string;
      name: string;
      sku: string | null;
      price_cents: number;
      active: boolean;
      position: number;
    }) =>
      existing.tenant_id === tenantId &&
      existing.product_id === productId &&
      existing.name === value.name &&
      (existing.sku ?? null) === (normalizedSku ?? null) &&
      existing.price_cents === value.price_cents &&
      existing.active === value.active &&
      existing.position === value.position;

    if (value.id) {
      const { data: existing, error } = await this.db
        .from('catalog_variants')
        .select('*')
        .eq('id', value.id)
        .maybeSingle();
      if (error) this.fail(error);
      if (existing) {
        if (matchesRequest(existing)) return existing;
        throw new ConflictException('O identificador informado já pertence a outra solicitação de variação.');
      }
    }

    if (normalizedSku) {
      await this.assertUniqueVariantSku(tenantId, productId, normalizedSku, value.id);
    }

    if (!value.id) return this.create('catalog_variants', tenantId, insertValue);

    const { data, error } = await this.db
      .from('catalog_variants')
      .insert({ ...insertValue, tenant_id: tenantId })
      .select()
      .single();
    if (!error && data) return data;

    if (error?.code === '23505') {
      const { data: existing, error: lookupError } = await this.db
        .from('catalog_variants')
        .select('*')
        .eq('id', value.id)
        .maybeSingle();
      if (lookupError) this.fail(lookupError);
      if (existing) {
        if (matchesRequest(existing)) return existing;
        throw new ConflictException('O identificador informado já pertence a outra solicitação de variação.');
      }
    }
    this.fail(error);
  }
  async updateVariant(
    tenantId: string,
    id: string,
    value: { name: string; sku?: string | null; price_cents: number; active: boolean; position: number },
  ) {
    const current = await this.get('catalog_variants', tenantId, id);
    await this.assertSimpleProduct(tenantId, String(current.product_id));
    const normalizedSku = this.normalizeCatalogCode(value.sku);
    if (normalizedSku) {
      await this.assertUniqueVariantSku(tenantId, String(current.product_id), normalizedSku, id);
    }
    return this.update('catalog_variants', tenantId, id, {
      ...value,
      ...(value.sku !== undefined ? { sku: normalizedSku } : {}),
    });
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
    const { data, error } = await query.select('id, updated_at').maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new ConflictException('A imagem foi alterada; atualize e tente novamente');
    return data;
  }
  async cleanupStatus(tenantId: string) {
    const { data, error } = await this.db.from('catalog_image_cleanup').select('id,state,attempts,next_attempt_at,last_error,created_at').eq('tenant_id', tenantId).in('state', ['pending', 'failed']).order('created_at', { ascending: false }).limit(100);
    if (error) this.fail(error);
    return { items: data ?? [] };
  }
  async discoverOrphanImages(tenantId: string, cursor: { folderOffset: number; fileOffset: number } = { folderOffset: 0, fileOffset: 0 }) {
    const bucket = this.db.storage.from('catalog-images');
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const filePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/i;
    let foldersOffset = cursor.folderOffset; let inspected = 0; let visitedFolders = 0; let queued = 0;
    let nextCursor: { folderOffset: number; fileOffset: number } | null = null;
    outer: while (true) {
      const folders = await bucket.list(tenantId, { limit: 100, offset: foldersOffset });
      if (folders.error) throw new InternalServerErrorException('Não foi possível consultar imagens');
      for (const [index, folder] of (folders.data ?? []).entries()) {
        if (folder.id || !uuidPattern.test(folder.name)) continue;
        if (++visitedFolders > 5000) { nextCursor = { folderOffset: foldersOffset + index, fileOffset: 0 }; break outer; }
        let fileOffset = foldersOffset === cursor.folderOffset && index === 0 ? cursor.fileOffset : 0;
        while (true) {
          const files = await bucket.list(`${tenantId}/${folder.name}`, { limit: 100, offset: fileOffset });
          if (files.error) throw new InternalServerErrorException('Não foi possível consultar imagens');
          const paths = (files.data ?? []).filter(file => file.id && filePattern.test(file.name)).map(file => `${tenantId}/${folder.name}/${file.name}`);
          inspected += paths.length;
          if (paths.length) {
            const refs = await this.db.from('catalog_products').select('image_path').in('image_path', paths);
            if (refs.error) this.fail(refs.error);
            const referenced = new Set((refs.data ?? []).map(row => row.image_path));
            const orphans = paths.filter(path => !referenced.has(path)).map(path => ({ tenant_id: tenantId, object_path: path, next_attempt_at: new Date(Date.now() + 60 * 60_000).toISOString() }));
            if (orphans.length) {
              const result = await this.db.from('catalog_image_cleanup').upsert(orphans, { onConflict: 'object_path', ignoreDuplicates: true }).select('id');
              if (result.error) this.fail(result.error);
              queued += result.data?.length ?? 0;
            }
          }
          if (inspected >= 5000) {
            nextCursor = (files.data?.length ?? 0) === 100 ? { folderOffset: foldersOffset + index, fileOffset: fileOffset + 100 } : { folderOffset: foldersOffset + index + 1, fileOffset: 0 };
            break outer;
          }
          if ((files.data?.length ?? 0) < 100) break;
          fileOffset += 100;
        }
      }
      if ((folders.data?.length ?? 0) < 100) break;
      foldersOffset += 100;
    }
    return { inspected, queued, truncated: nextCursor !== null, nextCursor };
  }
  async cleanupImage(tenantId: string, id: string, ignoreSchedule = false) {
    if (typeof (this.db as any).rpc === 'function') {
      const claimToken = randomUUID();
      const claimed = await (this.db as any).rpc('claim_catalog_image_cleanup_atomic', {
        p_tenant_id: tenantId,
        p_id: id,
        p_claim_token: claimToken,
        p_ignore_schedule: ignoreSchedule,
      });
      if (!claimed.error) {
        const row = Array.isArray(claimed.data) ? claimed.data[0] : claimed.data;
        if (!row) throw new NotFoundException('Limpeza não encontrada');
        if (row.result_state !== 'claimed') return { state: row.result_state };
        let failed = false;
        try {
          const result = await this.db.storage.from('catalog-images').remove([row.object_path]);
          failed = !result || !!result.error || (result.data !== undefined && !Array.isArray(result.data));
        } catch {
          failed = true;
        }
        const completed = await (this.db as any).rpc('complete_catalog_image_cleanup_atomic', {
          p_tenant_id: tenantId,
          p_id: id,
          p_claim_token: claimToken,
          p_delete_failed: failed,
        });
        if (completed.error) this.fail(completed.error);
        const done = Array.isArray(completed.data) ? completed.data[0] : completed.data;
        return { state: done?.result_state ?? (failed ? 'pending' : 'completed') };
      }
      const code = claimed.error?.code;
      const msg = String(claimed.error?.message ?? '');
      if (code === 'P0002') throw new NotFoundException('Limpeza não encontrada');
      if (code === 'P0409') {
        throw new ConflictException(
          msg.includes('cleanup_already_claimed')
            ? 'Limpeza já está em execução por outra tarefa'
            : 'Limpeza ainda não está disponível para nova tentativa',
        );
      }
      if (code === '22023') throw new BadRequestException('Caminho de imagem inválido');
      if (code !== 'PGRST202' && code !== '42883') this.fail(claimed.error);
    }

    const { data: task, error } = await this.db.from('catalog_image_cleanup').select('*').eq('tenant_id', tenantId).eq('id', id).maybeSingle();
    if (error) this.fail(error);
    if (!task) throw new NotFoundException('Limpeza não encontrada');
    if (task.state !== 'pending' || task.attempts >= 5) return { state: task.state };
    if (!ignoreSchedule && new Date(task.next_attempt_at).getTime() > Date.now()) throw new ConflictException('Limpeza ainda não está disponível para nova tentativa');
    if (!task.object_path.startsWith(`${tenantId}/`) || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp)$/i.test(task.object_path)) throw new BadRequestException('Caminho de imagem inválido');
    const refs = await this.db.from('catalog_products').select('id').eq('image_path', task.object_path).limit(1);
    if (refs.error) this.fail(refs.error);
    if (refs.data?.length) {
      const done = await this.db.from('catalog_image_cleanup').update({ state: 'completed', updated_at: new Date().toISOString() }).eq('id', task.id).eq('tenant_id', tenantId).eq('state', 'pending').eq('next_attempt_at', task.next_attempt_at);
      if (done.error) this.fail(done.error);
      return { state: 'referenced' };
    }
    let failed = false;
    try { const result = await this.db.storage.from('catalog-images').remove([task.object_path]); failed = !!result.error; } catch { failed = true; }
    const attempts = task.attempts + 1;
    const state = failed ? (attempts >= 5 ? 'failed' : 'pending') : 'completed';
    const update = await this.db.from('catalog_image_cleanup').update({ state, attempts, last_error: failed ? 'Falha ao excluir objeto no Storage' : null, next_attempt_at: new Date(Date.now() + Math.min(60, 2 ** attempts) * 60_000).toISOString(), updated_at: new Date().toISOString() }).eq('id', task.id).eq('tenant_id', tenantId).eq('state', 'pending').eq('next_attempt_at', task.next_attempt_at);
    if (update.error) this.fail(update.error);
    return { state };
  }
  async runCleanupForPath(tenantId: string, path: string): Promise<{ cleanupPending: boolean }> {
    try {
      const result = await this.cleanupPath(tenantId, path);
      return { cleanupPending: result.state !== 'completed' };
    } catch {
      return { cleanupPending: true };
    }
  }
  async stageCatalogImage(
    tenantId: string,
    productId: string,
    file?: { buffer: Buffer; originalname: string; mimetype: string },
  ): Promise<{ stagedPath: string }> {
    if (!file || !file.buffer?.length || file.buffer.length > 5 * 1024 * 1024) {
      throw new BadRequestException('Imagem inválida ou maior que 5 MB');
    }
    const ext = file.originalname.toLowerCase().split('.').pop();
    const png = ext === 'png' && file.mimetype === 'image/png' && file.buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const jpeg = (ext === 'jpg' || ext === 'jpeg') && file.mimetype === 'image/jpeg' && file.buffer.subarray(0, 3).equals(Buffer.from([255,216,255]));
    const webp = ext === 'webp' && file.mimetype === 'image/webp' && file.buffer.subarray(0, 4).toString('ascii') === 'RIFF' && file.buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    if (!png && !jpeg && !webp) throw new BadRequestException('Use uma imagem PNG, JPEG ou WebP válida');
    const fileName = `${randomUUID()}.${png ? 'png' : jpeg ? 'jpg' : 'webp'}`;
    const objectPath = `${tenantId}/${productId}/${fileName}`;
    const bucket = this.db.storage.from('catalog-images');
    const scheduledAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const queued = await this.db.from('catalog_image_cleanup').upsert(
      { tenant_id: tenantId, object_path: objectPath, state: 'pending', attempts: 0, next_attempt_at: scheduledAt, last_error: null },
      { onConflict: 'object_path' },
    );
    if (queued.error) this.fail(queued.error);
    const { error } = await bucket.upload(objectPath, file.buffer, { contentType: file.mimetype, upsert: false });
    if (error) {
      await this.runCleanupForPath(tenantId, objectPath);
      throw new InternalServerErrorException('Não foi possível enviar a imagem');
    }
    if (typeof bucket.list === 'function') {
      const listed = await bucket.list(`${tenantId}/${productId}`, { limit: 100, search: fileName });
      if (listed.error || !(listed.data ?? []).some((item: any) => item.name === fileName)) {
        await this.runCleanupForPath(tenantId, objectPath);
        throw new InternalServerErrorException('Imagem enviada não confirmada no armazenamento.');
      }
    }
    return { stagedPath: objectPath };
  }
  private async cleanupPath(tenantId: string, path: string) {
    const { data, error } = await this.db.from('catalog_image_cleanup').select('id').eq('tenant_id', tenantId).eq('object_path', path).maybeSingle();
    if (error || !data) throw new InternalServerErrorException('A imagem foi alterada; limpeza pendente');
    return this.cleanupImage(tenantId, data.id, true);
  }
  async uploadImage(tenantId: string, productId: string, file?: { buffer: Buffer; originalname: string; mimetype: string }) {
    await this.assertSimpleProduct(tenantId, productId);
    return this.uploadProductImageInternal(tenantId, productId, file);
  }
  async uploadComboImage(tenantId: string, productId: string, file?: { buffer: Buffer; originalname: string; mimetype: string }, kind: 'combo'|'pizza' = 'combo') {
    const product = await this.get('catalog_products', tenantId, productId);
    if (product.product_kind !== kind) {
      throw new UnprocessableEntityException('Este item não é um combo.');
    }
    return this.uploadProductImageInternal(tenantId, productId, file);
  }
  private async uploadProductImageInternal(tenantId: string, productId: string, file?: { buffer: Buffer; originalname: string; mimetype: string }) {
    const product = await this.get('catalog_products', tenantId, productId);
    const { stagedPath: path } = await this.stageCatalogImage(tenantId, productId, file);
    let swapped: { id: string; updated_at?: string } | undefined;
    try { swapped = await this.swapImage(tenantId, productId, product.image_path, path); }
    catch (failure) {
      if (
        failure instanceof BadRequestException ||
        failure instanceof ConflictException ||
        failure instanceof ForbiddenException ||
        failure instanceof NotFoundException
      ) {
        await this.cleanupPath(tenantId, path);
      }
      throw failure;
    }
    const completed = await this.db.from('catalog_image_cleanup').update({ state: 'completed', updated_at: new Date().toISOString() }).eq('tenant_id', tenantId).eq('object_path', path).eq('state', 'pending');
    if (completed.error) this.fail(completed.error);
    const cleanup = product.image_path ? await this.cleanupPath(tenantId, product.image_path) : null;
    return { uploaded: true, cleanupPending: !!cleanup && cleanup.state !== 'completed', updated_at: swapped?.updated_at };
  }
  async removeImage(tenantId: string, productId: string) {
    await this.assertSimpleProduct(tenantId, productId);
    return this.removeProductImageInternal(tenantId, productId);
  }
  async removeComboImage(tenantId: string, productId: string, kind: 'combo'|'pizza' = 'combo') {
    const product = await this.get('catalog_products', tenantId, productId);
    if (product.product_kind !== kind) {
      throw new UnprocessableEntityException('Este item não é um combo.');
    }
    return this.removeProductImageInternal(tenantId, productId);
  }
  private async removeProductImageInternal(tenantId: string, productId: string) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (!product.image_path) return { removed: true, cleanupPending: false };
    const swapped = await this.swapImage(tenantId, productId, product.image_path, null);
    const cleanup = await this.cleanupPath(tenantId, product.image_path);
    return { removed: true, cleanupPending: cleanup.state !== 'completed', updated_at: swapped?.updated_at };
  }
  async associate(
    tenantId: string,
    productId: string,
    groupId: string,
    initialRules?: import('@saas/contracts').ProductModifierGroupRulesInput,
  ) {
    await this.assertSimpleProduct(tenantId, productId);
    const { data, error } = await this.db.from('catalog_product_groups').insert({ tenant_id: tenantId, product_id: productId, group_id: groupId }).select().single();
    if (error || !data) this.fail(error);
    if (initialRules) {
      await this.updateProductGroupRules(tenantId, productId, groupId, initialRules);
    }
    return data;
  }

  async updateProductGroupRules(
    tenantId: string,
    productId: string,
    groupId: string,
    input: import('@saas/contracts').ProductModifierGroupRulesInput,
  ) {
    await this.assertSimpleProduct(tenantId, productId);
    const [linkRes, groupRes] = await Promise.all([
      this.db
        .from('catalog_product_groups')
        .select('product_id,group_id,position,min_quantity,max_quantity,free_quantity,max_per_option,active,display_name,display_description')
        .eq('tenant_id', tenantId)
        .eq('product_id', productId)
        .eq('group_id', groupId)
        .maybeSingle(),
      this.db
        .from('catalog_modifier_groups')
        .select('id,name,min_quantity,max_quantity,free_quantity,max_per_option,active,position')
        .eq('tenant_id', tenantId)
        .eq('id', groupId)
        .maybeSingle(),
    ]);
    if (linkRes.error) this.fail(linkRes.error);
    if (groupRes.error) this.fail(groupRes.error);
    if (!linkRes.data || !groupRes.data) {
      throw new NotFoundException('Associação de grupo de complementos não encontrada para este produto.');
    }

    const group = groupRes.data as Record<string, any>;
    const currentLink = linkRes.data as ProductGroupLinkRow;

    if (input.resetToDefault) {
      const upd = await this.db
        .from('catalog_product_groups')
        .update({
          min_quantity: null,
          max_quantity: null,
          free_quantity: null,
          max_per_option: null,
          display_name: null,
          display_description: null,
          active: true,
          ...(input.position !== undefined ? { position: input.position } : {}),
        })
        .eq('tenant_id', tenantId)
        .eq('product_id', productId)
        .eq('group_id', groupId)
        .select()
        .single();
      if (upd.error) this.fail(upd.error);
      const del = await this.db
        .from('catalog_product_group_options')
        .delete()
        .eq('tenant_id', tenantId)
        .eq('product_id', productId)
        .eq('group_id', groupId);
      if (del.error && !['42P01', 'PGRST205'].includes(String(del.error.code ?? ''))) {
        this.fail(del.error);
      }
      return upd.data;
    }

    const nextMin = input.min_quantity !== undefined ? input.min_quantity : (currentLink.min_quantity ?? null);
    const nextMax = input.max_quantity !== undefined ? input.max_quantity : (currentLink.max_quantity ?? null);
    const nextFree = input.free_quantity !== undefined ? input.free_quantity : (currentLink.free_quantity ?? null);
    const nextMaxPerOpt = input.max_per_option !== undefined ? input.max_per_option : (currentLink.max_per_option ?? null);
    const nextDisplayName =
      input.display_name !== undefined
        ? (input.display_name && input.display_name.trim().length > 0 ? input.display_name.trim() : null)
        : (currentLink.display_name ?? null);
    const nextDisplayDescription =
      input.display_description !== undefined
        ? (input.display_description && input.display_description.trim().length > 0 ? input.display_description.trim() : null)
        : (currentLink.display_description ?? null);
    const nextActive = input.active !== undefined ? input.active : (currentLink.active !== false);
    const nextPosition = input.position !== undefined ? input.position : Number(currentLink.position ?? 0);

    const effMin = nextMin ?? Number(group.min_quantity ?? 0);
    const effMax = nextMax ?? Number(group.max_quantity ?? 1);
    const effFree = nextFree ?? Number(group.free_quantity ?? 0);
    const effMaxPerOpt = nextMaxPerOpt ?? Number(group.max_per_option ?? 1);

    if (effMin > effMax || effFree > effMax || effMaxPerOpt > effMax) {
      throw new BadRequestException(
        'Os limites deste produto ficaram inconsistentes (mínimo, grátis e limite por item não podem ser maiores que o máximo).',
      );
    }

    const upd = await this.db
      .from('catalog_product_groups')
      .update({
        min_quantity: nextMin,
        max_quantity: nextMax,
        free_quantity: nextFree,
        max_per_option: nextMaxPerOpt,
        display_name: nextDisplayName,
        display_description: nextDisplayDescription,
        active: nextActive,
        position: nextPosition,
      })
      .eq('tenant_id', tenantId)
      .eq('product_id', productId)
      .eq('group_id', groupId)
      .select()
      .single();
    if (upd.error) this.fail(upd.error);

    if (Array.isArray(input.options) && input.options.length > 0) {
      const optIds = [...new Set(input.options.map((o) => o.option_id))];
      const validOptsRes = await this.db
        .from('catalog_modifier_options')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('group_id', groupId)
        .in('id', optIds);
      if (validOptsRes.error) this.fail(validOptsRes.error);
      const validSet = new Set((validOptsRes.data ?? []).map((r: any) => String(r.id)));
      if (optIds.some((id) => !validSet.has(id))) {
        throw new BadRequestException('Uma ou mais opções informadas não pertencem a este grupo.');
      }

      const toUpsert: Array<Record<string, unknown>> = [];
      const toDelete: string[] = [];
      for (const opt of input.options) {
        const hasAnyOverride =
          (opt.price_cents !== undefined && opt.price_cents !== null) ||
          (opt.max_quantity !== undefined && opt.max_quantity !== null) ||
          (opt.active !== undefined && opt.active !== null) ||
          (opt.position !== undefined && opt.position !== null);
        if (hasAnyOverride) {
          toUpsert.push({
            tenant_id: tenantId,
            product_id: productId,
            group_id: groupId,
            option_id: opt.option_id,
            price_cents: opt.price_cents ?? null,
            max_quantity: opt.max_quantity ?? null,
            active: opt.active ?? null,
            position: opt.position ?? null,
          });
        } else {
          toDelete.push(opt.option_id);
        }
      }

      if (toUpsert.length > 0) {
        const upRes = await this.db
          .from('catalog_product_group_options')
          .upsert(toUpsert, { onConflict: 'tenant_id,product_id,group_id,option_id' });
        if (upRes.error) this.fail(upRes.error);
      }
      if (toDelete.length > 0) {
        const delRes = await this.db
          .from('catalog_product_group_options')
          .delete()
          .eq('tenant_id', tenantId)
          .eq('product_id', productId)
          .eq('group_id', groupId)
          .in('option_id', toDelete);
        if (delRes.error && !['42P01', 'PGRST205'].includes(String(delRes.error.code ?? ''))) {
          this.fail(delRes.error);
        }
      }
    }

    return upd.data;
  }
  async reorderProductGroups(tenantId: string, productId: string, groupIds: string[]) {
    await this.assertSimpleProduct(tenantId, productId);
    const existingRes = await this.db
      .from('catalog_product_groups')
      .select('group_id')
      .eq('tenant_id', tenantId)
      .eq('product_id', productId);
    if (existingRes.error) this.fail(existingRes.error);
    const existingSet = new Set((existingRes.data ?? []).map((r: any) => String(r.group_id)));
    for (const gid of groupIds) {
      if (!existingSet.has(gid)) {
        throw new BadRequestException('Um ou mais grupos informados não estão vinculados a este produto.');
      }
    }
    for (let i = 0; i < groupIds.length; i++) {
      const upd = await this.db
        .from('catalog_product_groups')
        .update({ position: i })
        .eq('tenant_id', tenantId)
        .eq('product_id', productId)
        .eq('group_id', groupIds[i]!);
      if (upd.error) this.fail(upd.error);
    }
    return { reordered: true, count: groupIds.length };
  }

  async linkGroupToPizza(
    tenantId: string,
    actorId: string | null,
    productId: string,
    groupId: string,
    sizeIds?: string[],
  ) {
    await this.get('catalog_modifier_groups', tenantId, groupId);
    const [prodRes, defRes] = await Promise.all([
      this.db
        .from('catalog_products')
        .select('id,name,product_kind,status')
        .eq('tenant_id', tenantId)
        .eq('id', productId)
        .maybeSingle(),
      this.db
        .from('catalog_pizza_definitions')
        .select('product_id,status,revision,draft,published_snapshot,published_version')
        .eq('tenant_id', tenantId)
        .eq('product_id', productId)
        .maybeSingle(),
    ]);
    if (prodRes.error) this.fail(prodRes.error);
    if (defRes.error) this.fail(defRes.error);
    if (!prodRes.data || prodRes.data.product_kind !== 'pizza' || !defRes.data) {
      throw new NotFoundException('Pizza não encontrada.');
    }

    const def = defRes.data as Record<string, any>;
    const baseDef =
      def.draft && typeof def.draft === 'object' && Array.isArray(def.draft.sizes)
        ? def.draft
        : def.published_snapshot;
    if (!baseDef || !Array.isArray(baseDef.sizes) || baseDef.sizes.length === 0) {
      throw new BadRequestException(
        'Cadastre pelo menos um tamanho nesta pizza antes de vincular complementos.',
      );
    }

    const filterSet = sizeIds && sizeIds.length > 0 ? new Set(sizeIds) : null;
    let updatedSizesCount = 0;
    const nextSizes = (baseDef.sizes as Array<Record<string, any>>).map((s) => {
      const matchesTarget = filterSet ? filterSet.has(String(s.id ?? '')) : s.active !== false;
      if (!matchesTarget) return s;
      // Preserva tamanhos que usam produto de referência legado sem sobrescrevê-los
      if (typeof s.modifierProductId === 'string' && s.modifierProductId) return s;
      const currentIds = Array.isArray(s.modifierGroupIds)
        ? s.modifierGroupIds.filter((x: unknown): x is string => typeof x === 'string')
        : [];
      const nextIds = currentIds.includes(groupId) ? currentIds : [...currentIds, groupId];
      updatedSizesCount++;
      return { ...s, modifierGroupIds: nextIds };
    });

    if (updatedSizesCount === 0) {
      throw new BadRequestException(
        'Nenhum tamanho ativo elegível foi encontrado nesta pizza para vincular o complemento.',
      );
    }

    const nextDefinition = { ...baseDef, sizes: nextSizes };
    const shouldPublish = def.status === 'published';
    const rpcRes = await this.db.rpc('pizza_save_definition', {
      p_tenant_id: tenantId,
      p_product_id: productId,
      p_expected_revision: Number(def.revision ?? 0),
      p_definition: nextDefinition,
      p_actor_id: actorId,
      p_publish: shouldPublish,
    });
    if (rpcRes.error) this.fail(rpcRes.error);
    return {
      linked: true,
      productId,
      groupId,
      updatedSizesCount,
      published: shouldPublish,
    };
  }

  async unlinkGroupFromPizza(
    tenantId: string,
    actorId: string | null,
    productId: string,
    groupId: string,
  ) {
    await this.get('catalog_modifier_groups', tenantId, groupId);
    const defRes = await this.db
      .from('catalog_pizza_definitions')
      .select('product_id,status,revision,draft,published_snapshot,published_version')
      .eq('tenant_id', tenantId)
      .eq('product_id', productId)
      .maybeSingle();
    if (defRes.error) this.fail(defRes.error);
    if (!defRes.data) throw new NotFoundException('Pizza não encontrada.');

    const def = defRes.data as Record<string, any>;
    const baseDef =
      def.draft && typeof def.draft === 'object' && Array.isArray(def.draft.sizes)
        ? def.draft
        : def.published_snapshot;
    if (!baseDef || !Array.isArray(baseDef.sizes)) {
      return { removed: true, productId, groupId };
    }

    const nextSizes = (baseDef.sizes as Array<Record<string, any>>).map((s) => {
      if (!Array.isArray(s.modifierGroupIds)) return s;
      return {
        ...s,
        modifierGroupIds: s.modifierGroupIds.filter((gid: unknown) => gid !== groupId),
      };
    });

    const nextDefinition = { ...baseDef, sizes: nextSizes };
    const shouldPublish = def.status === 'published';
    const rpcRes = await this.db.rpc('pizza_save_definition', {
      p_tenant_id: tenantId,
      p_product_id: productId,
      p_expected_revision: Number(def.revision ?? 0),
      p_definition: nextDefinition,
      p_actor_id: actorId,
      p_publish: shouldPublish,
    });
    if (rpcRes.error) this.fail(rpcRes.error);

    // Limpa eventual vínculo residual em catalog_product_groups (pizzas usam apenas tamanhos)
    await this.db
      .from('catalog_product_groups')
      .delete()
      .eq('tenant_id', tenantId)
      .eq('product_id', productId)
      .eq('group_id', groupId);

    return { removed: true, productId, groupId, published: shouldPublish };
  }

  async listModifierGroupProducts(
    tenantId: string,
    groupId: string,
  ): Promise<{
    items: Array<{
      id: string;
      name: string;
      product_kind: 'simple' | 'pizza' | 'combo';
      status: string;
      pizza_sizes?: string[];
    }>;
  }> {
    await this.get('catalog_modifier_groups', tenantId, groupId);
    const [linksRes, pizzaDefsRes] = await Promise.all([
      this.db
        .from('catalog_product_groups')
        .select('product_id')
        .eq('tenant_id', tenantId)
        .eq('group_id', groupId),
      this.db
        .from('catalog_pizza_definitions')
        .select('product_id,status,draft,published_snapshot,published_version')
        .eq('tenant_id', tenantId),
    ]);
    if (linksRes.error) this.fail(linksRes.error);
    if (pizzaDefsRes.error) this.fail(pizzaDefsRes.error);

    const simpleLinkProductIds = new Set<string>(
      (linksRes.data ?? []).map((r: any) => String(r.product_id)),
    );
    const pizzaSizesByProductId = new Map<string, string[]>();

    for (const def of pizzaDefsRes.data ?? []) {
      if (def.status === 'archived') continue;
      // Usa o estado autoritativo atual da pizza (mesma regra de productComplements)
      const currentDef =
        def.status === 'published' && def.published_snapshot
          ? def.published_snapshot
          : def.draft;
      const sizes: Array<any> = Array.isArray(currentDef?.sizes) ? currentDef.sizes : [];
      for (const s of sizes) {
        if (Array.isArray(s?.modifierGroupIds) && s.modifierGroupIds.includes(groupId)) {
          const pid = String(def.product_id);
          const list = pizzaSizesByProductId.get(pid) ?? [];
          const sizeName = String(s?.name || '').trim();
          if (sizeName && !list.includes(sizeName)) list.push(sizeName);
          pizzaSizesByProductId.set(pid, list);
        }
      }
    }

    const candidateIds = new Set<string>([
      ...simpleLinkProductIds,
      ...pizzaSizesByProductId.keys(),
    ]);
    if (candidateIds.size === 0) return { items: [] };

    const prodRes = await this.db
      .from('catalog_products')
      .select('id,name,product_kind,status')
      .eq('tenant_id', tenantId)
      .in('id', [...candidateIds])
      .order('name');
    if (prodRes.error) this.fail(prodRes.error);

    const items: Array<{
      id: string;
      name: string;
      product_kind: 'simple' | 'pizza' | 'combo';
      status: string;
      pizza_sizes?: string[];
    }> = [];

    for (const p of prodRes.data ?? []) {
      if (p.status === 'archived') continue;
      const pid = String(p.id);
      const kind = (p.product_kind ?? 'simple') as 'simple' | 'pizza' | 'combo';
      if (kind === 'simple') {
        if (!simpleLinkProductIds.has(pid)) continue;
        items.push({
          id: pid,
          name: String(p.name),
          product_kind: kind,
          status: String(p.status ?? 'draft'),
        });
      } else if (kind === 'pizza') {
        // Pizzas só contam como vinculadas se realmente estiverem em algum tamanho da definição
        const pizzaSizes = pizzaSizesByProductId.get(pid);
        if (!pizzaSizes || pizzaSizes.length === 0) continue;
        items.push({
          id: pid,
          name: String(p.name),
          product_kind: kind,
          status: String(p.status ?? 'draft'),
          pizza_sizes: pizzaSizes,
        });
      }
    }

    return { items };
  }

  async productGroups(tenantId: string, productId: string) {
    await this.get('catalog_products', tenantId, productId);
    const { data, error } = await this.db.from('catalog_product_groups').select('group_id,position').eq('tenant_id', tenantId).eq('product_id', productId).order('position');
    if (error) this.fail(error);
    if (!data?.length) return { items: [] };
    const groups = await this.db.from('catalog_modifier_groups').select('id,name').eq('tenant_id', tenantId).in('id', data.map(row => row.group_id));
    if (groups.error) this.fail(groups.error);
    const names = new Map((groups.data ?? []).map(group => [group.id, group.name]));
    return { items: data.map(row => ({ ...row, name: names.get(row.group_id) ?? '' })) };
  }
  async disassociate(tenantId: string, productId: string, groupId: string) {
    await this.assertSimpleProduct(tenantId, productId);
    const { data, error } = await this.db.from('catalog_product_groups').delete().eq('tenant_id', tenantId).eq('product_id', productId).eq('group_id', groupId).select('group_id').maybeSingle();
    if (error) this.fail(error);
    if (!data) throw new NotFoundException('Associação não encontrada');
    return { removed: true };
  }
  async variantsForStore(tenantId: string, storeId: string, productId: string, limit = 50, offset = 0) {
    await this.get('catalog_products', tenantId, productId);
    const variants = await this.list('catalog_variants', tenantId, { product_id: productId }, limit, offset);
    if (!variants.items.length) return variants;
    const { data, error } = await this.db.from('catalog_store_variants').select('variant_id,available,price_override_cents').eq('tenant_id', tenantId).eq('store_id', storeId).eq('product_id', productId).in('variant_id', variants.items.map(variant => variant.id));
    if (error) this.fail(error);
    const availability = new Map((data ?? []).map(row => [row.variant_id, row]));
    return { ...variants, items: variants.items.map(variant => ({ ...variant, availability: availability.get(variant.id) ?? null })) };
  }
  async availability(tenantId: string, storeId: string, productId: string, variantId: string, value: Record<string, unknown>) {
    await this.assertSimpleProduct(tenantId, productId);
    const { data, error } = await this.db.from('catalog_store_variants').upsert({ ...value, tenant_id: tenantId, store_id: storeId, product_id: productId, variant_id: variantId }, { onConflict: 'tenant_id,store_id,variant_id' }).select().single();
    if (error || !data) this.fail(error);
    return data;
  }
  async price(tenantId: string, storeId: string, productId: string, variantId: string, selections: Selection[]) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (product.product_kind && product.product_kind !== 'simple') {
      throw new UnprocessableEntityException('Este item é um combo. Use a cotação de combos.');
    }
    if (product.status !== 'active') throw new BadRequestException('Produto indisponível');
    const category = await this.get('catalog_categories', tenantId, product.category_id);
    if (!category.active) throw new BadRequestException('Categoria indisponível');
    const { data: variant, error: variantError } = await this.db.from('catalog_variants').select('*').eq('tenant_id', tenantId).eq('product_id', productId).eq('id', variantId).eq('active', true).maybeSingle();
    if (variantError) this.fail(variantError);
    if (!variant) throw new BadRequestException('Variação indisponível');
    const { data: storeVariant, error: availabilityError } = await this.db.from('catalog_store_variants').select('*').eq('tenant_id', tenantId).eq('store_id', storeId).eq('product_id', productId).eq('variant_id', variantId).eq('available', true).maybeSingle();
    if (availabilityError) this.fail(availabilityError);
    if (!storeVariant) throw new BadRequestException('Variação indisponível nesta loja');
    const { data: links, error: linkError } = await this.db
      .from('catalog_product_groups')
      .select('product_id,group_id,position,min_quantity,max_quantity,free_quantity,max_per_option,active')
      .eq('tenant_id', tenantId)
      .eq('product_id', productId);
    if (linkError) this.fail(linkError);
    const linkRows = (links ?? []) as ProductGroupLinkRow[];
    const ids = linkRows.map(link => link.group_id);
    let groups: PricedGroup[] = [];
    if (ids.length) {
      const [gRes, oRes, overridesMap] = await Promise.all([
        this.db.from('catalog_modifier_groups').select('id,min_quantity,max_quantity,free_quantity,max_per_option,active,position').eq('tenant_id', tenantId).in('id', ids),
        this.db.from('catalog_modifier_options').select('id,group_id,price_cents,max_quantity,active,position').eq('tenant_id', tenantId).in('group_id', ids),
        loadProductOptionOverrides(this.db, tenantId, [productId]),
      ]);
      if (gRes.error) this.fail(gRes.error);
      if (oRes.error) this.fail(oRes.error);
      const linkByGroupId = new Map(linkRows.map((l) => [String(l.group_id), l]));
      groups = (gRes.data ?? []).map((g: any) => {
        const link = linkByGroupId.get(String(g.id)) ?? { product_id: productId, group_id: String(g.id), active: true };
        const eff = resolveEffectiveGroupForProduct(
          g,
          link,
          (oRes.data ?? []).filter((o: any) => o.group_id === g.id),
          overridesMap.get(`${productId}::${g.id}`) ?? new Map(),
        );
        return {
          id: eff.id,
          min_quantity: eff.min_quantity,
          max_quantity: eff.max_quantity,
          free_quantity: eff.free_quantity,
          max_per_option: eff.max_per_option,
          active: eff.active,
          options: eff.options.map((o) => ({
            id: o.id,
            price_cents: o.price_cents,
            max_quantity: o.max_quantity,
            active: o.active,
          })),
        };
      });
    }
    try { return calculateCatalogPrice(storeVariant.price_override_cents ?? variant.price_cents, groups, selections); }
    catch (error) { if (error instanceof InvalidCatalogSelection) throw new BadRequestException(error.message); throw error; }
  }

  async evaluateReadiness(tenantId: string, storeId: string, productId: string) {
    const product = await this.get('catalog_products', tenantId, productId);
    const checks: { id: string; label: string; section: 'basics' | 'variants' | 'modifiers' | 'availability'; status: 'ok' | 'warning' | 'error'; message: string }[] = [];

    // Basics: Category check
    if (product.category_id) {
      try {
        const category = await this.get('catalog_categories', tenantId, product.category_id);
        if (category.active) {
          checks.push({ id: 'category', label: 'Categoria ativa', section: 'basics', status: 'ok', message: `Associado à categoria "${category.name}".` });
        } else {
          checks.push({ id: 'category', label: 'Categoria inativa', section: 'basics', status: 'error', message: `A categoria "${category.name}" vinculada está inativa.` });
        }
      } catch {
        checks.push({ id: 'category', label: 'Categoria inexistente', section: 'basics', status: 'error', message: 'A categoria vinculada não foi encontrada.' });
      }
    } else {
      checks.push({ id: 'category', label: 'Categoria obrigatória', section: 'basics', status: 'error', message: 'O produto precisa estar vinculado a uma categoria.' });
    }

    // Basics: Name
    if (product.name && product.name.trim().length >= 2) {
      checks.push({ id: 'name', label: 'Nome do produto', section: 'basics', status: 'ok', message: 'Nome informado corretamente.' });
    } else {
      checks.push({ id: 'name', label: 'Nome do produto', section: 'basics', status: 'error', message: 'O nome deve ter no mínimo 2 caracteres.' });
    }

    // Basics: Image
    if (product.image_path) {
      checks.push({ id: 'image', label: 'Foto do produto', section: 'basics', status: 'ok', message: 'Foto cadastrada.' });
    } else {
      checks.push({ id: 'image', label: 'Foto do produto', section: 'basics', status: 'warning', message: 'Adicionar uma foto aumenta a atratividade do cardápio.' });
    }

    // Variants check
    const { data: variants, error: vError } = await this.db.from('catalog_variants').select('id,name,price_cents,active').eq('tenant_id', tenantId).eq('product_id', productId);
    if (vError) this.fail(vError);
    const activeVariants = (variants ?? []).filter(v => v.active);
    if (activeVariants.length > 0) {
      const validPrices = activeVariants.filter(v => typeof v.price_cents === 'number' && v.price_cents >= 0);
      if (validPrices.length === activeVariants.length) {
        checks.push({ id: 'variants', label: 'Tamanhos e preços', section: 'variants', status: 'ok', message: `${activeVariants.length} tamanho(s) ativo(s) com preço definido.` });
      } else {
        checks.push({ id: 'variants', label: 'Preço indefinido', section: 'variants', status: 'error', message: 'Existem variações ativas sem preço válido.' });
      }
    } else {
      checks.push({ id: 'variants', label: 'Tamanhos e preços', section: 'variants', status: 'error', message: 'Cadastre ao menos uma variação ou tamanho ativo para venda.' });
    }

    // Modifiers check (effective per-product rules)
    const { data: links, error: lError } = await this.db
      .from('catalog_product_groups')
      .select('product_id,group_id,position,min_quantity,max_quantity,free_quantity,max_per_option,active')
      .eq('tenant_id', tenantId)
      .eq('product_id', productId);
    if (lError) this.fail(lError);
    const linkRows = (links ?? []) as ProductGroupLinkRow[];
    const groupIds = linkRows.map(l => l.group_id);
    let modifiersOk = true;
    if (groupIds.length > 0) {
      const [gRes, oRes, overridesMap] = await Promise.all([
        this.db.from('catalog_modifier_groups').select('id,name,min_quantity,max_quantity,free_quantity,max_per_option,active,position').eq('tenant_id', tenantId).in('id', groupIds),
        this.db.from('catalog_modifier_options').select('id,group_id,name,price_cents,max_quantity,active,position').eq('tenant_id', tenantId).in('group_id', groupIds),
        loadProductOptionOverrides(this.db, tenantId, [productId]),
      ]);
      if (gRes.error) this.fail(gRes.error);
      if (oRes.error) this.fail(oRes.error);
      const linkByGroupId = new Map(linkRows.map((l) => [String(l.group_id), l]));

      for (const group of gRes.data ?? []) {
        const link = linkByGroupId.get(String(group.id));
        if (link && link.active === false) continue;
        if (!group.active) {
          modifiersOk = false;
          checks.push({ id: `group-${group.id}`, label: `Grupo "${group.name}" inativo`, section: 'modifiers', status: 'error', message: `O grupo "${group.name}" associado está inativo.` });
          continue;
        }
        const eff = resolveEffectiveGroupForProduct(
          group,
          link ?? { product_id: productId, group_id: String(group.id), active: true },
          (oRes.data ?? []).filter((o: any) => o.group_id === group.id),
          overridesMap.get(`${productId}::${group.id}`) ?? new Map(),
        );
        const activeOptions = eff.options.filter((o) => o.active);
        if (eff.min_quantity > 0 && activeOptions.length === 0) {
          modifiersOk = false;
          checks.push({ id: `group-${group.id}`, label: `Grupo "${group.name}" sem opções`, section: 'modifiers', status: 'error', message: `O grupo obrigatório "${group.name}" não possui opções ativas cadastradas.` });
        }
      }
      if (modifiersOk) {
        checks.push({ id: 'modifiers', label: 'Grupos de complementos', section: 'modifiers', status: 'ok', message: `${groupIds.length} grupo(s) de complementos configurado(s).` });
      }
    } else {
      checks.push({ id: 'modifiers', label: 'Complementos', section: 'modifiers', status: 'ok', message: 'Nenhum grupo de complemento associado (opcional).' });
    }

    // Store availability check
    if (activeVariants.length > 0) {
      const { data: storeVariants, error: svError } = await this.db.from('catalog_store_variants').select('variant_id,available').eq('tenant_id', tenantId).eq('store_id', storeId).eq('product_id', productId);
      if (svError) this.fail(svError);
      const availableCount = (storeVariants ?? []).filter(sv => sv.available).length;
      if (storeVariants && storeVariants.length > 0 && availableCount === 0) {
        checks.push({ id: 'availability', label: 'Disponibilidade na loja', section: 'availability', status: 'warning', message: 'Todas as variações estão marcadas como indisponíveis nesta loja.' });
      } else {
        checks.push({ id: 'availability', label: 'Disponibilidade na loja', section: 'availability', status: 'ok', message: 'Disponibilidade configurada para a loja ativa.' });
      }
    }

    const hasErrors = checks.some(c => c.status === 'error');
    return {
      productId,
      status: product.status,
      isPublishable: !hasErrors,
      checks,
    };
  }

  /** Linear backoff (50ms, 100ms) between attempts; no jitter. Only 40P01/40001 are retried. */
  static readonly PUBLISH_RPC_MAX_ATTEMPTS = 3;
  static readonly PUBLISH_RPC_BACKOFF_MS = 50;

  /**
   * Single source of truth for the non-transactional test fallback.
   * ALL conditions must hold: not production (NODE_ENV/APP_ENV), NODE_ENV === 'test'
   * (isolated test run) and ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH === 'true'.
   * The caller must additionally have proven that the RPC is missing.
   */
  static nonTransactionalFallbackPolicy(env: NodeJS.ProcessEnv = process.env): { allowed: boolean; reason: string } {
    const isProduction = env.NODE_ENV === 'production' || env.APP_ENV === 'production';
    if (isProduction) return { allowed: false, reason: 'production' };
    if (env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH !== 'true') return { allowed: false, reason: 'flag_disabled' };
    if (env.NODE_ENV !== 'test') return { allowed: false, reason: 'not_isolated_test_env' };
    return { allowed: true, reason: 'isolated_test_env_with_flag' };
  }

  private static isMissingPublishRpc(error: any): boolean {
    if (!error) return false;
    if (error.code === 'PGRST202') return true;
    // 42883 may also be raised by a *nested* missing function inside an installed RPC;
    // only treat it as "RPC missing" when the message explicitly names our function.
    return error.code === '42883' && typeof error.message === 'string' && /publish_catalog_product/i.test(error.message);
  }

  private static isValidPublishPayload(data: unknown, tenantId: string, productId: string): boolean {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    const payload = data as Record<string, unknown>;
    return payload.id === productId && payload.tenant_id === tenantId && payload.status === 'active';
  }

  async publishProduct(tenantId: string, storeId: string, productId: string, options?: { expectedUpdatedAt?: string }) {
    await this.assertSimpleProduct(tenantId, productId);
    const maxAttempts = CatalogService.PUBLISH_RPC_MAX_ATTEMPTS;
    let rpcData: unknown = null;
    let rpcError: any = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await this.db.rpc('publish_catalog_product', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_product_id: productId,
        p_expected_updated_at: options?.expectedUpdatedAt ?? null,
        // p_actor_id is intentionally NOT sent in this phase (reserved for future audit; never an authorization proof).
      });
      rpcData = res.data;
      rpcError = res.error;
      if (rpcError && (rpcError.code === '40P01' || rpcError.code === '40001') && attempt < maxAttempts) {
        this.logger.warn(`Concorrência transitória na publicação (código ${rpcError.code}), tentativa ${attempt} de ${maxAttempts}.`);
        await new Promise(resolve => setTimeout(resolve, CatalogService.PUBLISH_RPC_BACKOFF_MS * attempt));
        continue;
      }
      break;
    }

    // 1. No error reported: the payload MUST prove the publication. Never fall back.
    if (!rpcError) {
      if (CatalogService.isValidPublishPayload(rpcData, tenantId, productId)) return rpcData;
      this.logger.error('Resposta inesperada da função publish_catalog_product (payload ausente ou incompatível). Publicação não confirmada.');
      throw new InternalServerErrorException('A publicação não pôde ser confirmada pelo banco de dados. Atualize o produto e verifique o status antes de tentar novamente.');
    }

    // 2. Concurrency (after retries) → 409
    const message = String(rpcError.message ?? '').toLowerCase();
    if (rpcError.code === '40001' || rpcError.code === '40P01' || rpcError.code === 'PT409') {
      throw new ConflictException('Conflito de concorrência: o produto foi modificado ou bloqueado por outro processo simultâneo. Atualize e tente novamente.');
    }
    // 3. Not found → 404
    if (rpcError.code === 'P0002') throw new NotFoundException('Produto não encontrado');
    // 4. Permission → 403
    if (rpcError.code === '42501' || message.includes('permission denied')) {
      throw new ForbiddenException('Acesso negado para o tenant ou loja informada');
    }
    // 5. Business validation → 400
    if (rpcError.code === '22000' || rpcError.code === '23503' || rpcError.code === 'P0001') {
      throw new BadRequestException(`Não é possível publicar o produto: ${rpcError.message}`);
    }

    // 6. RPC proven missing → 503, except the single explicit isolated-test exception.
    if (CatalogService.isMissingPublishRpc(rpcError)) {
      const policy = CatalogService.nonTransactionalFallbackPolicy();
      if (!policy.allowed) {
        this.logger.error(`Publicação bloqueada: função transacional publish_catalog_product não implantada (motivo: ${policy.reason}).`);
        throw new ServiceUnavailableException(
          'Publicação atômica indisponível: a função transacional de banco de dados (publish_catalog_product) não está implantada. ' +
          'A publicação foi bloqueada para evitar gravações parciais não atômicas.'
        );
      }
      this.logger.warn(`[TESTE ISOLADO] Publicação NÃO transacional executada (motivo: ${policy.reason}). Sem rollback atômico; não usar como prova de transação.`);
      return this.legacyNonTransactionalPublish(tenantId, storeId, productId, options);
    }

    // 7. Any other database error → fail without fallback.
    this.fail(rpcError);
  }

  /** Reachable ONLY from publishProduct step 6 when nonTransactionalFallbackPolicy().allowed is true. */
  private async legacyNonTransactionalPublish(tenantId: string, storeId: string, productId: string, options?: { expectedUpdatedAt?: string }) {
    const product = await this.get('catalog_products', tenantId, productId);
    if (product.status === 'archived') {
      throw new BadRequestException('Produto arquivado não pode ser publicado.');
    }

    if (options?.expectedUpdatedAt && product.updated_at !== options.expectedUpdatedAt) {
      throw new ConflictException('O produto foi alterado por outro processo. Atualize e tente novamente.');
    }

    const readiness = await this.evaluateReadiness(tenantId, storeId, productId);
    if (!readiness.isPublishable) {
      const errorMessages = readiness.checks.filter(c => c.status === 'error').map(c => c.message).join('; ');
      throw new BadRequestException(`Não é possível publicar o produto: ${errorMessages}`);
    }

    const { data: variants, error: vError } = await this.db.from('catalog_variants').select('id').eq('tenant_id', tenantId).eq('product_id', productId).eq('active', true);
    if (vError) this.fail(vError);

    if (variants?.length) {
      const storeVariantUpserts = variants.map(v => ({
        tenant_id: tenantId,
        store_id: storeId,
        product_id: productId,
        variant_id: v.id,
        available: true,
      }));
      const { error: svError } = await this.db.from('catalog_store_variants').upsert(storeVariantUpserts, { onConflict: 'tenant_id,store_id,variant_id', ignoreDuplicates: true });
      if (svError) this.fail(svError);
    }

    let query = this.db.from('catalog_products').update({ status: 'active' }).eq('tenant_id', tenantId).eq('id', productId);
    if (options?.expectedUpdatedAt) {
      query = query.eq('updated_at', options.expectedUpdatedAt);
    }
    const { data: updated, error: uError } = await query.select().maybeSingle();
    if (uError) this.fail(uError);
    if (!updated) {
      throw new ConflictException('Conflito de concorrência: o produto foi modificado durante a publicação.');
    }

    return { ...updated, message: 'Produto publicado com sucesso.' };
  }
}

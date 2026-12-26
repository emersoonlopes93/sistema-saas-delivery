import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException, Optional, Inject } from '@nestjs/common';
import type { PizzaDefinitionInput, PizzaPublicDetail, PizzaSelection, PizzaSnapshot, PizzaStoreInput } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CommercialScopeService, type CommercialActor } from './commercial-scope.js';
import { CatalogService } from './catalog.service.js';

function cleanDetail(raw: string, code: string): string | null {
  const idx = raw.indexOf(`${code}:`);
  if (idx === -1) return null;
  const tail = raw.slice(idx + code.length + 1).split(/[\r\n]/)[0]?.trim() ?? '';
  const safe = tail.replace(/[^\p{L}\p{N}\s._\-()]/gu, '').trim().slice(0, 80);
  return safe.length > 0 ? safe : null;
}

export function mapPizzaDomainError(error: any): Error {
  const message = String(error?.message ?? '');
  if (message.includes('pizza_store_changed')) {
    return new ConflictException('A configuração da unidade mudou. Seu formulário foi preservado. Carregue a configuração atual e revise antes de salvar.');
  }
  if (message.includes('pizza_creation_conflict')) {
    return new ConflictException('Esta tentativa pertence a outro cadastro. Abra um novo formulário.');
  }
  if (message.includes('pizza_revision_changed')) {
    return new ConflictException('A definição desta pizza foi alterada em outra sessão. Seu formulário foi preservado — recarregue os dados atuais para revisar.');
  }
  if (message.includes('pizza_flavor_changed')) {
    return new ConflictException('Este sabor foi alterado recentemente em outra aba ou sessão. Atualize a biblioteca de sabores e tente novamente.');
  }
  if (message.includes('pizza_version_changed')) {
    return new ConflictException('O cardápio desta pizza foi atualizado. Reabra a pizza para conferir os preços e opções atuais.');
  }
  if (message.includes('pizza_modifier_group_unavailable')) {
    return new NotFoundException('Um grupo de complementos obrigatório desta pizza está indisponível no momento.');
  }
  if (message.includes('pizza_flavor_unavailable')) {
    return new NotFoundException('Um ou mais sabores selecionados estão pausados ou indisponíveis nesta loja.');
  }
  if (message.includes('pizza_size_unavailable')) {
    return new NotFoundException('O tamanho selecionado está indisponível nesta loja.');
  }
  if (message.includes('pizza_unavailable_in_store')) {
    return new NotFoundException('Esta pizza está indisponível nesta unidade.');
  }
  if (/pizza_.*unavailable|pizza_not_found/.test(message)) {
    return new NotFoundException('Pizza, tamanho ou sabor indisponível nesta loja.');
  }
  if (message.includes('pizza_invalid_name')) {
    return new BadRequestException('Informe um nome válido para a pizza (entre 2 e 120 caracteres).');
  }
  if (message.includes('pizza_invalid_category')) {
    return new BadRequestException('Selecione uma categoria válida desta empresa para a pizza.');
  }
  if (message.includes('pizza_invalid_sizes')) {
    return new BadRequestException('Cadastre ao menos 1 tamanho (e no máximo 20) antes de salvar ou publicar a pizza.');
  }
  if (message.includes('pizza_invalid_size')) {
    const size = cleanDetail(message, 'pizza_invalid_size');
    return new BadRequestException(
      size
        ? `Tamanho "${size}" inválido: informe um nome (1 a 80 caracteres) e verifique se não há identificadores repetidos.`
        : 'Um dos tamanhos possui nome ausente ou identificador repetido.',
    );
  }
  if (message.includes('pizza_invalid_divisions')) {
    const size = cleanDetail(message, 'pizza_invalid_divisions');
    return new BadRequestException(
      size
        ? `Selecione ao menos uma divisão comercial válida (Inteira até 4 partes) no tamanho "${size}".`
        : 'Selecione ao menos uma divisão comercial válida (Inteira até 4 partes) em cada tamanho.',
    );
  }
  if (message.includes('pizza_invalid_modifier_product')) {
    const size = cleanDetail(message, 'pizza_invalid_modifier_product');
    return new BadRequestException(
      size
        ? `O produto de referência de complementos no tamanho "${size}" é inválido. Escolha um produto tradicional.`
        : 'O produto de referência de complementos selecionado é inválido.',
    );
  }
  if (message.includes('pizza_invalid_modifier_groups')) {
    const size = cleanDetail(message, 'pizza_invalid_modifier_groups');
    return new BadRequestException(
      size
        ? `Grupos de complementos inválidos no tamanho "${size}": selecione grupos existentes desta empresa sem combinar com reutilização de outro produto.`
        : 'Grupos de complementos inválidos: selecione grupos existentes desta empresa.',
    );
  }
  if (message.includes('pizza_invalid_flavors')) {
    const size = cleanDetail(message, 'pizza_invalid_flavors');
    return new BadRequestException(
      size
        ? `Habilite ao menos 1 sabor com preço definido no tamanho "${size}".`
        : 'Cada tamanho da pizza precisa ter ao menos 1 sabor habilitado com preço definido.',
    );
  }
  if (message.includes('pizza_invalid_flavor')) {
    const size = cleanDetail(message, 'pizza_invalid_flavor');
    return new BadRequestException(
      size
        ? `Sabor ou preço inválido no tamanho "${size}": verifique se os sabores pertencem ao catálogo desta empresa e têm valor válido.`
        : 'Há um sabor inexistente, repetido ou com preço fora do intervalo permitido.',
    );
  }
  if (message.includes('pizza_invalid_recipe')) {
    const size = cleanDetail(message, 'pizza_invalid_recipe');
    return new BadRequestException(
      size
        ? `A ficha técnica vinculada a um sabor no tamanho "${size}" é inválida. Selecione uma opção de produto tradicional.`
        : 'A ficha técnica vinculada a um dos sabores é inválida.',
    );
  }
  if (message.includes('pizza_invalid_store_price')) {
    return new BadRequestException('Há preços específicos da unidade inválidos ou referentes a tamanhos/sabores removidos. Carregue a configuração atual e revise.');
  }
  if (message.includes('pizza_invalid_store_revision')) {
    return new BadRequestException('A revisão da configuração da unidade é inválida. Recarregue o formulário.');
  }
  if (message.includes('pizza_invalid_policy')) {
    return new BadRequestException('Selecione uma política de preços válida (Maior preço ou Média proporcional).');
  }
  if (message.includes('pizza_invalid_status')) {
    return new BadRequestException('Não é possível aplicar este status: publique a pizza antes de ativá-la ou verifique se ela não está arquivada.');
  }
  if (message.includes('pizza_invalid_fractions')) {
    return new BadRequestException('Complete todas as partes da pizza respeitando as divisões permitidas para o tamanho selecionado.');
  }
  if (message.includes('modifier_group_limits')) {
    return new BadRequestException('Preencha os complementos obrigatórios respeitando os limites mínimo e máximo de cada grupo.');
  }
  if (message.includes('modifier_option_unavailable')) {
    return new BadRequestException('Um dos complementos escolhidos está indisponível ou excedeu o limite individual.');
  }
  if (message.includes('modifier_not_in_product')) {
    return new BadRequestException('Um dos complementos selecionados não pertence ao tamanho escolhido.');
  }
  if (message.includes('price_overflow')) {
    return new BadRequestException('O valor calculado excede o limite monetário permitido.');
  }
  if (/pizza_invalid|modifier_/.test(message) || ['23503', '23514', '23505'].includes(error?.code)) {
    return new BadRequestException('Verifique os campos destacados: há tamanhos, sabores ou complementos com configuração inconsistente.');
  }
  return new InternalServerErrorException('Não foi possível concluir a operação nas pizzas.');
}

@Injectable()
export class PizzasService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly scope: CommercialScopeService,
    @Optional() @Inject(CatalogService) private readonly catalog?: CatalogService,
  ) {}

  private get db() { return this.supabase.getAdminClient(); }

  private check(error: any): void {
    if (!error) return;
    throw mapPizzaDomainError(error);
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<any> {
    const result = await this.db.rpc(name, args);
    this.check(result.error);
    return result.data;
  }

  async list(tenantId: string, storeId: string) {
    const defs = await this.db.from('catalog_pizza_definitions').select('*').eq('tenant_id', tenantId).order('updated_at', { ascending: false }).limit(100);
    if (defs.error && ['42P01', 'PGRST205'].includes(defs.error.code)) return { items: [] };
    this.check(defs.error);
    const ids = (defs.data ?? []).map((d: any) => d.product_id);
    if (!ids.length) return { items: [] };
    const [products, stores] = await Promise.all([
      this.db.from('catalog_products').select('id,name,description,category_id,image_path').eq('tenant_id', tenantId).in('id', ids),
      this.db.from('catalog_pizza_stores').select('*').eq('tenant_id', tenantId).eq('store_id', storeId).in('product_id', ids),
    ]);
    this.check(products.error);
    this.check(stores.error);
    const p = new Map((products.data ?? []).map((row: any) => [row.id, row]));
    const s = new Map((stores.data ?? []).map((row: any) => [row.product_id, row]));
    return { items: (defs.data ?? []).map((d: any) => ({ ...d, product: p.get(d.product_id), store: s.get(d.product_id) ?? null })) };
  }

  async getOne(tenantId: string, storeId: string, productId: string) {
    const [def, product, store] = await Promise.all([
      this.db.from('catalog_pizza_definitions').select('*').eq('tenant_id', tenantId).eq('product_id', productId).maybeSingle(),
      this.db.from('catalog_products').select('id,name,description,category_id,image_path').eq('tenant_id', tenantId).eq('id', productId).eq('product_kind', 'pizza').maybeSingle(),
      this.db.from('catalog_pizza_stores').select('*').eq('tenant_id', tenantId).eq('store_id', storeId).eq('product_id', productId).maybeSingle(),
    ]);
    this.check(def.error);
    this.check(product.error);
    this.check(store.error);
    if (!def.data || !product.data) throw new NotFoundException('Pizza não encontrada.');
    let imageUrl: string | null = null;
    if (product.data.image_path?.startsWith(`${tenantId}/${productId}/`)) {
      const signed = await this.db.storage.from('catalog-images').createSignedUrl(product.data.image_path, 600);
      if (!signed.error && signed.data?.signedUrl) imageUrl = signed.data.signedUrl;
    }
    return {
      ...def.data,
      product: product.data,
      store: store.data ?? null,
      imageUrl,
    };
  }

  async flavors(tenantId: string) {
    const res = await this.db.from('catalog_pizza_flavors').select('id,name,description,active,updated_at').eq('tenant_id', tenantId).order('name').limit(1000);
    this.check(res.error);
    const rows = res.data ?? [];
    if (!rows.length) return { items: [] };

    // Enrich flavors with non-archived pizza usage counts so global pause shows real impact.
    const linksRes = await this.db
      .from('catalog_pizza_size_flavors')
      .select('flavor_id,product_id,state')
      .eq('tenant_id', tenantId);
    if (linksRes.error) return { items: rows.map((f: any) => ({ ...f, linked_pizzas_count: 0, linked_pizza_names: [] })) };

    const productIds = [...new Set((linksRes.data ?? []).map((r: any) => String(r.product_id)))];
    const pizzaNamesById = new Map<string, string>();
    if (productIds.length > 0) {
      const [prodsRes, defsRes] = await Promise.all([
        this.db.from('catalog_products').select('id,name,status').eq('tenant_id', tenantId).in('id', productIds),
        this.db.from('catalog_pizza_definitions').select('product_id,status,draft').eq('tenant_id', tenantId).in('product_id', productIds),
      ]);
      const defMap = new Map((defsRes.data ?? []).map((d: any) => [String(d.product_id), d]));
      for (const p of prodsRes.data ?? []) {
        const def: any = defMap.get(String(p.id));
        if (p.status === 'archived' || def?.status === 'archived') continue;
        const displayName = def?.status === 'draft' && typeof def?.draft?.name === 'string' && def.draft.name.trim()
          ? def.draft.name.trim()
          : String(p.name);
        pizzaNamesById.set(String(p.id), displayName);
      }
    }

    const pizzasByFlavor = new Map<string, Set<string>>();
    for (const link of linksRes.data ?? []) {
      const pid = String(link.product_id);
      if (!pizzaNamesById.has(pid)) continue;
      const fid = String(link.flavor_id);
      const set = pizzasByFlavor.get(fid) ?? new Set<string>();
      set.add(pid);
      pizzasByFlavor.set(fid, set);
    }

    return {
      items: rows.map((f: any) => {
        const pids = [...(pizzasByFlavor.get(String(f.id)) ?? [])];
        const names = pids.map((pid) => pizzaNamesById.get(pid)!).filter(Boolean).sort((a, b) => a.localeCompare(b, 'pt-BR'));
        return {
          ...f,
          linked_pizzas_count: names.length,
          linked_pizza_names: names.slice(0, 6),
        };
      }),
    };
  }

  async saveFlavor(actor: CommercialActor, id: string, input: { name: string; description: string | null; active: boolean; expectedUpdatedAt?: string }) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('pizza_save_flavor', { p_tenant_id: actor.tenantId, p_flavor_id: id, p_input: input, p_actor_id: actor.userId });
  }

  async create(actor: CommercialActor, input: { name: string; categoryId: string; description: string | null; requestId?: string }) {
    await this.scope.assertTenantWide(actor);
    return this.rpc('pizza_create_draft', { p_tenant_id: actor.tenantId, p_category_id: input.categoryId, p_name: input.name, p_description: input.description, p_actor_id: actor.userId, p_request_id: input.requestId ?? null });
  }

  async save(actor: CommercialActor, productId: string, input: PizzaDefinitionInput, publish: boolean) {
    await this.scope.assertTenantWide(actor);
    const { expectedRevision, ...definition } = input;
    return this.rpc('pizza_save_definition', { p_tenant_id: actor.tenantId, p_product_id: productId, p_expected_revision: expectedRevision, p_definition: definition, p_actor_id: actor.userId, p_publish: publish });
  }

  async store(actor: CommercialActor, productId: string, input: PizzaStoreInput) {
    await this.scope.assertStoreScope(actor, actor.storeId);
    return this.rpc('pizza_set_store', { p_tenant_id: actor.tenantId, p_store_id: actor.storeId, p_product_id: productId, p_config: input, p_actor_id: actor.userId });
  }

  async setStatus(actor: CommercialActor, id: string, expectedRevision: number, status: 'published' | 'paused' | 'archived') {
    await this.scope.assertTenantWide(actor);
    return this.rpc('pizza_set_status', { p_tenant_id: actor.tenantId, p_product_id: id, p_expected_revision: expectedRevision, p_status: status, p_actor_id: actor.userId });
  }

  async quote(tenantId: string, storeId: string, productId: string, selection: PizzaSelection): Promise<PizzaSnapshot & { compositionHash: string }> {
    return this.rpc('resolve_pizza_sale', { p_tenant_id: tenantId, p_store_id: storeId, p_product_id: productId, p_selection: selection });
  }

  async publicMenu(tenantId: string, storeId: string, productId: string | null = null): Promise<PizzaPublicDetail[]> {
    const res = await this.db.rpc('pizza_public_menu', { p_tenant_id: tenantId, p_store_id: storeId, p_product_id: productId });
    if (res.error && ['PGRST202', '42P01', '42883'].includes(res.error.code)) return [];
    this.check(res.error);
    const rows: PizzaPublicDetail[] = res.data ?? [];
    if (!rows.length) return rows;
    const images = await this.db.from('catalog_products').select('id,image_path,position').eq('tenant_id', tenantId).in('id', rows.map((p) => p.id));
    this.check(images.error);
    const paths = (images.data ?? []).filter((p: any) => p.image_path?.startsWith(`${tenantId}/${p.id}/`)).map((p: any) => p.image_path as string);
    const urls = new Map<string, string>();
    if (paths.length) {
      const signed = await this.db.storage.from('catalog-images').createSignedUrls(paths, 600);
      if (!signed.error) for (const image of signed.data ?? []) if (image.path && image.signedUrl && !image.error) urls.set(image.path, image.signedUrl);
    }
    const byId = new Map<string, { imageUrl: string | null; position?: number }>((images.data ?? []).map((p: any) => [p.id, {imageUrl: urls.get(p.image_path) ?? null, position:p.position}]));
    return rows.map((p) => ({ ...p, imageUrl: byId.get(p.id)?.imageUrl ?? null, position: byId.get(p.id)?.position }));
  }

  async uploadImage(actor: CommercialActor, id: string, file?: { buffer: Buffer; originalname: string; mimetype: string }) {
    await this.scope.assertTenantWide(actor);
    if (!this.catalog) throw new InternalServerErrorException('Serviço de imagens indisponível.');
    return this.catalog.uploadComboImage(actor.tenantId, id, file, 'pizza');
  }

  async removeImage(actor: CommercialActor, id: string) {
    await this.scope.assertTenantWide(actor);
    if (!this.catalog) throw new InternalServerErrorException('Serviço de imagens indisponível.');
    return this.catalog.removeComboImage(actor.tenantId, id, 'pizza');
  }
}

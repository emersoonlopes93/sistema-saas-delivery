import {
  BadRequestException,
  ConflictException,
  Injectable,
} from "@nestjs/common";
import {
  convertMilliToInventoryUnit,
  type AdvancedRecipeComponent,
  type InventoryUnit,
  type SavePreparationInput,
  type SaveAdvancedSheetInput,
} from "@saas/contracts";
import { SupabaseService } from "../../core/supabase/supabase.service.js";

@Injectable()
export class AdvancedRecipesService {
  constructor(private readonly supabase: SupabaseService) {}
  private get db() {
    return this.supabase.getAdminClient();
  }
  private async rows(table: string, tenantId: string) {
    const rows: any[] = [];
    for (let offset = 0; offset < 50000; offset += 500) {
      const { data, error } = await this.db
        .from(table)
        .select("*")
        .eq("tenant_id", tenantId)
        .order("id")
        .range(offset, offset + 499);
      if (error) this.failure(error);
      rows.push(...(data ?? []));
      if ((data ?? []).length < 500) return { data: rows, error: null };
    }
    throw new BadRequestException("A consulta excede o limite de segurança.");
  }
  private failure(error: { message?: string } | null) {
    if (error?.message?.includes("combo_sheet"))
      throw new BadRequestException(
        "Configure as fichas dos produtos que compõem o combo. O combo não recebe uma segunda composição de estoque.",
      );
    if (error?.message?.includes("version_conflict"))
      throw new ConflictException(
        "A receita mudou. Recarregue antes de salvar.",
      );
    if (error?.message?.includes("cycle_or_depth"))
      throw new BadRequestException(
        "A composição cria um ciclo ou ultrapassa oito níveis de receitas.",
      );
    if (error?.message?.includes("limit"))
      throw new BadRequestException(
        "A composição ultrapassa os limites seguros. Reduza os componentes ou níveis.",
      );
    throw new BadRequestException(
      "Não foi possível validar a composição. Confira referências, unidades, rendimento e quantidades.",
    );
  }
  async quote(
    tenantId: string,
    storeId: string,
    components: AdvancedRecipeComponent[],
  ) {
    const { data, error } = await this.db.rpc("quote_inventory_components", {
      p_tenant: tenantId,
      p_store: storeId,
      p_components: components,
    });
    if (error) this.failure(error);
    return data;
  }
  async save(tenantId: string, input: SavePreparationInput) {
    const { data, error } = await this.db.rpc("save_inventory_preparation", {
      p_tenant: tenantId,
      p_payload: input,
    });
    if (error) this.failure(error);
    return { id: data };
  }
  async saveSheet(tenantId: string, input: SaveAdvancedSheetInput) {
    const { data, error } = await this.db.rpc("save_inventory_advanced_sheet", {
      p_tenant: tenantId,
      p_payload: input,
    });
    if (error) this.failure(error);
    return { id: data };
  }
  async library(tenantId: string, storeId: string) {
    const [
      preparations,
      components,
      links,
      sheets,
      variants,
      products,
      options,
    ] = await Promise.all([
      this.rows("inventory_preparations", tenantId),
      this.rows("inventory_preparation_components", tenantId),
      this.rows("inventory_sheet_preparations", tenantId),
      this.rows("inventory_recipes", tenantId),
      this.rows("catalog_variants", tenantId),
      this.rows("catalog_products", tenantId),
      this.rows("catalog_modifier_options", tenantId),
    ]);
    if (
      [
        preparations,
        components,
        links,
        sheets,
        variants,
        products,
        options,
      ].some((r) => r.error)
    )
      this.failure(null);
    const normalized = (c: any): AdvancedRecipeComponent => ({
      ingredientId: c.ingredient_id ?? null,
      preparationId: c.child_preparation_id ?? c.preparation_id ?? null,
      quantity: convertMilliToInventoryUnit(
        Number(c.quantity_milli),
        c.unit as InventoryUnit,
      ),
      unit: c.unit,
    });
    const result = [];
    // Bound RPC concurrency even for a full library.
    for (let offset = 0; offset < preparations.data.length; offset += 10) {
      result.push(
        ...(await Promise.all(
          preparations.data.slice(offset, offset + 10).map(async (p) => {
            const items = (components.data ?? [])
              .filter((c) => c.preparation_id === p.id)
              .map((c) => normalized({ ...c, preparation_id: null }));
            const usedBy = (components.data ?? [])
              .filter((c) => c.child_preparation_id === p.id)
              .map((c) => ({
                kind: "recipe",
                id: c.preparation_id,
                name:
                  preparations.data?.find((r) => r.id === c.preparation_id)
                    ?.name ?? "Receita",
              }));
            for (const link of (links.data ?? []).filter(
              (l) => l.preparation_id === p.id,
            )) {
              const sheet = sheets.data?.find((s) => s.id === link.recipe_id);
              const variant = variants.data?.find(
                (v) => v.id === sheet?.variant_id,
              );
              const product = products.data?.find(
                (v) => v.id === variant?.product_id,
              );
              usedBy.push({
                kind: "product",
                id: link.recipe_id,
                name: variant
                  ? `${product?.name ?? "Produto"} — ${variant.name}`
                  : (options.data?.find(
                      (o) => o.id === sheet?.modifier_option_id,
                    )?.name ?? "Complemento"),
              });
            }
            return {
              id: p.id,
              name: p.name,
              description: p.description,
              category: p.category,
              instructions: p.instructions,
              yieldQuantity: convertMilliToInventoryUnit(
                Number(p.yield_milli),
                p.yield_unit,
              ),
              yieldUnit: p.yield_unit,
              active: p.active,
              revision: Number(p.revision),
              components: items,
              cost: await this.quote(tenantId, storeId, items),
              usedBy,
            };
          }),
        )),
      );
    }
    return result;
  }
  async sheetComponents(tenantId: string) {
    const [direct, linked] = await Promise.all([
      this.rows("inventory_recipe_items", tenantId),
      this.rows("inventory_sheet_preparations", tenantId),
    ]);
    if (direct.error || linked.error) this.failure(null);
    return [...(direct.data ?? []), ...(linked.data ?? [])].map((c: any) => ({
      sheetId: c.recipe_id,
      ingredientId: c.ingredient_id ?? null,
      preparationId: c.preparation_id ?? null,
      quantity: convertMilliToInventoryUnit(Number(c.quantity_milli), c.unit),
      unit: c.unit,
    }));
  }
}

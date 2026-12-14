import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreateSupplierInput,
  ListSuppliersQuery,
  SupplierSummary,
  UpdateSupplierInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

@Injectable()
export class SuppliersService {
  constructor(private readonly supabase: SupabaseService) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private mapSupplierRow(
    row: Record<string, any>,
    stats?: { purchaseCount: number; lastPurchaseAt: string | null; totalSpentCents: number },
  ): SupplierSummary {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      tradeName: String(row.trade_name),
      legalName: row.legal_name ?? null,
      taxId: row.tax_id ?? null,
      category: row.category ?? null,
      phone: row.phone ?? null,
      whatsapp: row.whatsapp ?? null,
      email: row.email ?? null,
      address: row.address_text ?? null,
      leadTimeDays: row.typical_lead_time_days != null ? Number(row.typical_lead_time_days) : null,
      paymentTerms: row.payment_terms ?? null,
      notes: row.notes ?? null,
      active: Boolean(row.active),
      archivedAt: row.archived_at ?? null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      storePurchaseCount: stats?.purchaseCount ?? 0,
      storeLastPurchaseAt: stats?.lastPurchaseAt ?? null,
      storeTotalSpentCents: stats?.totalSpentCents ?? 0,
    };
  }

  async list(tenantId: string, storeId: string, query: ListSuppliersQuery = {}) {
    let supQuery = this.db
      .from('inventory_suppliers')
      .select(
        'id, tenant_id, trade_name, legal_name, tax_id, category, phone, whatsapp, email, address_text, typical_lead_time_days, payment_terms, notes, active, archived_at, created_at, updated_at',
      )
      .eq('tenant_id', tenantId)
      .order('active', { ascending: false })
      .order('trade_name', { ascending: true });

    if (query.activeOnly) {
      supQuery = supQuery.eq('active', true);
    }

    const [{ data: suppliers, error: supErr }, { data: storePurchases, error: purErr }] =
      await Promise.all([
        supQuery,
        this.db
          .from('inventory_purchases')
          .select('supplier_id, total_cost_cents, purchase_date')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('status', 'confirmed')
          .not('supplier_id', 'is', null),
      ]);

    if (supErr || purErr) {
      throw new BadRequestException('Não foi possível listar os fornecedores.');
    }

    const statsMap = new Map<
      string,
      { purchaseCount: number; lastPurchaseAt: string | null; totalSpentCents: number }
    >();
    for (const row of storePurchases ?? []) {
      const sid = String(row.supplier_id);
      const curr = statsMap.get(sid) ?? {
        purchaseCount: 0,
        lastPurchaseAt: null,
        totalSpentCents: 0,
      };
      curr.purchaseCount += 1;
      curr.totalSpentCents += Number(row.total_cost_cents ?? 0);
      const pDate = String(row.purchase_date);
      if (!curr.lastPurchaseAt || pDate > curr.lastPurchaseAt) {
        curr.lastPurchaseAt = pDate;
      }
      statsMap.set(sid, curr);
    }

    const search = query.search?.trim().toLowerCase() ?? '';
    const category = query.category?.trim().toLowerCase() ?? '';

    const items = (suppliers ?? [])
      .filter((row: any) => {
        if (category && String(row.category ?? '').toLowerCase() !== category) {
          return false;
        }
        if (!search) return true;
        return (
          String(row.trade_name ?? '').toLowerCase().includes(search) ||
          String(row.legal_name ?? '').toLowerCase().includes(search) ||
          String(row.tax_id ?? '').toLowerCase().includes(search) ||
          String(row.category ?? '').toLowerCase().includes(search)
        );
      })
      .map((row: any) => this.mapSupplierRow(row, statsMap.get(String(row.id))));

    return { items };
  }

  async getDetail(tenantId: string, storeId: string, supplierId: string) {
    const { data: supplier, error: supErr } = await this.db
      .from('inventory_suppliers')
      .select(
        'id, tenant_id, trade_name, legal_name, tax_id, category, phone, whatsapp, email, address_text, typical_lead_time_days, payment_terms, notes, active, archived_at, created_at, updated_at',
      )
      .eq('tenant_id', tenantId)
      .eq('id', supplierId)
      .maybeSingle();

    if (supErr || !supplier) {
      throw new NotFoundException('Fornecedor não encontrado.');
    }

    const { data: purchases, error: purErr } = await this.db
      .from('inventory_purchases')
      .select('id, purchase_date, document_ref, status, total_cost_cents, confirmed_at, corrected_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('supplier_id', supplierId)
      .in('status', ['confirmed', 'corrected'])
      .order('purchase_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(50);

    if (purErr) {
      throw new BadRequestException('Não foi possível carregar o histórico de compras do fornecedor.');
    }

    const purchaseIds = (purchases ?? []).map((p: any) => String(p.id));
    let purchaseItems: any[] = [];
    if (purchaseIds.length > 0) {
      const { data: itemsData, error: itemsErr } = await this.db
        .from('inventory_purchase_items')
        .select(
          'id, purchase_id, ingredient_id, ingredient_name_snapshot, reference_unit, presentation_id, presentation_snapshot, input_quantity, input_unit, base_qty_milli, allocated_total_cost_cents, effective_unit_cost_cents, effective_presentation_cost_cents, created_at',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('purchase_id', purchaseIds)
        .order('created_at', { ascending: false });

      if (itemsErr) {
        throw new BadRequestException('Não foi possível carregar os itens fornecidos na loja.');
      }
      purchaseItems = itemsData ?? [];
    }

    const purchaseById = new Map<string, any>();
    let totalSpentCents = 0;
    let lastPurchaseAt: string | null = null;
    let confirmedCount = 0;
    for (const p of purchases ?? []) {
      purchaseById.set(String(p.id), p);
      if (p.status === 'confirmed') {
        confirmedCount += 1;
        totalSpentCents += Number(p.total_cost_cents ?? 0);
        const pDate = String(p.purchase_date);
        if (!lastPurchaseAt || pDate > lastPurchaseAt) {
          lastPurchaseAt = pDate;
        }
      }
    }

    const suppliedMap = new Map<
      string,
      {
        ingredientId: string;
        ingredientName: string;
        referenceUnit: string;
        lastPurchaseDate: string;
        lastEffectiveUnitCostCents: number;
        purchaseCount: number;
      }
    >();

    const priceHistory = purchaseItems.map((it: any) => {
      const p = purchaseById.get(String(it.purchase_id));
      const purchaseDate = String(p?.purchase_date ?? '');
      const status = String(p?.status ?? 'confirmed');
      const effCost = Number(it.effective_unit_cost_cents ?? 0);

      if (status === 'confirmed') {
        const prev = suppliedMap.get(String(it.ingredient_id));
        if (!prev) {
          suppliedMap.set(String(it.ingredient_id), {
            ingredientId: String(it.ingredient_id),
            ingredientName: String(it.ingredient_name_snapshot),
            referenceUnit: String(it.reference_unit),
            lastPurchaseDate: purchaseDate,
            lastEffectiveUnitCostCents: effCost,
            purchaseCount: 1,
          });
        } else {
          prev.purchaseCount += 1;
          if (purchaseDate > prev.lastPurchaseDate) {
            prev.lastPurchaseDate = purchaseDate;
            prev.lastEffectiveUnitCostCents = effCost;
          }
        }
      }

      return {
        purchaseItemId: String(it.id),
        purchaseId: String(it.purchase_id),
        purchaseDate,
        documentRef: p?.document_ref ?? null,
        status,
        ingredientId: String(it.ingredient_id),
        ingredientName: String(it.ingredient_name_snapshot),
        referenceUnit: String(it.reference_unit),
        presentationId: it.presentation_id ?? null,
        presentationName: (it.presentation_snapshot as any)?.name ?? null,
        inputQuantity: Number(it.input_quantity),
        inputUnit: String(it.input_unit),
        baseQtyMilli: Number(it.base_qty_milli),
        allocatedTotalCostCents: Number(it.allocated_total_cost_cents),
        effectiveUnitCostCents: effCost,
        effectivePresentationCostCents:
          it.effective_presentation_cost_cents != null
            ? Number(it.effective_presentation_cost_cents)
            : null,
      };
    });

    return {
      supplier: this.mapSupplierRow(supplier, {
        purchaseCount: confirmedCount,
        lastPurchaseAt,
        totalSpentCents,
      }),
      recentPurchases: (purchases ?? []).map((p: any) => ({
        id: String(p.id),
        purchaseDate: String(p.purchase_date),
        documentRef: p.document_ref ?? null,
        status: String(p.status),
        totalCostCents: Number(p.total_cost_cents ?? 0),
        confirmedAt: p.confirmed_at ?? null,
        correctedAt: p.corrected_at ?? null,
      })),
      suppliedIngredients: Array.from(suppliedMap.values()),
      priceHistory,
    };
  }

  async create(tenantId: string, actorId: string, input: CreateSupplierInput) {
    const { data, error } = await this.db
      .from('inventory_suppliers')
      .insert({
        tenant_id: tenantId,
        trade_name: input.tradeName.trim(),
        legal_name: input.legalName?.trim() || null,
        tax_id: input.taxId?.trim() || null,
        category: input.category?.trim() || null,
        phone: input.phone?.trim() || null,
        whatsapp: input.whatsapp?.trim() || null,
        email: input.email?.trim() || null,
        address_text: input.address?.trim() || null,
        typical_lead_time_days: input.leadTimeDays ?? null,
        payment_terms: input.paymentTerms?.trim() || null,
        notes: input.notes?.trim() || null,
        active: input.active ?? true,
        created_by: actorId,
      })
      .select('*')
      .single();

    if (error?.code === '23505') {
      throw new ConflictException('Já existe um fornecedor ativo com este nome ou CPF/CNPJ.');
    }
    if (error || !data) {
      throw new BadRequestException('Não foi possível cadastrar o fornecedor.');
    }

    return this.mapSupplierRow(data);
  }

  async update(tenantId: string, supplierId: string, input: UpdateSupplierInput) {
    const payload: Record<string, unknown> = {};
    if (input.tradeName !== undefined) payload.trade_name = input.tradeName.trim();
    if (input.legalName !== undefined) payload.legal_name = input.legalName?.trim() || null;
    if (input.taxId !== undefined) payload.tax_id = input.taxId?.trim() || null;
    if (input.category !== undefined) payload.category = input.category?.trim() || null;
    if (input.phone !== undefined) payload.phone = input.phone?.trim() || null;
    if (input.whatsapp !== undefined) payload.whatsapp = input.whatsapp?.trim() || null;
    if (input.email !== undefined) payload.email = input.email?.trim() || null;
    if (input.address !== undefined) payload.address_text = input.address?.trim() || null;
    if (input.leadTimeDays !== undefined) payload.typical_lead_time_days = input.leadTimeDays ?? null;
    if (input.paymentTerms !== undefined) payload.payment_terms = input.paymentTerms?.trim() || null;
    if (input.notes !== undefined) payload.notes = input.notes?.trim() || null;
    if (input.active !== undefined) payload.active = input.active;

    if (Object.keys(payload).length === 0) {
      throw new BadRequestException('Nenhuma alteração informada para o fornecedor.');
    }

    const { data, error } = await this.db
      .from('inventory_suppliers')
      .update(payload)
      .eq('tenant_id', tenantId)
      .eq('id', supplierId)
      .select('*')
      .maybeSingle();

    if (error?.code === '23505') {
      throw new ConflictException('Já existe outro fornecedor ativo com este nome ou CPF/CNPJ.');
    }
    if (error) {
      throw new BadRequestException('Não foi possível atualizar o fornecedor.');
    }
    if (!data) {
      throw new NotFoundException('Fornecedor não encontrado.');
    }

    return this.mapSupplierRow(data);
  }

  async remove(tenantId: string, supplierId: string) {
    const { data, error } = await this.db
      .from('inventory_suppliers')
      .delete()
      .eq('tenant_id', tenantId)
      .eq('id', supplierId)
      .select('id')
      .maybeSingle();

    if (error?.message?.includes('supplier_has_purchase_history') || error?.code === '23503') {
      throw new ConflictException(
        'Este fornecedor possui histórico de compras e não pode ser excluído. Arquive o fornecedor para preservá-lo no histórico.',
      );
    }
    if (error) {
      throw new BadRequestException('Não foi possível remover o fornecedor.');
    }
    if (!data) {
      throw new NotFoundException('Fornecedor não encontrado.');
    }
    return { deleted: true, id: supplierId };
  }
}

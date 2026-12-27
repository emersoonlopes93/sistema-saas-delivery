import {
  buildStorePublicSlugSuggestions,
  validateStorePublicSlug,
  type StorePublicSlugAvailabilityResponse,
} from '@saas/contracts';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Checks whether a short public menu link is valid and available across BOTH
 * active, historical and permanently retired addresses.
 * Never leaks information about other tenants/stores when unavailable.
 */
export async function checkPublicSlugAvailability(
  db: SupabaseClient,
  rawSlug: string,
  currentStoreId?: string | null,
): Promise<StorePublicSlugAvailabilityResponse> {
  const validation = validateStorePublicSlug(rawSlug);
  const candidate = rawSlug.trim().toLowerCase();

  if (!validation.valid) {
    return {
      slug: candidate,
      available: false,
      reason: validation.reason,
      message: validation.message,
      suggestions:
        validation.reason === 'empty'
          ? []
          : buildStorePublicSlugSuggestions(candidate),
    };
  }

  const slug = validation.slug;

  const [activeRes, historyRes, reservationRes] = await Promise.all([
    db
      .from('stores')
      .select('id')
      .eq('public_slug', slug)
      .maybeSingle(),
    db
      .from('store_public_slug_history')
      .select('store_id')
      .eq('slug', slug)
      .maybeSingle(),
    db.from('store_public_slug_reservations').select('owner_store_id').eq('slug', slug).maybeSingle(),
  ]);

  if (activeRes.error || historyRes.error || reservationRes.error) {
    throw activeRes.error || historyRes.error || reservationRes.error;
  }

  if (activeRes.data) {
    if (currentStoreId && activeRes.data.id === currentStoreId) {
      return {
        slug,
        available: true,
        reason: 'current',
        message: 'Este já é o endereço atual do seu cardápio.',
        suggestions: [],
      };
    }
    return {
      slug,
      available: false,
      reason: 'taken',
      message: 'Este endereço já está sendo usado por outra loja.',
      suggestions: buildStorePublicSlugSuggestions(slug),
    };
  }

  if (historyRes.data) {
    if (currentStoreId && historyRes.data.store_id === currentStoreId) {
      return {
        slug,
        available: true,
        message: 'Disponível para reativar (este endereço já pertenceu à sua loja).',
        suggestions: [],
      };
    }
    return {
      slug,
      available: false,
      reason: 'historical_reserved',
      message: 'Este endereço não está disponível. Escolha outro nome.',
      suggestions: buildStorePublicSlugSuggestions(slug),
    };
  }

  if (reservationRes.data && (!currentStoreId || reservationRes.data.owner_store_id !== currentStoreId)) {
    return {
      slug,
      available: false,
      reason: 'historical_reserved',
      message: 'Este endereço não está disponível. Escolha outro nome.',
      suggestions: buildStorePublicSlugSuggestions(slug),
    };
  }

  return {
    slug,
    available: true,
    message: 'Endereço disponível!',
    suggestions: [],
  };
}


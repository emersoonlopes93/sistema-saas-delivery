"use client";

import { catalogPriceLabel } from '@saas/utils';
import { StorefrontCover } from '@saas/ui/dist/storefront-cover.js';
import { PizzaConfiguratorDialog } from '@saas/ui/dist/pizza-configurator-dialog.js';
import type { PizzaConfiguration } from '@saas/ui/dist/pizza-configurator.js';
import { pizzaCompositionLines, type PizzaPublicDetail, type PizzaSnapshot } from '@saas/contracts';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  DEFAULT_STORE_BRANDING_COLORS,
  resolveStorefrontPresentation,
  type StorefrontPresentation,
  type ConversionPlacement,
  type ConversionRecommendationItem,
  type StoreBrandingPublic,
  type StorePublicIdentityResponse,
} from "@saas/contracts";
import { CheckoutPanel } from "./checkout-panel";
import {
  describeStoreOperatingState,
  type PublicStoreOperatingState,
} from "./operating-status";
import { ComboConfiguratorModal, type ComboCartLine, type ComboPickPayload } from "@/components/combo-configurator-modal";
import { ConversionRecommendations } from "@/components/conversion-recommendations";
import { ShareQrModal } from "@/components/share-qr-modal";
import {
  ConsumerPortalDrawer,
  type RebuyCartLine,
} from "@/components/consumer-portal-drawer";
import {
  consumerApiFetch,
  hydrateConsumerSession,
  loadConsumerSession,
  subscribeConsumerCrossTabSync,
  type ConsumerSession,
} from "@/lib/consumer-session";
import { readDeviceProfile, type DeviceProfile } from "@/lib/device-profile";
import { generatePseudonymousHex, trackConversionEvent } from "@/lib/conversion-telemetry";

let acceptSequence = 0;

type LabelBadge = { id: string; name: string; tone: string };
type Item = {
  id: string;
  name: string;
  description: string | null;
  categoryId: string;
  position?: number;
  available: boolean;
  minPriceCents: number | null;
  priceFrom?: boolean | null;
  imageUrl: string | null;
  labels?: LabelBadge[];
};
type ComboCardItem = {
  id: string;
  productKind: "combo";
  name: string;
  description: string | null;
  categoryId: string;
  position?: number;
  comboVariantId: string;
  version: number;
  minPriceCents: number;
  priceFrom?: boolean | null;
  referenceCents: number;
  savingsCents: number;
  imageUrl: string | null;
  labels?: LabelBadge[];
};
type ShowcaseItem = {
  id: string;
  productKind: "simple" | "combo" | "pizza";
  name: string;
  description: string | null;
  categoryId: string;
  minPriceCents: number;
  priceFrom?: boolean | null;
  originalPriceCents: number | null;
  savingsCents: number;
  comboVersion: number | null;
  imageUrl: string | null;
  labels?: LabelBadge[];
};
type ShowcaseSection = {
  id: string;
  name: string;
  kind: string;
  label?: LabelBadge | null;
  items: ShowcaseItem[];
};
type Group = {
  id: string;
  name: string;
  description: string | null;
  min: number;
  max: number;
  free: number;
  maxPerOption: number;
  options: {
    id: string;
    name: string;
    priceCents: number;
    max: number | null;
  }[];
};
type Product = {
  id: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  salesMode?: 'single' | 'options';
  variants: { id: string; name: string; priceCents: number }[];
  groups: Group[];
};
type ConversionOrigin = {
  sourceKind: "manual_rule" | "co_purchase";
  ruleId?: string | null;
  placement: ConversionPlacement;
  acceptEventKey?: string;
};
type Line = {
  key: string;
  itemKind?: "simple" | "combo" | "pizza";
  pizza?: PizzaConfiguration;
  notes?: string;
  productId: string;
  name: string;
  variantId: string;
  variantName: string;
  selections: { optionId: string; quantity: number; name: string }[];
  combo?: { comboVersion: number; picks: ComboPickPayload[] };
  componentsSummary?: string[];
  quantity: number;
  price: number;
  valid: boolean;
  conversionOrigin?: ConversionOrigin;
};
type PendingReplace = {
  sourceLineKey: string;
  sourceName: string;
  sourceQuantity: number;
  rec: ConversionRecommendationItem;
};
type MenuData = {
  store: {
    name: string;
    businessName: string;
    slug?: string;
    publicSlug?: string | null;
    tenantSlug?: string;
    phone?: string | null;
    addressSummary?: string | null;
  };
  branding?: StoreBrandingPublic;
  presentation?: StorefrontPresentation;
  capabilities?: {
    combos?: boolean;
    showcases?: boolean;
    conversion?: boolean;
  };
  categories: { id: string; name: string; description?: string | null }[];
  products: Item[];
  combos?: ComboCardItem[];
  pizzas?: PizzaPublicDetail[];
  showcases?: ShowcaseSection[];
  nextOffset: number | null;
};

const money = (c: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    c / 100,
  );

const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api";

export default function Menu({
  tenantSlug,
  storeSlug,
  publicSlug = null,
  initialIdentity = null,
  initialMenu = null,
}: {
  tenantSlug: string;
  storeSlug: string;
  publicSlug?: string | null;
  initialIdentity?: StorePublicIdentityResponse | null;
  initialMenu?: MenuData | null;
}) {
  const path = `${base}/public/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
  const storage = `cart:${tenantSlug}:${storeSlug}`;
  const [data, setData] = useState<MenuData | null>(initialMenu);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!initialMenu);
  const [product, setProduct] = useState<Product | null>(null);
  const [comboModalProductId, setComboModalProductId] = useState<string | null>(null);
  const [pizzaEditor,setPizzaEditor]=useState<{detail:PizzaPublicDetail;line?:Line}|null>(null);
  const [pizzaReady,setPizzaReady]=useState(false);
  useEffect(()=>setPizzaReady(true),[]);
  const quotePizza=useCallback(async(selection:PizzaConfiguration):Promise<PizzaSnapshot & {compositionHash:string}>=>{
    if(!pizzaEditor)throw new Error('Selecione uma pizza.');
    return read(`${path}/pizzas/${pizzaEditor.detail.id}/price`,{method:'POST',body:JSON.stringify(selection)});
  },[path,pizzaEditor]);
  async function openPizza(id:string,line?:Line,rec?:ConversionRecommendationItem) {
    if(!line){setPendingRecOrigin(rec??null);if(!rec)setPendingReplace(null);}
    try { const detail=await read(`${path}/pizzas/${id}`);setPizzaEditor({detail,line}); }
    catch(err){setError(err instanceof Error?err.message:'Pizza indisponível.');}
  }
  const [postAddBanner, setPostAddBanner] = useState<{ productId: string; variantId?: string; cartLineKey?: string; key: number } | null>(null);
  const [pendingRecOrigin, setPendingRecOrigin] = useState<ConversionRecommendationItem | null>(null);
  const [pendingReplace, setPendingReplace] = useState<PendingReplace | null>(null);
  const [variant, setVariant] = useState("");
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [qty, setQty] = useState(1);
  const [quote, setQuote] = useState<number | null>(null);
  const [quotedKey, setQuotedKey] = useState("");
  const [quoteError, setQuoteError] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [cart, setCart] = useState<Line[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartNotice, setCartNotice] = useState("");
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [portalOpen, setPortalOpen] = useState(false);
  const [portalTab, setPortalTab] = useState<"orders" | "benefits" | "favorites" | "addresses" | "profile">("orders");
  const [consumerSession, setConsumerSession] = useState<ConsumerSession | null>(null);
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile | null>(null);
  useEffect(() => {
    let active = true;
    let revision = 0;
    setDeviceProfile(null);
    if (consumerSession) return;
    const sync = () => {
      const current = ++revision;
      void readDeviceProfile(tenantSlug, storeSlug).then(profile => {
        if (active && current === revision) setDeviceProfile(profile);
      }).catch(() => {
        if (active && current === revision) setDeviceProfile(null);
      });
    };
    sync();
    window.addEventListener("pedehub:device-profile-changed", sync);
    window.addEventListener("focus", sync);
    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel("pedehub_device_profile_v1");
      if (channel) channel.onmessage = event => {
        if (event.data?.tenant === tenantSlug && event.data?.store === storeSlug) sync();
      };
    } catch { /* Focus still refreshes the browser-local profile. */ }
    return () => {
      active = false;
      channel?.close();
      window.removeEventListener("pedehub:device-profile-changed", sync);
      window.removeEventListener("focus", sync);
    };
  }, [tenantSlug, storeSlug, consumerSession?.consumer.id]);

  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [preselectedCoupon, setPreselectedCoupon] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [dark, setDark] = useState(false);
  const [loadedStorage, setLoadedStorage] = useState("");
  const [fulfillmentMeta, setFulfillmentMeta] = useState<{
    deliveryEnabled?: boolean;
    pickupEnabled?: boolean;
    minOrderCents?: number;
    defaultPrepTimeMinutes?: number;
  } | null>(null);
  const [operatingState, setOperatingState] =
    useState<PublicStoreOperatingState | null>(null);
  const [operatingLoadState, setOperatingLoadState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const operatingSeq = useRef(0);
  const operatingAbortRef = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cartDialog = useRef<HTMLDialogElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const selectionKey = JSON.stringify([product?.id, variant, selected]);

  const read = useCallback(async (url: string, init?: RequestInit) => {
    const r = await fetch(url, {
      ...init,
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
    if (!r.ok)
      throw new Error(
        r.status === 404
          ? "Loja ou produto indisponível."
          : "Não foi possível atualizar. Tente novamente.",
      );
    return r.json();
  }, []);

  const load = useCallback(async () => {
    setLoading((prev) => (data ? prev : true));
    setError("");
    try {
      setData(await read(path));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro de conexão.");
    } finally {
      setLoading(false);
    }
  }, [path, read]);

  const handleOperatingUpdate = useCallback(
    (next: PublicStoreOperatingState) => {
      operatingAbortRef.current?.abort();
      operatingSeq.current += 1;
      setOperatingState(next);
      setOperatingLoadState("ready");
    },
    [],
  );

  const refreshOperatingState = useCallback(async () => {
    operatingAbortRef.current?.abort();
    const controller = new AbortController();
    operatingAbortRef.current = controller;
    const seq = ++operatingSeq.current;
    setOperatingLoadState((prev) => (prev === "ready" ? "ready" : "loading"));
    try {
      const res = await fetch(`${path}/checkout`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("unavailable");
      const json = (await res.json()) as {
        deliveryEnabled?: boolean;
        deliveryCheckoutMode?: string;
        pickupEnabled?: boolean;
        minOrderCents?: number;
        defaultPrepTimeMinutes?: number;
        operating?: PublicStoreOperatingState;
      };
      if (controller.signal.aborted || seq !== operatingSeq.current) return;
      setFulfillmentMeta({
        deliveryEnabled: json.deliveryEnabled && json.deliveryCheckoutMode !== "unavailable",
        pickupEnabled: json.pickupEnabled,
        minOrderCents: json.minOrderCents,
        defaultPrepTimeMinutes: json.defaultPrepTimeMinutes,
      });
      if (json.operating) {
        setOperatingState(json.operating);
        setOperatingLoadState("ready");
      } else {
        setOperatingState(null);
        setOperatingLoadState("error");
      }
    } catch (reason: any) {
      if (
        reason?.name === "AbortError" ||
        controller.signal.aborted ||
        seq !== operatingSeq.current
      ) {
        return;
      }
      setFulfillmentMeta(null);
      setOperatingState(null);
      setOperatingLoadState("error");
    }
  }, [path]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!data) return;
    trackConversionEvent(path, tenantSlug, storeSlug, {
      eventKey: `session-start:${tenantSlug}:${storeSlug}`,
      eventType: "session_start",
      placement: "menu",
      sourceKind: "direct",
    });
    for (const sc of data.showcases ?? []) {
      trackConversionEvent(path, tenantSlug, storeSlug, {
        eventKey: `showcase-view:${sc.id}`,
        eventType: "showcase_view",
        placement: "showcase",
        sourceKind: "showcase",
        showcaseId: sc.id,
      });
    }
  }, [data, path, tenantSlug, storeSlug]);

  useEffect(() => {
    const syncSession = () => {
      setConsumerSession(loadConsumerSession());
    };
    syncSession();
    const url = typeof window !== "undefined" ? new URL(window.location.href) : null;
    const hashParams = url ? new URLSearchParams(url.hash.replace(/^#/, "")) : null;
    const hasAuthCallback = Boolean(
      url?.searchParams.has("code") ||
        url?.searchParams.has("token_hash") ||
        hashParams?.has("access_token"),
    );
    if (!hasAuthCallback) {
      void hydrateConsumerSession();
    }
    const unsubCrossTab = subscribeConsumerCrossTabSync(() => {
      void hydrateConsumerSession();
    });
    window.addEventListener("pedehub:consumer-session-changed", syncSession);
    return () => {
      unsubCrossTab();
      window.removeEventListener("pedehub:consumer-session-changed", syncSession);
    };
  }, []);

  useEffect(() => {
    if (!consumerSession?.authenticated) {
      setFavoriteIds(new Set());
      setOnlyFavorites(false);
      return;
    }
    const prefix = `/customer-portal/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
    consumerApiFetch<{ items: { productId: string }[] }>(`${prefix}/favorites`)
      .then((res) => {
        setFavoriteIds(new Set((res.items ?? []).map((i) => i.productId)));
      })
      .catch(() => undefined);
  }, [consumerSession?.authenticated, tenantSlug, storeSlug]);

  useEffect(() => {
    void refreshOperatingState();
    const timer = window.setInterval(() => {
      void refreshOperatingState();
    }, 30000);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshOperatingState();
      }
    };
    const onFocus = () => {
      void refreshOperatingState();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshOperatingState]);

  useEffect(() => {
    try {
      const value = JSON.parse(localStorage.getItem(storage) || "[]");
      setCart(
        Array.isArray(value)
          ? value
              .filter(
                (x) =>
                  x &&
                  x.productId &&
                  x.variantId &&
                  (x.itemKind === "combo"
                    ? Boolean(x.combo && Number.isInteger(x.combo.comboVersion) && Array.isArray(x.combo.picks))
                    : Array.isArray(x.selections)) &&
                  Number.isInteger(x.quantity) &&
                  x.quantity > 0 &&
                  x.quantity <= 99,
              )
              .slice(0, 50)
          : [],
      );
    } catch {
      setCart([]);
    }
    setLoadedStorage(storage);
  }, [storage]);

  useEffect(() => {
    if (loadedStorage !== storage) return;
    try {
      localStorage.setItem(storage, JSON.stringify(cart));
    } catch {}
  }, [cart, storage, loadedStorage]);

  useEffect(() => {
    if (!dialog.current) return;
    if (product && !dialog.current.open) dialog.current.showModal();
    if (!product && dialog.current.open) dialog.current.close();
  }, [product]);

  useEffect(() => {
    if (!cartDialog.current) return;
    if (cartOpen && !cartDialog.current.open) cartDialog.current.showModal();
    if (!cartOpen && cartDialog.current.open) cartDialog.current.close();
  }, [cartOpen]);

  useEffect(() => {
    if (!product || !variant) return;
    const id = ++request.current;
    const key = JSON.stringify([product.id, variant, selected]);
    setQuoting(true);
    setQuoteError("");
    const timer = setTimeout(async () => {
      try {
        const result = await read(`${path}/products/${product.id}/price`, {
          method: "POST",
          body: JSON.stringify({
            variantId: variant,
            selections: Object.entries(selected)
              .filter(([, q]) => q > 0)
              .map(([optionId, quantity]) => ({ optionId, quantity })),
          }),
        });
        if (request.current === id) {
          setQuote(result.totalCents);
          setQuotedKey(key);
        }
      } catch {
        if (request.current === id) {
          setQuote(null);
          setQuoteError(
            "Complete as seleções obrigatórias dentro dos limites.",
          );
        }
      } finally {
        if (request.current === id) setQuoting(false);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [path, product, variant, selected, read]);

  async function openProduct(id: string, rec?: ConversionRecommendationItem, initialQty = 1) {
    if(rec?.productKind==='pizza'||data?.pizzas?.some((p)=>p.id===id)){await openPizza(id,undefined,rec);return;}
    setError("");
    setQuote(null);
    setQuotedKey("");
    setQuoteError("");
    try {
      const p: Product = await read(`${path}/products/${id}`);
      setProduct(p);
      setVariant((rec?.variantId && p.variants.some((v) => v.id === rec.variantId) ? rec.variantId : p.variants[0]?.id) || "");
      setSelected({});
      setQty(Math.max(1, Math.min(99, initialQty)));
      setPendingRecOrigin(rec ?? null);
      if (!rec) setPendingReplace(null);
      trackConversionEvent(path, tenantSlug, storeSlug, {
        eventKey: `pv:${id}:${Date.now()}`,
        eventType: "product_view",
        placement: "product_detail",
        sourceKind: "direct",
        productId: id,
        itemKind: "simple",
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Produto indisponível.");
    }
  }

  function openCombo(id: string, rec?: ConversionRecommendationItem) {
    setProduct(null);
    setPendingRecOrigin(rec ?? null);
    if (!rec) setPendingReplace(null);
    setComboModalProductId(id);
    trackConversionEvent(path, tenantSlug, storeSlug, {
      eventKey: `cv:${id}:${Date.now()}`,
      eventType: "product_view",
      placement: "product_detail",
      sourceKind: "direct",
      productId: id,
      itemKind: "combo",
    });
  }

  function openAnyProduct(id: string) {
    if ((data?.pizzas ?? []).some((p)=>p.id===id)) {
      void openPizza(id);
    } else if ((data?.combos ?? []).some((c) => c.id === id)) {
      openCombo(id);
    } else {
      void openProduct(id);
    }
  }

  async function toggleFavorite(productId: string) {
    if (!consumerSession?.authenticated) {
      setPortalTab("favorites");
      setPortalOpen(true);
      return;
    }
    const prefix = `/customer-portal/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
    const isFav = favoriteIds.has(productId);
    try {
      if (isFav) {
        await consumerApiFetch(`${prefix}/favorites/${productId}`, { method: "DELETE" });
        setFavoriteIds((prev) => {
          const next = new Set(prev);
          next.delete(productId);
          return next;
        });
      } else {
        await consumerApiFetch(`${prefix}/favorites/${productId}`, { method: "POST" });
        setFavoriteIds((prev) => new Set(prev).add(productId));
      }
    } catch {
      // Ignore transient error
    }
  }

  async function openCart() {
    setCartOpen(true);
    setCartBusy(true);
    setCart(
      await Promise.all(
        cart.map(async (line) => {
          try {
            if (line.itemKind === 'pizza' && line.pizza) {
              const result=await read(`${path}/pizzas/${line.productId}/price`,{method:'POST',body:JSON.stringify(line.pizza)});
              return {...line,price:result.unitTotalCents,valid:true};
            }
            if (line.itemKind === "combo" && line.combo) {
              const p = await read(`${path}/combos/${line.productId}/price`, {
                method: "POST",
                body: JSON.stringify({
                  comboVersion: line.combo.comboVersion,
                  picks: line.combo.picks,
                }),
              });
              return { ...line, price: p.unitTotalCents, valid: true };
            }
            const p = await read(`${path}/products/${line.productId}/price`, {
              method: "POST",
              body: JSON.stringify({
                variantId: line.variantId,
                selections: line.selections.map((s) => ({
                  optionId: s.optionId,
                  quantity: s.quantity,
                })),
              }),
            });
            return { ...line, price: p.totalCents, valid: true };
          } catch {
            return { ...line, valid: false };
          }
        }),
      ),
    );
    setCartBusy(false);
  }

  function emitRecommendationAccept(rec: ConversionRecommendationItem, itemKind: "simple" | "combo" | "pizza", variantId?: string): string {
    const acceptEventKey = `acc:${generatePseudonymousHex() ?? `${Date.now()}:${++acceptSequence}`}`;
    trackConversionEvent(path, tenantSlug, storeSlug, {
      eventKey: acceptEventKey,
      eventType: "recommendation_accept",
      placement: rec.placement,
      sourceKind: rec.sourceKind,
      ...(rec.ruleId ? { ruleId: rec.ruleId } : {}),
      productId: rec.productId,
      ...(variantId ? { variantId } : rec.variantId ? { variantId: rec.variantId } : {}),
      itemKind,
    });
    return acceptEventKey;
  }

  function add() {
    if (!product || quote === null || quotedKey !== selectionKey) return;
    const picked = product.variants.find((v) => v.id === variant);
    if (!picked) return;
    const optionMap = new Map(
      product.groups.flatMap((g) => g.options.map((o) => [o.id, o.name])),
    );
    const selections = Object.entries(selected)
      .filter(([, q]) => q > 0)
      .map(([optionId, quantity]) => ({
        optionId,
        quantity,
        name: optionMap.get(optionId) || "",
      }));
    const activeRec = pendingReplace?.rec ?? pendingRecOrigin;
    const acceptEventKey = activeRec ? emitRecommendationAccept(activeRec, "simple", variant) : undefined;
    const itemKey = JSON.stringify([product.id, variant, selections, acceptEventKey ?? null]);
    const conversionOrigin: ConversionOrigin | undefined = activeRec
      ? {
          sourceKind: activeRec.sourceKind,
          ...(activeRec.ruleId !== undefined ? { ruleId: activeRec.ruleId } : {}),
          placement: activeRec.placement,
          ...(acceptEventKey ? { acceptEventKey } : {}),
        }
      : undefined;

    if (pendingReplace) {
      const replaceSourceKey = pendingReplace.sourceLineKey;
      setCart((current) => {
        const withoutSource = current.filter((x) => x.key !== replaceSourceKey);
        const match = withoutSource.find((x) => x.key === itemKey);
        if (match) {
          return withoutSource.map((x) =>
            x.key === itemKey
              ? { ...x, quantity: Math.min(99, x.quantity + qty), price: quote, valid: true, ...(conversionOrigin ? { conversionOrigin } : {}) }
              : x,
          );
        }
        return [
          ...withoutSource,
          {
            key: itemKey,
            productId: product.id,
            name: product.name,
            variantId: variant,
            variantName: picked.name,
            selections,
            quantity: qty,
            price: quote,
            valid: true,
            ...(conversionOrigin ? { conversionOrigin } : {}),
          },
        ];
      });
      setCartNotice(`${pendingReplace.sourceName} substituído por ${product.name}.`);
      setPendingReplace(null);
      setPendingRecOrigin(null);
    } else {
      setCart((current) => {
        const match = current.find((x) => x.key === itemKey);
        if (match)
          return current.map((x) =>
            x.key === itemKey
              ? { ...x, quantity: Math.min(99, x.quantity + qty), price: quote, ...(conversionOrigin ? { conversionOrigin } : {}) }
              : x,
          );
        return [
          ...current,
          {
            key: itemKey,
            productId: product.id,
            name: product.name,
            variantId: variant,
            variantName: picked.name,
            selections,
            quantity: qty,
            price: quote,
            valid: true,
            ...(conversionOrigin ? { conversionOrigin } : {}),
          },
        ];
      });
      setPostAddBanner({ productId: product.id, variantId: variant, cartLineKey: itemKey, key: Date.now() });
      setCartNotice("");
      setPendingRecOrigin(null);
    }

    trackConversionEvent(path, tenantSlug, storeSlug, {
      eventKey: `add:${product.id}:${variant}:${Date.now()}`,
      eventType: "cart_add",
      placement: activeRec?.placement ?? "product_detail",
      sourceKind: activeRec?.sourceKind ?? "direct",
      ...(activeRec?.ruleId ? { ruleId: activeRec.ruleId } : {}),
      productId: product.id,
      variantId: variant,
      itemKind: "simple",
    });
    setProduct(null);
  }

  function addComboLine(comboLine: ComboCartLine) {
    const activeRec = pendingReplace?.rec ?? pendingRecOrigin;
    const acceptEventKey = activeRec ? emitRecommendationAccept(activeRec, "combo", comboLine.variantId) : undefined;
    const conversionOrigin: ConversionOrigin | undefined = activeRec
      ? {
          sourceKind: activeRec.sourceKind,
          ...(activeRec.ruleId !== undefined ? { ruleId: activeRec.ruleId } : {}),
          placement: activeRec.placement,
          ...(acceptEventKey ? { acceptEventKey } : {}),
        }
      : undefined;
    const enrichedLine: Line = {
      ...comboLine,
      key: conversionOrigin ? JSON.stringify([comboLine.key, acceptEventKey]) : comboLine.key,
      ...(conversionOrigin ? { conversionOrigin } : {}),
    };

    if (pendingReplace) {
      const replaceSourceKey = pendingReplace.sourceLineKey;
      setCart((current) => {
        const withoutSource = current.filter((x) => x.key !== replaceSourceKey);
        const match = withoutSource.find((x) => x.key === enrichedLine.key);
        if (match) {
          return withoutSource.map((x) =>
            x.key === enrichedLine.key
              ? {
                  ...x,
                  quantity: Math.min(50, x.quantity + enrichedLine.quantity),
                  price: enrichedLine.price,
                  valid: true,
                  ...(conversionOrigin ? { conversionOrigin } : {}),
                }
              : x,
          );
        }
        return [...withoutSource, enrichedLine];
      });
      setCartNotice(`${pendingReplace.sourceName} substituído por ${comboLine.name}.`);
      setPendingReplace(null);
      setPendingRecOrigin(null);
    } else {
      setCart((current) => {
        const match = current.find((x) => x.key === enrichedLine.key);
        if (match) {
          return current.map((x) =>
            x.key === enrichedLine.key
              ? {
                  ...x,
                  quantity: Math.min(50, x.quantity + enrichedLine.quantity),
                  price: enrichedLine.price,
                  valid: true,
                  ...(conversionOrigin ? { conversionOrigin } : {}),
                }
              : x,
          );
        }
        return [...current, enrichedLine];
      });
      setPostAddBanner({ productId: comboLine.productId, cartLineKey: enrichedLine.key, key: Date.now() });
      setCartNotice("");
      setPendingRecOrigin(null);
    }

    trackConversionEvent(path, tenantSlug, storeSlug, {
      eventKey: `add-combo:${comboLine.productId}:${Date.now()}`,
      eventType: "cart_add",
      placement: activeRec?.placement ?? "product_detail",
      sourceKind: activeRec?.sourceKind ?? "direct",
      ...(activeRec?.ruleId ? { ruleId: activeRec.ruleId } : {}),
      productId: comboLine.productId,
      variantId: comboLine.variantId,
      itemKind: "combo",
    });
    setComboModalProductId(null);
  }

  async function handleAcceptDirectAdd(rec: ConversionRecommendationItem) {
    try {
      const priced = await read(`${path}/products/${rec.productId}/price`, {
        method: "POST",
        body: JSON.stringify({ variantId: rec.variantId, selections: [] }),
      });
      const acceptEventKey = emitRecommendationAccept(rec, rec.productKind, rec.variantId);
      const itemKey = JSON.stringify([rec.productId, rec.variantId, [], acceptEventKey]);
      const conversionOrigin: ConversionOrigin = {
        sourceKind: rec.sourceKind,
        ...(rec.ruleId !== undefined ? { ruleId: rec.ruleId } : {}),
        placement: rec.placement,
        acceptEventKey,
      };
      setCart((current) => {
        const match = current.find((x) => x.key === itemKey);
        if (match) {
          return current.map((x) =>
            x.key === itemKey
              ? { ...x, quantity: Math.min(99, x.quantity + 1), price: priced.totalCents, conversionOrigin }
              : x,
          );
        }
        return [
          ...current,
          {
            key: itemKey,
            productId: rec.productId,
            name: rec.name,
            variantId: rec.variantId,
            variantName: rec.variantName,
            selections: [],
            quantity: 1,
            price: priced.totalCents,
            valid: true,
            conversionOrigin,
          },
        ];
      });
      trackConversionEvent(path, tenantSlug, storeSlug, {
        eventKey: `add-rec:${rec.productId}:${Date.now()}`,
        eventType: "cart_add",
        placement: rec.placement,
        sourceKind: rec.sourceKind,
        ...(rec.ruleId ? { ruleId: rec.ruleId } : {}),
        productId: rec.productId,
        variantId: rec.variantId,
        itemKind: rec.productKind,
      });
      setCartNotice(`${rec.name} adicionado ao carrinho.`);
    } catch {
      void openAnyProduct(rec.productId);
    }
  }

  async function handleAcceptReplace(rec: ConversionRecommendationItem, explicitSourceLineKey?: string) {
    // Caso 1: modal de detalhe de produto simples aberto (ainda não está no carrinho)
    if (product && !explicitSourceLineKey) {
      if(rec.productKind==='pizza'){setPendingReplace(null);setProduct(null);await openPizza(rec.productId,undefined,rec);return;}
      if (rec.productKind === "combo") {
        setPendingReplace(null);
        openCombo(rec.productId, rec);
        return;
      }
      try {
        const nextProd: Product = await read(`${path}/products/${rec.productId}`);
        const preservedSet = new Set(rec.modifierCompatibility.preservedOptionIds);
        const nextSelected: Record<string, number> = {};
        for (const g of nextProd.groups) {
          for (const o of g.options) {
            const q = selected[o.id] ?? 0;
            if (preservedSet.has(o.id) && q > 0) {
              nextSelected[o.id] = q;
            }
          }
        }
        const matchedVariant = nextProd.variants.find((v) => v.id === rec.variantId) ?? nextProd.variants[0];
        setProduct(nextProd);
        setVariant(matchedVariant?.id || "");
        setSelected(nextSelected);
        setPendingRecOrigin(rec);
        return;
      } catch {
        setError("Não foi possível carregar o item sugerido.");
        return;
      }
    }

    // Caso 2: substituição de linha existente no carrinho (post_add ou cart)
    const sourceLine =
      (explicitSourceLineKey ? cart.find((l) => l.key === explicitSourceLineKey) : undefined) ??
      cart.find((l) => l.itemKind !== "combo" && l.productId !== rec.productId);
    if (!sourceLine) return;

    const replacePayload: PendingReplace = {
      sourceLineKey: sourceLine.key,
      sourceName: sourceLine.name,
      sourceQuantity: sourceLine.quantity,
      rec,
    };
    if(rec.productKind==='pizza'){setCartOpen(false);setPendingReplace(replacePayload);await openPizza(rec.productId,undefined,rec);return;}

    if (rec.productKind === "combo") {
      setCartOpen(false);
      setPendingReplace(replacePayload);
      openCombo(rec.productId, rec);
      return;
    }

    const preservedSet = new Set(rec.modifierCompatibility.preservedOptionIds);
    const preservedSelections = sourceLine.selections.filter((s) => preservedSet.has(s.optionId) && s.quantity > 0);
    const preservedMap: Record<string, number> = {};
    for (const s of preservedSelections) {
      preservedMap[s.optionId] = s.quantity;
    }

    if (rec.requiresConfiguration) {
      try {
        const nextProd: Product = await read(`${path}/products/${rec.productId}`);
        const matchedVariant = nextProd.variants.find((v) => v.id === rec.variantId) ?? nextProd.variants[0];
        setCartOpen(false);
        setPendingReplace(replacePayload);
        setPendingRecOrigin(rec);
        setProduct(nextProd);
        setVariant(matchedVariant?.id || "");
        setSelected(preservedMap);
        setQty(sourceLine.quantity);
      } catch {
        setError("Não foi possível carregar o item sugerido.");
      }
      return;
    }

    try {
      const priced = await read(`${path}/products/${rec.productId}/price`, {
        method: "POST",
        body: JSON.stringify({
          variantId: rec.variantId,
          selections: preservedSelections.map((s) => ({ optionId: s.optionId, quantity: s.quantity })),
        }),
      });
      const acceptEventKey = emitRecommendationAccept(rec, "simple", rec.variantId);
      const targetKey = JSON.stringify([rec.productId, rec.variantId, preservedSelections, acceptEventKey]);
      const conversionOrigin: ConversionOrigin = {
        sourceKind: rec.sourceKind,
        ...(rec.ruleId !== undefined ? { ruleId: rec.ruleId } : {}),
        placement: rec.placement,
        acceptEventKey,
      };
      setCart((current) => {
        if (!current.some((x) => x.key === sourceLine.key)) return current;
        const withoutSource = current.filter((x) => x.key !== sourceLine.key);
        const existingTarget = withoutSource.find((x) => x.key === targetKey);
        if (existingTarget) {
          return withoutSource.map((x) =>
            x.key === targetKey
              ? {
                  ...x,
                  quantity: Math.min(99, x.quantity + sourceLine.quantity),
                  price: priced.totalCents,
                  valid: true,
                  conversionOrigin,
                }
              : x,
          );
        }
        return [
          ...withoutSource,
          {
            key: targetKey,
            productId: rec.productId,
            name: rec.name,
            variantId: rec.variantId,
            variantName: rec.variantName,
            selections: preservedSelections,
            quantity: sourceLine.quantity,
            price: priced.totalCents,
            valid: true,
            conversionOrigin,
          },
        ];
      });
      trackConversionEvent(path, tenantSlug, storeSlug, {
        eventKey: `add-rec:${rec.productId}:${Date.now()}`,
        eventType: "cart_add",
        placement: rec.placement,
        sourceKind: rec.sourceKind,
        ...(rec.ruleId ? { ruleId: rec.ruleId } : {}),
        productId: rec.productId,
        variantId: rec.variantId,
        itemKind: "simple",
      });
      setCartNotice(`${sourceLine.name} substituído por ${rec.name}.`);
    } catch {
      // Se cotação direta falhar, abre configurador preservando a linha original até confirmar
      try {
        const nextProd: Product = await read(`${path}/products/${rec.productId}`);
        const matchedVariant = nextProd.variants.find((v) => v.id === rec.variantId) ?? nextProd.variants[0];
        setCartOpen(false);
        setPendingReplace(replacePayload);
        setPendingRecOrigin(rec);
        setProduct(nextProd);
        setVariant(matchedVariant?.id || "");
        setSelected(preservedMap);
        setQty(sourceLine.quantity);
      } catch {
        setError("Não foi possível carregar o item sugerido.");
      }
    }
  }

  const handleRebuyToCart = (lines: RebuyCartLine[], notice: string) => {
    setCart(
      lines.map((l) => ({
        key: l.key,
        ...(l.itemKind === "combo" ? { itemKind: "combo" as const, combo: l.combo, componentsSummary: l.componentsSummary } : {}),
        ...(l.itemKind === 'pizza' ? {itemKind:'pizza' as const,pizza:l.pizza,notes:l.notes,componentsSummary:l.componentsSummary}:{}),
        productId: l.productId,
        name: l.name,
        variantId: l.variantId,
        variantName: l.variantName,
        selections: l.selections,
        quantity: l.quantity,
        price: l.price,
        valid: true,
      })),
    );
    setCartNotice(notice);
    setCartOpen(true);
  };

  const branding = data?.branding ?? initialIdentity?.branding ?? null;
  const storeMeta = data?.store ?? initialIdentity?.store ?? null;
  const presentation = resolveStorefrontPresentation(data?.presentation ?? initialIdentity?.presentation);
  const showCover = presentation.showCover && Boolean(branding?.coverUrl);
  // The live menu has the canonical slug (including an explicit null for legacy stores).
  // Fall back to the server identity / short route resolution only if an older API omits it.
  const sharePublicSlug = data?.store.publicSlug !== undefined
    ? data.store.publicSlug
    : initialIdentity?.store.publicSlug !== undefined
      ? initialIdentity.store.publicSlug
      : publicSlug;
  const displayName = branding?.displayName || storeMeta?.name || "Cardápio";
  const businessName = storeMeta?.businessName || "";
  const description = branding?.description?.trim() || "";
  const distinctBusinessName = businessName.trim().toLocaleLowerCase("pt-BR") !== displayName.trim().toLocaleLowerCase("pt-BR") ? businessName : "";

  const brandVars = useMemo(() => {
    if (dark) return undefined;
    return {
      "--brand-primary": branding?.primaryColor || DEFAULT_STORE_BRANDING_COLORS.primaryColor,
      "--brand-accent": branding?.accentColor || DEFAULT_STORE_BRANDING_COLORS.accentColor,
      "--brand-bg": branding?.backgroundColor || DEFAULT_STORE_BRANDING_COLORS.backgroundColor,
      "--brand-surface": branding?.surfaceColor || DEFAULT_STORE_BRANDING_COLORS.surfaceColor,
      "--brand-text": branding?.textColor || DEFAULT_STORE_BRANDING_COLORS.textColor,
    } as CSSProperties;
  }, [branding, dark]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredProducts = useMemo(() => {
    const list = data?.products ?? [];
    return list.filter((item) => {
      if (onlyFavorites && !favoriteIds.has(item.id)) return false;
      if (activeCategory !== "all" && item.categoryId !== activeCategory) return false;
      if (normalizedSearch) {
        const hay = `${item.name} ${item.description ?? ""}`.toLowerCase();
        if (!hay.includes(normalizedSearch)) return false;
      }
      return true;
    });
  }, [data?.products, onlyFavorites, favoriteIds, activeCategory, normalizedSearch]);

  const filteredCombos = useMemo(() => {
    const list = data?.combos ?? [];
    return list.filter((item) => {
      if (onlyFavorites && !favoriteIds.has(item.id)) return false;
      if (activeCategory !== "all" && item.categoryId !== activeCategory) return false;
      if (normalizedSearch) {
        const hay = `${item.name} ${item.description ?? ""}`.toLowerCase();
        if (!hay.includes(normalizedSearch)) return false;
      }
      return true;
    });
  }, [data?.combos, onlyFavorites, favoriteIds, activeCategory, normalizedSearch]);

  const visibleCategories = useMemo(() => {
    const cats = data?.categories ?? [];
    if (activeCategory === "all") return cats;
    return cats.filter((c) => c.id === activeCategory);
  }, [data?.categories, activeCategory]);
  const filteredPizzas=useMemo(()=>(data?.pizzas??[]).filter((p)=>(activeCategory==='all'||p.categoryId===activeCategory)&&(!normalizedSearch||`${p.name} ${p.description??''}`.toLowerCase().includes(normalizedSearch))&&(!onlyFavorites||favoriteIds.has(p.id))),[data?.pizzas,activeCategory,normalizedSearch,onlyFavorites,favoriteIds]);

  const total = cart
    .filter((x) => x.valid)
    .reduce((n, x) => n + x.price * x.quantity, 0);
  const count = cart.reduce((n, x) => n + x.quantity, 0);
  const operatingSummary = operatingState
    ? describeStoreOperatingState(operatingState)
    : null;
  const headerBadgeClass =
    operatingLoadState === "error"
      ? "operating-pill unknown"
      : operatingLoadState === "loading" && !operatingState
        ? "operating-pill loading"
        : `operating-pill ${operatingState?.status ?? "loading"}`;
  const headerBadgeLabel =
    operatingLoadState === "error"
      ? "Disponibilidade indisponível"
      : operatingLoadState === "loading" && !operatingState
        ? "Consultando disponibilidade"
        : (operatingSummary?.badgeLabel ?? "Consultando disponibilidade");

  return (
    <div className={dark ? "site dark" : "site"} style={brandVars}>
      <header className="top">
        <div className="brand">
          <span className="mark" aria-hidden="true">
            {branding?.logoUrl ? (
              <img src={branding.logoUrl} alt="" className="brand-logo-thumb" />
            ) : (
              displayName.slice(0, 2).toUpperCase()
            )}
          </span>
          <span className="brand-text">
            <h1>{displayName}</h1>
            {distinctBusinessName && <small>{distinctBusinessName}</small>}
          </span>
          <span
            className={headerBadgeClass}
            role="status"
            aria-live="polite"
            data-testid="storefront-operating-status"
          >
            <span className="status-dot" aria-hidden="true" />
            <span>{headerBadgeLabel}</span>
          </span>
        </div>
        <div className="top-actions">
          <button
            type="button"
            className="icon"
            onClick={() => setShareOpen(true)}
            aria-label="Compartilhar / QR Code"
            title="Compartilhar e QR Code"
          >
            ↗
          </button>
          <button
            type="button"
            className="icon"
            onClick={() => setDark(!dark)}
            aria-label="Alternar tema"
          >
            {dark ? "☀" : "☾"}
          </button>
          <button
            type="button"
            className="account-button"
            data-testid="storefront-portal-trigger"
            onClick={() => {
              setPortalTab("orders");
              setPortalOpen(true);
            }}
          >
            {consumerSession
              ? (consumerSession.consumer.fullName ?? consumerSession.consumer.phone ?? "Conta").split(" ")[0]
              : deviceProfile?.name.split(" ")[0] || "Entrar"}
          </button>
          <button type="button" className="cart-button" onClick={() => void openCart()}>
            Carrinho <span>{count}</span>
          </button>
        </div>
      </header>

      <main className="wrap">
        {(showCover || description || fulfillmentMeta || storeMeta?.addressSummary) && (
          <section className="store-intro" aria-label="Informações da loja">
            {showCover && (
              <StorefrontCover src={branding?.coverUrl ?? ""} className="store-intro-cover" testId="storefront-cover" />
            )}
            <div className="store-intro-content">
              <div className="store-intro-meta">
                {fulfillmentMeta?.deliveryEnabled && <span>Entrega · prazo conforme endereço</span>}
                {fulfillmentMeta?.pickupEnabled && <span>Retirada no balcão</span>}
                {typeof fulfillmentMeta?.defaultPrepTimeMinutes === "number" &&
                  Number.isFinite(fulfillmentMeta.defaultPrepTimeMinutes) &&
                  fulfillmentMeta.defaultPrepTimeMinutes > 0 && (
                    <span>Preparo: {fulfillmentMeta.defaultPrepTimeMinutes} min</span>
                  )}
                {typeof fulfillmentMeta?.minOrderCents === "number" &&
                  Number.isFinite(fulfillmentMeta.minOrderCents) &&
                  fulfillmentMeta.minOrderCents >= 0 && (
                    <span>{fulfillmentMeta.minOrderCents > 0 ? `Pedido mínimo: ${money(fulfillmentMeta.minOrderCents)}` : "Sem pedido mínimo"}</span>
                  )}
              </div>
              {(description || storeMeta?.addressSummary) && (
                <details className="store-intro-details">
                  <summary>Sobre a loja</summary>
                  {description && <p>{description}</p>}
                  {storeMeta?.addressSummary && <p>{storeMeta.addressSummary}</p>}
                </details>
              )}
            </div>
          </section>
        )}

        {operatingLoadState === "error" && (
          <div
            role="status"
            className="operating-banner unknown"
            data-testid="storefront-operating-banner"
          >
            <div>
              <strong>Disponibilidade indisponível</strong>
              <p>
                Não foi possível consultar se a loja está aceitando pedidos no
                momento.
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={() => void refreshOperatingState()}
            >
              Atualizar
            </button>
          </div>
        )}
        {operatingLoadState !== "error" &&
          operatingState &&
          operatingState.status !== "open" &&
          operatingSummary && (
            <div
              role="status"
              className={`operating-banner ${operatingState.status}`}
              data-testid="storefront-operating-banner"
            >
              <div>
                <strong>{operatingSummary.badgeLabel}</strong>
                <p>{operatingSummary.reasonText}</p>
              </div>
              <button
                type="button"
                className="secondary"
                onClick={() => void refreshOperatingState()}
              >
                Atualizar
              </button>
            </div>
          )}

        {loading && (
          <div className="skeleton-grid" aria-busy="true" aria-label="Carregando cardápio">
            {[1, 2, 3, 4].map((k) => (
              <div key={k} className="skeleton-card" />
            ))}
          </div>
        )}

        {error && (
          <div role="alert" className="state">
            {error}{" "}
            <button type="button" className="secondary" onClick={() => void load()}>
              Tentar novamente
            </button>
          </div>
        )}

        {data && (
          <>
            <div className="toolbar-sticky">
              <div className="search-box">
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar no cardápio..."
                  aria-label="Buscar produtos no cardápio"
                  data-testid="storefront-search-input"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => setSearchQuery("")}
                    aria-label="Limpar busca"
                  >
                    Limpar
                  </button>
                )}
              </div>

              <nav className="categories" aria-label="Categorias">
                <button
                  type="button"
                  className={activeCategory === "all" && !onlyFavorites ? "cat-pill active" : "cat-pill"}
                  onClick={() => {
                    setActiveCategory("all");
                    setOnlyFavorites(false);
                  }}
                >
                  Todos
                </button>
                {consumerSession && (
                  <button
                    type="button"
                    className={onlyFavorites ? "cat-pill active" : "cat-pill"}
                    onClick={() => setOnlyFavorites((v) => !v)}
                  >
                    Favoritos ({favoriteIds.size})
                  </button>
                )}
                {data.categories.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    className={activeCategory === c.id && !onlyFavorites ? "cat-pill active" : "cat-pill"}
                    onClick={() => {
                      setOnlyFavorites(false);
                      setActiveCategory(c.id);
                    }}
                  >
                    {c.name}
                  </button>
                ))}
              </nav>
            </div>

            {data.categories.length === 0 && (
              <p className="state">
                O cardápio ainda não tem produtos publicados.
              </p>
            )}

            {!normalizedSearch &&
              !onlyFavorites &&
              activeCategory === "all" &&
              (data.showcases ?? []).map((showcase) =>
                showcase.items.length > 0 ? (
                  <section key={showcase.id} className="showcase-section" aria-labelledby={`showcase-title-${showcase.id}`}>
                    <div className="showcase-head">
                      <h2 id={`showcase-title-${showcase.id}`}>{showcase.name}</h2>
                      {showcase.label && (
                        <span className={`label-pill tone-${showcase.label.tone}`}>{showcase.label.name}</span>
                      )}
                    </div>
                    <div className={`showcase-row showcase-layout-${presentation.showcaseLayout}`} role="group" aria-label={`Produtos de ${showcase.name}`} tabIndex={0}>
                      {showcase.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="showcase-card"
                          onClick={() =>
                            item.productKind === "combo" ? openCombo(item.id) : void openProduct(item.id)
                          }
                        >
                          {item.imageUrl ? (
                            <img src={item.imageUrl} alt="" loading="lazy" />
                          ) : (
                            <span className="placeholder" aria-hidden="true">
                              {displayName.slice(0, 1).toUpperCase()}
                            </span>
                          )}
                          <div className="showcase-card-copy">
                            <div className="label-row">
                              {item.productKind === "combo" && <span className="combo-pill">Combo</span>}
                              {(item.labels ?? []).slice(0, 2).map((lbl) => (
                                <span key={lbl.id} className={`label-pill tone-${lbl.tone}`}>
                                  {lbl.name}
                                </span>
                              ))}
                            </div>
                            <strong>{item.name}</strong>
                            <div className="price-row">
                              <b>{catalogPriceLabel(item.minPriceCents, item.priceFrom)}</b>
                              {item.savingsCents > 0 && item.originalPriceCents != null && (
                                <small className="price-original">{money(item.originalPriceCents)}</small>
                              )}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null,
              )}

            {data.categories.length > 0 && filteredProducts.length === 0 && filteredCombos.length === 0 && filteredPizzas.length===0 && (
              <div className="empty-filter-box">
                <p className="state">Nenhum produto encontrado para os filtros selecionados.</p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSearchQuery("");
                    setActiveCategory("all");
                    setOnlyFavorites(false);
                  }}
                >
                  Mostrar todo o cardápio
                </button>
              </div>
            )}

            {visibleCategories.map((c) => {
              const catProducts = filteredProducts.filter((p) => p.categoryId === c.id);
              const catCombos = filteredCombos.filter((cb) => cb.categoryId === c.id);
              const catPizzas=filteredPizzas.filter((p)=>p.categoryId===c.id);
              if (
                catProducts.length === 0 &&
                catCombos.length === 0 &&
                catPizzas.length===0 &&
                (normalizedSearch || onlyFavorites || activeCategory !== "all")
              ) {
                return null;
              }
              return (
                <section key={c.id} id={`category-${c.id}`} className="section">
                  <div className="section-head">
                    <h2>{c.name}</h2>
                    {c.description && <p className="hint">{c.description}</p>}
                  </div>
                  <div className="grid">
                    {[...catPizzas.map((pizza)=>({position:pizza.position, node:<article key={pizza.id} className="product-wrap pizza-card">
                      <button className="product" type="button" disabled={!pizzaReady} onClick={()=>void openPizza(pizza.id)}>
                        <span className="product-copy"><strong>{pizza.name}</strong><span className="product-desc">{pizza.description}</span><b>{catalogPriceLabel(pizza.minPriceCents,pizza.priceFrom??true)}</b></span>
                        {pizza.imageUrl?<img src={pizza.imageUrl} alt={pizza.name}/>:<span className="placeholder" aria-hidden="true">P</span>}
                      </button>
                      <button type="button" className={favoriteIds.has(pizza.id) ? "fav-btn active" : "fav-btn"} disabled={!pizzaReady} aria-pressed={favoriteIds.has(pizza.id)} aria-label={`${favoriteIds.has(pizza.id)?'Remover favorito':'Favoritar'} ${pizza.name}`} onClick={()=>void toggleFavorite(pizza.id)}>{favoriteIds.has(pizza.id)?'♥':'♡'}</button>
                    </article>})),
                    ...catCombos.map((cb) => {
                      const isFav = favoriteIds.has(cb.id);
                      return {position:cb.position,node:(
                        <div key={cb.id} className="product-wrap">
                          <button
                            type="button"
                            className="product"
                            onClick={() => openCombo(cb.id)}
                          >
                            <span className="product-copy">
                              <span className="label-row">
                                <span className="combo-pill">Combo</span>
                                {cb.savingsCents > 0 && (
                                  <span className="savings-pill">Economize {money(cb.savingsCents)}</span>
                                )}
                                {(cb.labels ?? []).slice(0, 2).map((lbl) => (
                                  <span key={lbl.id} className={`label-pill tone-${lbl.tone}`}>
                                    {lbl.name}
                                  </span>
                                ))}
                              </span>
                              <strong>{cb.name}</strong>
                              <span className="product-desc">{cb.description}</span>
                              <b>
                                {catalogPriceLabel(cb.minPriceCents, cb.priceFrom)}
                                {cb.savingsCents > 0 && cb.referenceCents > cb.minPriceCents ? (
                                  <small className="price-original"> {money(cb.referenceCents)}</small>
                                ) : null}
                              </b>
                            </span>
                            {cb.imageUrl ? (
                              <img src={cb.imageUrl} alt={cb.name} loading="lazy" />
                            ) : (
                              <span className="placeholder" aria-hidden="true">
                                {displayName.slice(0, 1).toUpperCase()}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className={isFav ? "fav-btn active" : "fav-btn"}
                            aria-label={isFav ? `Remover ${cb.name} dos favoritos` : `Favoritar ${cb.name}`}
                            aria-pressed={isFav}
                            onClick={() => void toggleFavorite(cb.id)}
                          >
                            {isFav ? "♥" : "♡"}
                          </button>
                        </div>
                      )};
                    }),
                    ...catProducts.map((p) => {
                      const isFav = favoriteIds.has(p.id);
                      return {position:p.position,node:(
                        <div key={p.id} className={p.available ? "product-wrap" : "product-wrap unavailable"}>
                          <button
                            type="button"
                            className="product"
                            disabled={!p.available}
                            onClick={() => void openProduct(p.id)}
                          >
                            <span className="product-copy">
                              {p.labels && p.labels.length > 0 && (
                                <span className="label-row">
                                  {p.labels.slice(0, 2).map((lbl) => (
                                    <span key={lbl.id} className={`label-pill tone-${lbl.tone}`}>
                                      {lbl.name}
                                    </span>
                                  ))}
                                </span>
                              )}
                              <strong>{p.name}</strong>
                              <span className="product-desc">{p.description}</span>
                              <b>
                                {p.available && p.minPriceCents !== null
                                  ? catalogPriceLabel(p.minPriceCents, p.priceFrom)
                                  : "Indisponível nesta loja"}
                              </b>
                            </span>
                            {p.imageUrl ? (
                              <img src={p.imageUrl} alt={p.name} loading="lazy" />
                            ) : (
                              <span className="placeholder" aria-hidden="true">
                                {displayName.slice(0, 1).toUpperCase()}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className={isFav ? "fav-btn active" : "fav-btn"}
                            aria-label={isFav ? `Remover ${p.name} dos favoritos` : `Favoritar ${p.name}`}
                            aria-pressed={isFav}
                            onClick={() => void toggleFavorite(p.id)}
                          >
                            {isFav ? "♥" : "♡"}
                          </button>
                        </div>
                      )};
                    })].sort((a,b)=>(a.position??Number.MAX_SAFE_INTEGER)-(b.position??Number.MAX_SAFE_INTEGER)).map(entry=>entry.node)}
                  </div>
                  {!data.products.some((p) => p.categoryId === c.id) &&
                    !(data.pizzas??[]).some((p)=>p.categoryId===c.id) &&
                    !(data.combos ?? []).some((cb) => cb.categoryId === c.id) && (
                      <p className="empty">Nenhum produto nesta página.</p>
                    )}
                </section>
              );
            })}

            {data.nextOffset !== null && (
              <button
                type="button"
                className="more"
                onClick={async () => {
                  try {
                    const next: MenuData = await read(
                      `${path}?offset=${data.nextOffset}`,
                    );
                    setData({
                      ...data,
                      products: [...data.products, ...next.products],
                      nextOffset: next.nextOffset,
                    });
                  } catch {
                    setError("Não foi possível carregar mais produtos.");
                  }
                }}
              >
                Ver mais produtos
              </button>
            )}
          </>
        )}
      </main>

      {count > 0 && (
        <button type="button" className="floating" onClick={() => void openCart()}>
          Ver carrinho · {count} {count === 1 ? "item" : "itens"}{" "}
          <strong>
            {cart.some((x) => !x.valid) ? "Revisar valores" : money(total)}
          </strong>
        </button>
      )}

      <nav className="mobile-bottom-nav" aria-label="Navegação rápida">
        <button
          type="button"
          onClick={() => {
            setOnlyFavorites(false);
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        >
          <span>Cardápio</span>
        </button>
        <button
          type="button"
          onClick={() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
          }}
        >
          <span>Buscar</span>
        </button>
        <button type="button" onClick={() => void openCart()}>
          <span>Sacola ({count})</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setPortalTab("orders");
            setPortalOpen(true);
          }}
        >
          <span>{consumerSession || deviceProfile ? "Minha conta" : "Entrar"}</span>
        </button>
      </nav>

      <dialog ref={dialog} onClose={() => { setProduct(null); setPendingReplace(null); setPendingRecOrigin(null); }} className="sheet">
        <div className="sheet-inner">
          {product && (
            <>
              <div className="sheet-head">
                <div>
                  <small>PERSONALIZE SEU PEDIDO</small>
                  <h2>{product.name}</h2>
                </div>
                <button
                  type="button"
                  className="icon"
                  onClick={() => { setProduct(null); setPendingReplace(null); setPendingRecOrigin(null); }}
                  aria-label="Fechar"
                >
                  ✕
                </button>
              </div>
              {pendingReplace && (
                <p className="rec-warn" role="status">
                  Substituindo: {pendingReplace.sourceName}. Se fechar sem confirmar, o item original permanece no carrinho.
                </p>
              )}
              {product.imageUrl && (
                <div className="detail-image-wrap">
                  <img className="detail-image" src={product.imageUrl} alt={product.name} />
                </div>
              )}
              {product.description && <p className="detail-description">{product.description}</p>}
              <fieldset hidden={product.salesMode === 'single'}>
                <legend>Escolha o tamanho ou opção</legend>
                {product.variants.map((v) => (
                  <label className="choice" key={v.id}>
                    <span>
                      <input
                        type="radio"
                        name="variant"
                        checked={variant === v.id}
                        onChange={() => setVariant(v.id)}
                      />{" "}
                      {v.name}
                    </span>
                    <strong>{money(v.priceCents)}</strong>
                  </label>
                ))}
              </fieldset>
              {product.groups.map((g) => (
                <fieldset key={g.id}>
                  <legend>{g.name}</legend>
                  <p className="hint">
                    {g.min ? `Escolha pelo menos ${g.min}. ` : "Opcional. "}
                    Escolha até {g.max}.
                    {g.free > 0
                      ? ` ${g.free} unidade(s) grátis, aplicadas às opções de menor preço.`
                      : ""}
                  </p>
                  {g.options.map((o) => (
                    <div className="choice" key={o.id}>
                      <span>
                        {o.name}
                        <small>
                          {" "}
                          {o.priceCents
                            ? `+ ${money(o.priceCents)}`
                            : "Incluso"}
                        </small>
                      </span>
                      <div className="step">
                        <button
                          type="button"
                          aria-label={`Diminuir ${o.name}`}
                          onClick={() =>
                            setSelected((s) => ({
                              ...s,
                              [o.id]: Math.max(0, (s[o.id] || 0) - 1),
                            }))
                          }
                        >
                          −
                        </button>
                        <span>{selected[o.id] || 0}</span>
                        <button
                          type="button"
                          aria-label={`Aumentar ${o.name}`}
                          disabled={
                            (selected[o.id] || 0) >=
                              Math.min(
                                g.maxPerOption,
                                o.max ?? g.maxPerOption,
                              ) ||
                            g.options.reduce(
                              (n, x) => n + (selected[x.id] || 0),
                              0,
                            ) >= g.max
                          }
                          onClick={() =>
                            setSelected((s) => ({
                              ...s,
                              [o.id]: (s[o.id] || 0) + 1,
                            }))
                          }
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </fieldset>
              ))}
              {quoteError && (
                <p role="status" className="hint">
                  {quoteError}
                </p>
              )}
              <ConversionRecommendations
                path={path}
                tenantSlug={tenantSlug}
                storeSlug={storeSlug}
                placement="product_detail"
                productId={product.id}
                variantId={variant || undefined}
                selectedModifierOptionIds={Object.entries(selected)
                  .filter(([, q]) => q > 0)
                  .map(([id]) => id)}
                cartItems={cart.map((c) => ({
                  productId: c.productId,
                  variantId: c.variantId,
                  quantity: c.quantity,
                  itemKind: c.itemKind ?? "simple",
                }))}
                cartSubtotalCents={total}
                onOpenProduct={(pid, rec) => void openProduct(pid, rec)}
                onOpenCombo={(pid, rec) => openCombo(pid, rec)}
                onAcceptDirectAdd={handleAcceptDirectAdd}
                onAcceptReplace={handleAcceptReplace}
              />
              <div className="sheet-footer">
                <div className="step">
                  <button
                    type="button"
                    aria-label="Diminuir quantidade"
                    onClick={() => setQty((n) => Math.max(1, n - 1))}
                  >
                    −
                  </button>
                  <span>{qty}</span>
                  <button
                    type="button"
                    aria-label="Aumentar quantidade"
                    onClick={() => setQty((n) => Math.min(99, n + 1))}
                  >
                    +
                  </button>
                </div>
                <button
                  type="button"
                  className="primary"
                  disabled={
                    quote === null || quoting || quotedKey !== selectionKey
                  }
                  onClick={add}
                >
                  {quoting
                    ? "Calculando..."
                    : `Adicionar${quote !== null ? ` · ${money(quote * qty)}` : ""}`}
                </button>
              </div>
            </>
          )}
        </div>
      </dialog>

      <dialog
        ref={cartDialog}
        onClose={() => setCartOpen(false)}
        className="sheet"
      >
        <div className="sheet-inner">
          <div className="sheet-head">
            <div>
              <small>SEU PEDIDO</small>
              <h2>Seu carrinho</h2>
            </div>
            <button
              type="button"
              className="icon"
              onClick={() => setCartOpen(false)}
              aria-label="Fechar carrinho"
            >
              ✕
            </button>
          </div>
          {cartNotice && (
            <p role="status" className="state ok">
              {cartNotice}
            </p>
          )}
          {cartBusy && <p>Atualizando preços e disponibilidade...</p>}
          {!cart.length && (
            <p>Seu carrinho está vazio. Escolha algo no cardápio.</p>
          )}
          {cart.map((line) => (
            <div className="cart-line" key={line.key}>
              <div>
                <strong>{line.name}</strong>
                {line.itemKind === 'pizza' && (
                  <button
                    type="button"
                    className="cart-edit-pizza-btn"
                    onClick={() => void openPizza(line.productId, line)}
                  >
                    Editar pizza
                  </button>
                )}
                <p>
                  {line.variantName}
                  {line.selections
                    .map((s) => ` · ${s.quantity}× ${s.name}`)
                    .join("")}
                </p>
                {line.componentsSummary && line.componentsSummary.length > 0 && (
                  <small className="combo-cart-summary">{line.componentsSummary.join(" · ")}</small>
                )}
                <b>
                  {line.valid
                    ? money(line.price)
                    : "Produto indisponível ou seleção alterada"}
                </b>
              </div>
              <div className="step">
                <button
                  type="button"
                  aria-label={`Diminuir ${line.name}`}
                  disabled={cartBusy}
                  onClick={() =>
                    setCart((c) =>
                      c.map((x) =>
                        x.key === line.key
                          ? { ...x, quantity: Math.max(1, x.quantity - 1) }
                          : x,
                      ),
                    )
                  }
                >
                  −
                </button>
                <span>{line.quantity}</span>
                <button
                  type="button"
                  aria-label={`Aumentar ${line.name}`}
                  disabled={cartBusy}
                  onClick={() =>
                    setCart((c) =>
                      c.map((x) =>
                        x.key === line.key
                          ? { ...x, quantity: Math.min(99, x.quantity + 1) }
                          : x,
                      ),
                    )
                  }
                >
                  +
                </button>
              </div>
              <button
                type="button"
                className="link"
                disabled={cartBusy}
                onClick={() => {
                  trackConversionEvent(path, tenantSlug, storeSlug, {
                    eventKey: `rm:${line.productId}:${Date.now()}`,
                    eventType: "cart_remove",
                    placement: "cart",
                    sourceKind: "direct",
                    productId: line.productId,
                    variantId: line.variantId,
                    itemKind: line.itemKind ?? "simple",
                  });
                  setCart((c) => c.filter((x) => x.key !== line.key));
                }}
              >
                Remover
              </button>
            </div>
          ))}
          {!!cart.length && (
            <>
              <ConversionRecommendations
                path={path}
                tenantSlug={tenantSlug}
                storeSlug={storeSlug}
                placement="cart"
                cartItems={cart.map((c) => ({
                  productId: c.productId,
                  variantId: c.variantId,
                  quantity: c.quantity,
                  itemKind: c.itemKind ?? "simple",
                }))}
                cartSubtotalCents={total}
                couponCode={preselectedCoupon || undefined}
                onOpenProduct={(pid, rec) => {
                  setCartOpen(false);
                  void openProduct(pid, rec);
                }}
                onOpenCombo={(pid, rec) => {
                  setCartOpen(false);
                  openCombo(pid, rec);
                }}
                onAcceptDirectAdd={handleAcceptDirectAdd}
                onAcceptReplace={(rec) => void handleAcceptReplace(rec, cart.find((c) => c.itemKind !== "combo" && c.productId !== rec.productId)?.key)}
              />
              <div className="subtotal">
                <span>Subtotal dos itens disponíveis</span>
                <strong>{money(total)}</strong>
              </div>
              <button
                type="button"
                className="primary full"
                disabled={cartBusy || cart.some((item) => !item.valid)}
                onClick={() => {
                  setCartOpen(false);
                  setCheckoutOpen(true);
                }}
              >
                Finalizar pedido
              </button>
              <button type="button" className="link" disabled={cartBusy} onClick={() => setCart([])}>
                Limpar carrinho
              </button>
            </>
          )}
          <button type="button" className="link" onClick={() => setCartOpen(false)}>
            Continuar escolhendo
          </button>
        </div>
      </dialog>

      <CheckoutPanel
        storePhone={data?.store.phone}
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        path={path}
        tenantSlug={tenantSlug}
        storeSlug={storeSlug}
        cart={cart}
        subtotal={total}
        onConfirmed={() => setCart([])}
        onOperatingUpdate={handleOperatingUpdate}
        consumerSession={consumerSession}
        deviceProfile={consumerSession ? null : deviceProfile}
        preselectedCoupon={preselectedCoupon}
        conversionSupported={Boolean(data?.capabilities?.conversion)}
        onOpenPortal={() => {
          setCheckoutOpen(false);
          setPortalTab("orders");
          setPortalOpen(true);
        }}
      />

      <ShareQrModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        storeName={displayName}
        tenantSlug={tenantSlug}
        storeSlug={storeSlug}
        publicSlug={sharePublicSlug}
      />

      <ConsumerPortalDrawer
        open={portalOpen}
        onClose={() => setPortalOpen(false)}
        tenantSlug={tenantSlug}
        storeSlug={storeSlug}
        storeName={displayName}
        initialTab={portalTab}
        session={consumerSession}
        deviceProfile={consumerSession ? null : deviceProfile}
        onDeviceForgotten={() => setDeviceProfile(null)}
        onSessionChange={setConsumerSession}
        onRequestOpen={(targetTab) => {
          if (targetTab) setPortalTab(targetTab);
          setPortalOpen(true);
        }}
        onRebuyToCart={handleRebuyToCart}
        onOpenProduct={(pid) => openAnyProduct(pid)}
        onApplyCouponFromPortal={(code) => {
          setPreselectedCoupon(code);
          if (cart.length > 0) setCheckoutOpen(true);
        }}
        onFavoritesChanged={(ids) => setFavoriteIds(new Set(ids))}
      />

      {pizzaEditor&&<PizzaConfiguratorDialog detail={pizzaEditor.detail} initial={pizzaEditor.line?.pizza} initialQuantity={pizzaEditor.line?.quantity??pendingReplace?.sourceQuantity??1} initialNotes={pizzaEditor.line?.notes} isEditing={Boolean(pizzaEditor.line)} replaceNotice={pendingReplace?`Substituindo: ${pendingReplace.sourceName}. Se fechar sem confirmar, o item original permanece no carrinho.`:null} quote={quotePizza} onClose={()=>{setPizzaEditor(null);setPendingReplace(null);setPendingRecOrigin(null);}} onConfirm={(pizza,priced,quantity,notes)=>{
        const rec=pendingReplace?.rec??pendingRecOrigin;
        const acceptEventKey=rec?emitRecommendationAccept(rec,'pizza',priced.variantId):undefined;
        const conversionOrigin:ConversionOrigin|undefined=rec?{sourceKind:rec.sourceKind,ruleId:rec.ruleId,placement:rec.placement,acceptEventKey}:pizzaEditor.line?.conversionOrigin;
        const line:Line={key:JSON.stringify(['pizza',pizzaEditor.detail.id,priced.compositionHash,notes]),itemKind:'pizza',pizza,notes,
          productId:pizzaEditor.detail.id,name:pizzaEditor.detail.name,variantId:priced.variantId,variantName:priced.sizeName,
          selections:[],componentsSummary:pizzaCompositionLines(priced),quantity,price:priced.unitTotalCents,valid:true,conversionOrigin};
        setCart((current)=>{const remaining=current.filter((x)=>x.key!==pizzaEditor.line?.key&&x.key!==pendingReplace?.sourceLineKey);const same=remaining.find((x)=>x.key===line.key);return same?remaining.map((x)=>x.key===line.key?{...line,quantity:Math.min(50,x.quantity+quantity)}:x):[...remaining,line];});
        trackConversionEvent(path,tenantSlug,storeSlug,{eventKey:`add-pizza:${Date.now()}`,eventType:'cart_add',placement:rec?.placement??'product_detail',sourceKind:rec?.sourceKind??'direct',productId:line.productId,variantId:line.variantId,itemKind:'pizza'});
        setPostAddBanner({productId:line.productId,cartLineKey:line.key,key:Date.now()});setPizzaEditor(null);setPendingReplace(null);setPendingRecOrigin(null);
      }}/>}
      <ComboConfiguratorModal
        open={comboModalProductId !== null}
        productId={comboModalProductId}
        path={path}
        initialQuantity={pendingReplace?.sourceQuantity ?? 1}
        replaceNotice={
          pendingReplace
            ? `Substituindo: ${pendingReplace.sourceName}. Se fechar sem confirmar, o item original permanece no carrinho.`
            : null
        }
        onClose={() => {
          setComboModalProductId(null);
          setPendingReplace(null);
          setPendingRecOrigin(null);
        }}
        onAddToCart={addComboLine}
      />

      {postAddBanner && !product && !comboModalProductId && !checkoutOpen && !cartOpen && (
        <aside className="post-add-banner" role="region" aria-label="Sugestões após adicionar">
          <div className="post-add-head">
            <strong>Adicionado ao carrinho!</strong>
            <button type="button" className="icon" aria-label="Fechar sugestões" onClick={() => setPostAddBanner(null)}>
              ✕
            </button>
          </div>
          <ConversionRecommendations
            path={path}
            tenantSlug={tenantSlug}
            storeSlug={storeSlug}
            placement="post_add"
            productId={postAddBanner.productId}
            variantId={postAddBanner.variantId}
            cartItems={cart.map((c) => ({
              productId: c.productId,
              variantId: c.variantId,
              quantity: c.quantity,
              itemKind: c.itemKind ?? "simple",
            }))}
            cartSubtotalCents={total}
            onOpenProduct={(pid, rec) => {
              setPostAddBanner(null);
              void openProduct(pid, rec);
            }}
            onOpenCombo={(pid, rec) => {
              setPostAddBanner(null);
              openCombo(pid, rec);
            }}
            onAcceptDirectAdd={async (rec) => {
              await handleAcceptDirectAdd(rec);
              setPostAddBanner(null);
            }}
            onAcceptReplace={async (rec) => {
              const srcKey = postAddBanner.cartLineKey;
              setPostAddBanner(null);
              await handleAcceptReplace(rec, srcKey);
            }}
          />
        </aside>
      )}
    </div>
  );
}

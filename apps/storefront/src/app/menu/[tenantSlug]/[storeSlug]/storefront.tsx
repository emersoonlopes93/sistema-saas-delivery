"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  DEFAULT_STORE_BRANDING_COLORS,
  type StoreBrandingPublic,
  type StorePublicIdentityResponse,
} from "@saas/contracts";
import { CheckoutPanel } from "./checkout-panel";
import {
  describeStoreOperatingState,
  type PublicStoreOperatingState,
} from "./operating-status";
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

type Item = {
  id: string;
  name: string;
  description: string | null;
  categoryId: string;
  available: boolean;
  minPriceCents: number | null;
  imageUrl: string | null;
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
  variants: { id: string; name: string; priceCents: number }[];
  groups: Group[];
};
type Line = {
  key: string;
  productId: string;
  name: string;
  variantId: string;
  variantName: string;
  selections: { optionId: string; quantity: number; name: string }[];
  quantity: number;
  price: number;
  valid: boolean;
};
type MenuData = {
  store: {
    name: string;
    businessName: string;
    slug?: string;
    tenantSlug?: string;
    phone?: string | null;
    addressSummary?: string | null;
  };
  branding?: StoreBrandingPublic;
  categories: { id: string; name: string; description?: string | null }[];
  products: Item[];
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
  initialIdentity = null,
  initialMenu = null,
}: {
  tenantSlug: string;
  storeSlug: string;
  initialIdentity?: StorePublicIdentityResponse | null;
  initialMenu?: MenuData | null;
}) {
  const path = `${base}/public/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
  const storage = `cart:${tenantSlug}:${storeSlug}`;
  const [data, setData] = useState<MenuData | null>(initialMenu);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!initialMenu);
  const [product, setProduct] = useState<Product | null>(null);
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
        pickupEnabled?: boolean;
        operating?: PublicStoreOperatingState;
      };
      if (controller.signal.aborted || seq !== operatingSeq.current) return;
      setFulfillmentMeta({
        deliveryEnabled: json.deliveryEnabled,
        pickupEnabled: json.pickupEnabled,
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
      setOperatingState(null);
      setOperatingLoadState("error");
    }
  }, [path]);

  useEffect(() => {
    void load();
  }, [load]);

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
                  Array.isArray(x.selections) &&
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

  async function openProduct(id: string) {
    setError("");
    setQuote(null);
    setQuotedKey("");
    setQuoteError("");
    try {
      const p: Product = await read(`${path}/products/${id}`);
      setProduct(p);
      setVariant(p.variants[0]?.id || "");
      setSelected({});
      setQty(1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Produto indisponível.");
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
    const itemKey = JSON.stringify([product.id, variant, selections]);
    setCart((current) => {
      const match = current.find((x) => x.key === itemKey);
      if (match)
        return current.map((x) =>
          x.key === itemKey
            ? { ...x, quantity: Math.min(99, x.quantity + qty), price: quote }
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
        },
      ];
    });
    setCartNotice("");
    setProduct(null);
  }

  const handleRebuyToCart = (lines: RebuyCartLine[], notice: string) => {
    setCart(
      lines.map((l) => ({
        key: l.key,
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
  const displayName = branding?.displayName || storeMeta?.name || "Cardápio";
  const businessName = storeMeta?.businessName || "";
  const description = branding?.description || "Escolha seus favoritos e personalize cada detalhe do seu pedido.";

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

  const visibleCategories = useMemo(() => {
    const cats = data?.categories ?? [];
    if (activeCategory === "all") return cats;
    return cats.filter((c) => c.id === activeCategory);
  }, [data?.categories, activeCategory]);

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
            <strong>{displayName}</strong>
            <small>{businessName || "Cardápio digital"}</small>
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
            aria-label="Compartilhar cardápio e QR Code"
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
            {consumerSession ? consumerSession.consumer.fullName.split(" ")[0] : "Entrar"}
          </button>
          <button type="button" className="cart-button" onClick={() => void openCart()}>
            Carrinho <span>{count}</span>
          </button>
        </div>
      </header>

      <main className="wrap">
        <section className="hero-store">
          <div
            className="hero-cover"
            style={
              branding?.coverUrl
                ? { backgroundImage: `url(${branding.coverUrl})` }
                : undefined
            }
          >
            <div className="hero-cover-scrim" />
          </div>
          <div className="hero-body">
            <div className="hero-logo-box">
              {branding?.logoUrl ? (
                <img src={branding.logoUrl} alt={`Logo ${displayName}`} />
              ) : (
                <span>{displayName.slice(0, 2).toUpperCase()}</span>
              )}
            </div>
            <div className="hero-copy">
              <div className="hero-title-row">
                <h1>{displayName}</h1>
                {operatingSummary && (
                  <span className="hero-hours-chip">{operatingSummary.badgeLabel}</span>
                )}
              </div>
              <p className="hero-desc">{description}</p>
              <div className="hero-meta-pills">
                {fulfillmentMeta?.deliveryEnabled !== false && (
                  <span className="meta-pill">Entrega disponível</span>
                )}
                {fulfillmentMeta?.pickupEnabled !== false && (
                  <span className="meta-pill">Retirada no balcão</span>
                )}
                {storeMeta?.addressSummary && (
                  <span className="meta-pill">{storeMeta.addressSummary}</span>
                )}
                <button
                  type="button"
                  className="meta-pill meta-pill-btn"
                  onClick={() => setShareOpen(true)}
                >
                  Compartilhar / QR Code
                </button>
              </div>
            </div>
          </div>
        </section>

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

            {data.categories.length > 0 && filteredProducts.length === 0 && (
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
              if (catProducts.length === 0 && (normalizedSearch || onlyFavorites || activeCategory !== "all")) {
                return null;
              }
              return (
                <section key={c.id} id={`category-${c.id}`} className="section">
                  <div className="section-head">
                    <h2>{c.name}</h2>
                    {c.description && <p className="hint">{c.description}</p>}
                  </div>
                  <div className="grid">
                    {catProducts.map((p) => {
                      const isFav = favoriteIds.has(p.id);
                      return (
                        <div key={p.id} className={p.available ? "product-wrap" : "product-wrap unavailable"}>
                          <button
                            type="button"
                            className="product"
                            disabled={!p.available}
                            onClick={() => void openProduct(p.id)}
                          >
                            <span className="product-copy">
                              <strong>{p.name}</strong>
                              <span className="product-desc">{p.description}</span>
                              <b>
                                {p.available && p.minPriceCents !== null
                                  ? `A partir de ${money(p.minPriceCents)}`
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
                      );
                    })}
                  </div>
                  {!data.products.some((p) => p.categoryId === c.id) && (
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
          <span>{consumerSession ? "Portal" : "Entrar"}</span>
        </button>
      </nav>

      <dialog ref={dialog} onClose={() => setProduct(null)} className="sheet">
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
                  onClick={() => setProduct(null)}
                  aria-label="Fechar"
                >
                  ✕
                </button>
              </div>
              {product.imageUrl && (
                <div className="detail-image-wrap">
                  <img className="detail-image" src={product.imageUrl} alt={product.name} />
                </div>
              )}
              {product.description && <p className="detail-description">{product.description}</p>}
              <fieldset>
                <legend>Escolha o tamanho</legend>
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
                <p>
                  {line.variantName}
                  {line.selections
                    .map((s) => ` · ${s.quantity}× ${s.name}`)
                    .join("")}
                </p>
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
                onClick={() =>
                  setCart((c) => c.filter((x) => x.key !== line.key))
                }
              >
                Remover
              </button>
            </div>
          ))}
          {!!cart.length && (
            <>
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
        preselectedCoupon={preselectedCoupon}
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
      />

      <ConsumerPortalDrawer
        open={portalOpen}
        onClose={() => setPortalOpen(false)}
        tenantSlug={tenantSlug}
        storeSlug={storeSlug}
        storeName={displayName}
        initialTab={portalTab}
        session={consumerSession}
        onSessionChange={setConsumerSession}
        onRequestOpen={(targetTab) => {
          if (targetTab) setPortalTab(targetTab);
          setPortalOpen(true);
        }}
        onRebuyToCart={handleRebuyToCart}
        onOpenProduct={(pid) => void openProduct(pid)}
        onApplyCouponFromPortal={(code) => {
          setPreselectedCoupon(code);
          if (cart.length > 0) setCheckoutOpen(true);
        }}
        onFavoritesChanged={(ids) => setFavoriteIds(new Set(ids))}
      />
    </div>
  );
}

"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckoutPanel } from "./checkout-panel";
import {
  describeStoreOperatingState,
  type PublicStoreOperatingState,
} from "./operating-status";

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
  store: { name: string; businessName: string };
  categories: { id: string; name: string }[];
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
}: {
  tenantSlug: string;
  storeSlug: string;
}) {
  const path = `${base}/public/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
  const storage = `cart:${tenantSlug}:${storeSlug}`;
  const [data, setData] = useState<MenuData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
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
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [loadedStorage, setLoadedStorage] = useState("");
  const [operatingState, setOperatingState] =
    useState<PublicStoreOperatingState | null>(null);
  const [operatingLoadState, setOperatingLoadState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const operatingSeq = useRef(0);
  const operatingAbortRef = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cartDialog = useRef<HTMLDialogElement>(null);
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
    setLoading(true);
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
        operating?: PublicStoreOperatingState;
      };
      if (controller.signal.aborted || seq !== operatingSeq.current) return;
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
                  typeof x.productId === "string" &&
                  typeof x.variantId === "string" &&
                  Array.isArray(x.selections) &&
                  Number.isInteger(x.quantity) &&
                  x.quantity > 0 &&
                  x.quantity <= 99,
              )
              .slice(0, 50)
              .map((x) => ({ ...x, valid: false }))
          : [],
      );
    } catch {
      setCart([]);
    }
    setLoadedStorage(storage);
  }, [storage]);
  useEffect(() => {
    if (loadedStorage === storage)
      localStorage.setItem(storage, JSON.stringify(cart));
  }, [cart, loadedStorage, storage]);
  useEffect(() => {
    if (product && !dialog.current?.open) dialog.current?.showModal();
    if (!product && dialog.current?.open) dialog.current.close();
  }, [product]);
  useEffect(() => {
    if (cartOpen && !cartDialog.current?.open) cartDialog.current?.showModal();
    if (!cartOpen && cartDialog.current?.open) cartDialog.current.close();
  }, [cartOpen]);
  useEffect(() => {
    if (!product || !variant) return;
    const sequence = ++request.current;
    setQuote(null);
    setQuoting(true);
    const choices = Object.entries(selected)
      .filter(([, q]) => q > 0)
      .map(([optionId, quantity]) => ({ optionId, quantity }));
    const timer = setTimeout(() => {
      void read(`${path}/products/${product.id}/price`, {
        method: "POST",
        body: JSON.stringify({ variantId: variant, selections: choices }),
      })
        .then((v) => {
          if (sequence === request.current) {
            setQuote(v.totalCents);
            setQuotedKey(selectionKey);
            setQuoteError("");
          }
        })
        .catch(() => {
          if (sequence === request.current) {
            setQuote(null);
            setQuoteError(
              "Confira as escolhas obrigatórias e os limites de cada grupo.",
            );
          }
        })
        .finally(() => {
          if (sequence === request.current) setQuoting(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [product, variant, selected, path, read, selectionKey]);
  async function openProduct(id: string) {
    setError("");
    try {
      const p: Product = await read(`${path}/products/${id}`);
      setSelected({});
      setVariant(p.variants[0]?.id || "");
      setQty(1);
      setQuote(null);
      setProduct(p);
    } catch {
      setError("Este produto não está disponível. Atualize o cardápio.");
    }
  }
  function add() {
    if (!product || quote === null || quoting || quotedKey !== selectionKey)
      return;
    const selections = product.groups.flatMap((g) =>
      g.options
        .filter((o) => (selected[o.id] || 0) > 0)
        .map((o) => ({
          optionId: o.id,
          quantity: selected[o.id]!,
          name: o.name,
        })),
    );
    const v = product.variants.find((x) => x.id === variant);
    if (!v) return;
    setCart((c) => [
      ...c,
      {
        key: crypto.randomUUID(),
        productId: product.id,
        name: product.name,
        variantId: variant,
        variantName: v.name,
        selections,
        quantity: qty,
        price: quote,
        valid: true,
      },
    ]);
    setProduct(null);
  }
  async function openCart() {
    setCartOpen(true);
    setCartBusy(true);
    const updated = await Promise.all(
      cart.map(async (line) => {
        try {
          const v = await read(`${path}/products/${line.productId}/price`, {
            method: "POST",
            body: JSON.stringify({
              variantId: line.variantId,
              selections: line.selections.map(({ optionId, quantity }) => ({
                optionId,
                quantity,
              })),
            }),
          });
          return { ...line, price: v.totalCents, valid: true };
        } catch {
          return { ...line, valid: false };
        }
      }),
    );
    setCart(updated);
    setCartBusy(false);
  }
  const count = cart.reduce((n, x) => n + x.quantity, 0);
  const total = cart
    .filter((x) => x.valid)
    .reduce((n, x) => n + x.price * x.quantity, 0);
  const operatingSummary = operatingState
    ? describeStoreOperatingState(operatingState)
    : null;
  const headerBadgeClass =
    operatingLoadState === "error"
      ? "store-status-pill unknown"
      : operatingLoadState === "loading" && !operatingState
        ? "store-status-pill loading"
        : operatingState?.status === "open"
          ? "store-status-pill open"
          : operatingState?.status === "paused"
            ? "store-status-pill paused"
            : "store-status-pill closed";
  const headerBadgeLabel =
    operatingLoadState === "error"
      ? "Disponibilidade indisponível"
      : operatingLoadState === "loading" && !operatingState
        ? "Consultando disponibilidade"
        : (operatingSummary?.badgeLabel ?? "Consultando disponibilidade");
  return (
    <div className={dark ? "site dark" : "site"}>
      <header className="top">
        <div className="brand">
          <span className="mark">✳</span>
          <span>
            <strong>{data?.store.businessName || "Cardápio"}</strong>
            <small>{data?.store.name || "Sua escolha, do seu jeito"}</small>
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
            className="icon"
            onClick={() => setDark(!dark)}
            aria-label="Alternar tema"
          >
            {dark ? "☀" : "☾"}
          </button>
          <button className="cart-button" onClick={() => void openCart()}>
            Carrinho <span>{count}</span>
          </button>
        </div>
      </header>
      <main className="wrap">
        <section className="hero">
          <p>FEITO PARA VOCÊ</p>
          <h1>O que vamos saborear hoje?</h1>
          <span>Escolha seus favoritos e personalize cada detalhe.</span>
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
        {loading && <p className="state">Preparando o cardápio...</p>}
        {error && (
          <div role="alert" className="state">
            {error}{" "}
            <button onClick={() => void load()}>Tentar novamente</button>
          </div>
        )}
        {data && (
          <>
            <nav className="categories" aria-label="Categorias">
              {data.categories.map((c) => (
                <a key={c.id} href={`#category-${c.id}`}>
                  {c.name}
                </a>
              ))}
            </nav>
            {data.categories.length === 0 && (
              <p className="state">
                O cardápio ainda não tem produtos publicados.
              </p>
            )}
            {data.categories.map((c) => (
              <section key={c.id} id={`category-${c.id}`} className="section">
                <h2>{c.name}</h2>
                <div className="grid">
                  {data.products
                    .filter((p) => p.categoryId === c.id)
                    .map((p) => (
                      <button
                        key={p.id}
                        className="product"
                        disabled={!p.available}
                        onClick={() => void openProduct(p.id)}
                      >
                        <span className="product-copy">
                          <strong>{p.name}</strong>
                          <span>{p.description}</span>
                          <b>
                            {p.available && p.minPriceCents !== null
                              ? `A partir de ${money(p.minPriceCents)}`
                              : "Indisponível nesta loja"}
                          </b>
                        </span>
                        {p.imageUrl ? (
                          <img src={p.imageUrl} alt="" loading="lazy" />
                        ) : (
                          <span className="placeholder">✳</span>
                        )}
                      </button>
                    ))}
                </div>
                {!data.products.some((p) => p.categoryId === c.id) && (
                  <p className="empty">Nenhum produto nesta página.</p>
                )}
              </section>
            ))}
            {data.nextOffset !== null && (
              <button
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
        <button className="floating" onClick={() => void openCart()}>
          Ver carrinho · {count} {count === 1 ? "item" : "itens"}{" "}
          <strong>
            {cart.some((x) => !x.valid) ? "Revisar valores" : money(total)}
          </strong>
        </button>
      )}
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
                  className="icon"
                  onClick={() => setProduct(null)}
                  aria-label="Fechar"
                >
                  ✕
                </button>
              </div>
              {product.imageUrl && (
                <img className="detail-image" src={product.imageUrl} alt="" />
              )}
              <p>{product.description}</p>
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
                    aria-label="Diminuir quantidade"
                    onClick={() => setQty((n) => Math.max(1, n - 1))}
                  >
                    −
                  </button>
                  <span>{qty}</span>
                  <button
                    aria-label="Aumentar quantidade"
                    onClick={() => setQty((n) => Math.min(99, n + 1))}
                  >
                    +
                  </button>
                </div>
                <button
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
              className="icon"
              onClick={() => setCartOpen(false)}
              aria-label="Fechar carrinho"
            >
              ✕
            </button>
          </div>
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
                className="primary full"
                disabled={cartBusy || cart.some((item) => !item.valid)}
                onClick={() => {
                  setCartOpen(false);
                  setCheckoutOpen(true);
                }}
              >
                Finalizar pedido
              </button>
              <button className="link" disabled={cartBusy} onClick={() => setCart([])}>Limpar carrinho</button>
            </>
          )}
          <button className="link" onClick={() => setCartOpen(false)}>
            Continuar escolhendo
          </button>
        </div>
      </dialog>
      <CheckoutPanel
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        path={path}
        cart={cart}
        subtotal={total}
        onConfirmed={() => setCart([])}
        onOperatingUpdate={handleOperatingUpdate}
      />
    </div>
  );
}

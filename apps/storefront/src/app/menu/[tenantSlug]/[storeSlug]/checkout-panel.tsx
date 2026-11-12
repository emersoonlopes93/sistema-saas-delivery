"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type Line = {
  productId: string;
  name: string;
  variantId: string;
  variantName: string;
  selections: { optionId: string; quantity: number; name: string }[];
  quantity: number;
  price: number;
  valid: boolean;
};
type Config = {
  deliveryEnabled: boolean;
  pickupEnabled: boolean;
  payments: { cash: boolean; card: boolean; pix: boolean };
  zones: { id: string; name: string; fee_cents: number }[];
};
const money = (c: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    c / 100,
  );

export function CheckoutPanel({
  open,
  onClose,
  path,
  cart,
  subtotal,
  onConfirmed,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  cart: Line[];
  subtotal: number;
  onConfirmed: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmed, setConfirmed] = useState<any>(null);
  const [fulfillment, setFulfillment] = useState<"delivery" | "pickup">(
    "pickup",
  );
  const [payment, setPayment] = useState<"cash" | "card" | "pix">("cash");
  const [zone, setZone] = useState("");
  const [geoQuote, setGeoQuote] = useState<any>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteNotice, setQuoteNotice] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const key = useRef("");
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setError("");
    setConfirmed(null);
    setGeoQuote(null);
    setQuoteNotice("");
    key.current = crypto.randomUUID();
    fetch(`${path}/checkout`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then((value: Config) => {
        setConfig(value);
        setFulfillment(value.pickupEnabled ? "pickup" : "delivery");
        setPayment(
          value.payments.cash ? "cash" : value.payments.card ? "card" : "pix",
        );
      })
      .catch(() =>
        setError(
          "Não foi possível carregar as opções de atendimento. Tente novamente.",
        ),
      );
  }, [open, path]);
  const isGeoQuoteFlow = Boolean(config && config.zones.length === 0);
  const selectedZone = config?.zones.find((item) => item.id === zone);
  const activeGeoQuote =
    geoQuote && geoQuote.covered === true && geoQuote.decision === "allowed"
      ? geoQuote
      : null;
  const deliveryFee =
    fulfillment === "delivery"
      ? isGeoQuoteFlow
        ? (activeGeoQuote?.feeCents ?? 0)
        : (selectedZone?.fee_cents ?? 0)
      : 0;
  const total = subtotal + deliveryFee;

  async function requestDeliveryQuote() {
    const form = formRef.current;
    if (!form || quoting) return;
    const values = new FormData(form);
    const address = {
      zipCode: String(values.get("zipCode") || "").trim(),
      street: String(values.get("street") || "").trim(),
      number: String(values.get("number") || "").trim(),
      neighborhood: String(values.get("neighborhood") || "").trim(),
      city: String(values.get("city") || "").trim(),
      complement: String(values.get("complement") || "").trim() || undefined,
      reference: String(values.get("reference") || "").trim() || undefined,
    };
    setQuoting(true);
    setError("");
    setQuoteNotice("");
    setGeoQuote(null);
    try {
      const response = await fetch(`${path}/delivery-quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw Error(
          data?.message ||
            "Não foi possível validar o endereço para entrega.",
        );
      }
      setGeoQuote(data);
      if (data.decision === "excluded") {
        setQuoteNotice(
          "Este endereço está em uma área com restrição de entrega.",
        );
      } else if (data.decision === "outside" || !data.covered) {
        setQuoteNotice(
          "Endereço fora da área de cobertura de entrega desta loja.",
        );
      } else {
        setQuoteNotice(
          `Área atendida: ${data.areaName} · Frete: ${money(data.feeCents)}`,
        );
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Não foi possível consultar a cobertura de entrega.",
      );
    } finally {
      setQuoting(false);
    }
  }

  async function submit(form: HTMLFormElement) {
    if (!config || saving) return;
    setSaving(true);
    setError("");
    const values = new FormData(form);
    const payload: any = {
      idempotencyKey: key.current,
      expectedSubtotalCents: subtotal,
      customer: {
        name: String(values.get("name") || "").trim(),
        phone: String(values.get("phone") || "").trim(),
      },
      fulfillmentType: fulfillment,
      paymentMethod: payment,
      notes: String(values.get("notes") || "").trim() || undefined,
      items: cart.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        quantity: line.quantity,
        selections: line.selections.map((item) => ({
          optionId: item.optionId,
          quantity: item.quantity,
        })),
      })),
    };
    if (payment === "cash" && values.get("changeForCents"))
      payload.changeForCents = Number(values.get("changeForCents"));
    if (fulfillment === "delivery") {
      if (isGeoQuoteFlow) {
        if (!activeGeoQuote) {
          setSaving(false);
          setError("Confirme o endereço e calcule o frete antes de finalizar.");
          return;
        }
        payload.deliveryQuoteId = activeGeoQuote.quoteId;
        payload.expectedDeliveryFeeCents = activeGeoQuote.feeCents;
      } else {
        payload.deliveryZoneId = zone;
      }
      payload.deliveryAddress = {
        zipCode: String(values.get("zipCode") || "").trim(),
        street: String(values.get("street") || "").trim(),
        number: String(values.get("number") || "").trim(),
        neighborhood: String(values.get("neighborhood") || "").trim(),
        city: String(values.get("city") || "").trim(),
        complement: String(values.get("complement") || "").trim() || undefined,
        reference: String(values.get("reference") || "").trim() || undefined,
      };
    }
    try {
      const response = await fetch(`${path}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 409 && isGeoQuoteFlow) {
          setGeoQuote(null);
          setQuoteNotice("");
          key.current = crypto.randomUUID();
        }
        throw Error(
          data?.message ||
            "Não foi possível confirmar o pedido. Revise os dados e tente novamente.",
        );
      }
      setConfirmed(data);
      onConfirmed();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Não foi possível confirmar o pedido. Tente novamente.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <dialog ref={dialog} onClose={onClose} className="sheet checkout-sheet">
      <form
        ref={formRef}
        className="sheet-inner checkout-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(event.currentTarget);
        }}
      >
        <div className="sheet-head">
          <div>
            <small>FINALIZAR PEDIDO</small>
            <h2>{confirmed ? "Pedido enviado" : "Revise e confirme"}</h2>
          </div>
          <button
            type="button"
            className="icon"
            onClick={onClose}
            aria-label="Fechar checkout"
          >
            ×
          </button>
        </div>
        {confirmed ? (
          <section className="confirmation">
            <p className="confirmation-mark">✓</p>
            <h3>Seu pedido foi enviado para a loja.</h3>
            <p>
              Pedido #{confirmed.orderNumber} · {money(confirmed.totalCents)}
            </p>
            <p className="hint">
              Status: aguardando confirmação da loja. Pagamento: pendente.
            </p>
            <Link className="primary full" href={`/order/${confirmed.publicToken}`}>Acompanhar pedido</Link>
            <button type="button" className="link" onClick={onClose}>Voltar ao cardápio</button>
          </section>
        ) : (
          <>
            {error && (
              <p role="alert" className="state">
                {error}
              </p>
            )}
            {!config ? (
              <p className="state">Preparando checkout...</p>
            ) : (
              <div className="checkout-grid">
                <section>
                  <h3>1. Seus dados</h3>
                  <label>
                    Nome
                    <input
                      name="name"
                      required
                      minLength={2}
                      maxLength={160}
                      placeholder="Como podemos te chamar?"
                    />
                  </label>
                  <label>
                    Telefone
                    <input
                      name="phone"
                      required
                      minLength={8}
                      maxLength={30}
                      inputMode="tel"
                      placeholder="(00) 00000-0000"
                    />
                  </label>
                  <h3>2. Como receber?</h3>
                  <div className="choice-row">
                    {config.pickupEnabled && (
                      <label>
                        <input
                          type="radio"
                          checked={fulfillment === "pickup"}
                          onChange={() => setFulfillment("pickup")}
                        />{" "}
                        Retirar na loja
                      </label>
                    )}
                    {config.deliveryEnabled && (
                      <label>
                        <input
                          type="radio"
                          checked={fulfillment === "delivery"}
                          onChange={() => setFulfillment("delivery")}
                        />{" "}
                        Entrega
                      </label>
                    )}
                  </div>
                  {fulfillment === "delivery" && (
                    <>
                      {!isGeoQuoteFlow && (
                        <label>
                          Região atendida
                          <select
                            value={zone}
                            onChange={(event) => setZone(event.target.value)}
                            required
                          >
                            <option value="">Selecione a região</option>
                            {config.zones.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name} · {money(item.fee_cents)}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <div
                        className="address-grid"
                        onChange={() => {
                          if (isGeoQuoteFlow && geoQuote) {
                            setGeoQuote(null);
                            setQuoteNotice("");
                            key.current = crypto.randomUUID();
                          }
                        }}
                      >
                        <label>
                          CEP
                          <input name="zipCode" required />
                        </label>
                        <label>
                          Número
                          <input name="number" required />
                        </label>
                        <label className="wide">
                          Rua
                          <input name="street" required />
                        </label>
                        <label>
                          Bairro
                          <input name="neighborhood" required />
                        </label>
                        <label>
                          Cidade
                          <input name="city" required />
                        </label>
                        <label>
                          Complemento
                          <input name="complement" />
                        </label>
                        <label>
                          Referência
                          <input name="reference" />
                        </label>
                      </div>
                      {isGeoQuoteFlow && (
                        <div className="quote-box">
                          <button
                            type="button"
                            className="secondary full"
                            disabled={quoting}
                            onClick={() => void requestDeliveryQuote()}
                          >
                            {quoting
                              ? "Consultando cobertura..."
                              : "Calcular cobertura e frete"}
                          </button>
                          {quoteNotice && (
                            <p
                              data-testid="delivery-quote-notice"
                              className="hint"
                            >
                              {quoteNotice}
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  <h3>3. Pagamento</h3>
                  <div className="choice-row">
                    {config.payments.cash && (
                      <label>
                        <input
                          type="radio"
                          checked={payment === "cash"}
                          onChange={() => setPayment("cash")}
                        />{" "}
                        Dinheiro
                      </label>
                    )}
                    {config.payments.card && (
                      <label>
                        <input
                          type="radio"
                          checked={payment === "card"}
                          onChange={() => setPayment("card")}
                        />{" "}
                        Cartão no recebimento
                      </label>
                    )}
                    {config.payments.pix && (
                      <label>
                        <input
                          type="radio"
                          checked={payment === "pix"}
                          onChange={() => setPayment("pix")}
                        />{" "}
                        Pix no recebimento
                      </label>
                    )}
                  </div>
                  {payment === "cash" && (
                    <label>
                      Troco para (em centavos, opcional)
                      <input
                        name="changeForCents"
                        inputMode="numeric"
                        placeholder="Ex.: 5000"
                      />
                    </label>
                  )}
                  <label>
                    Observações
                    <textarea
                      name="notes"
                      maxLength={1000}
                      placeholder="Alguma observação para a loja?"
                    />
                  </label>
                </section>
                <aside className="checkout-summary">
                  <h3>4. Revisão do pedido</h3>
                  {cart.map((line) => (
                    <div
                      className="review-line"
                      key={`${line.productId}-${line.variantId}-${line.name}`}
                    >
                      <span>
                        {line.quantity}× {line.name}
                        <small>
                          {line.variantName}
                          {line.selections
                            .map((item) => ` · ${item.quantity}× ${item.name}`)
                            .join("")}
                        </small>
                      </span>
                      <b>{money(line.price * line.quantity)}</b>
                    </div>
                  ))}
                  <div className="review-line">
                    <span>Subtotal</span>
                    <b>{money(subtotal)}</b>
                  </div>
                  {fulfillment === "delivery" && (
                    <div className="review-line">
                      <span>Taxa de entrega</span>
                      <b>
                        {isGeoQuoteFlow
                          ? activeGeoQuote
                            ? money(deliveryFee)
                            : "Calcule o frete"
                          : selectedZone
                            ? money(deliveryFee)
                            : "Selecione a região"}
                      </b>
                    </div>
                  )}
                  <div className="review-total">
                    <span>Total</span>
                    <strong>{money(total)}</strong>
                  </div>
                  <button
                    className="primary full"
                    disabled={
                      saving ||
                      (fulfillment === "delivery" &&
                        (isGeoQuoteFlow ? !activeGeoQuote : !zone))
                    }
                  >
                    {saving ? "Confirmando..." : "Confirmar pedido"}
                  </button>
                </aside>
              </div>
            )}
          </>
        )}
      </form>
    </dialog>
  );
}

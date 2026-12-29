"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ConfirmedOrderWhatsapp } from "@/lib/confirmed-order-whatsapp";
import Script from "next/script";
import { DeliveryLocationPicker, type Point } from "./delivery-location-picker";
import {
  evaluateStorefrontCheckoutAvailability,
  type PublicStoreOperatingState,
} from "./operating-status";
import {
  consumerApiFetch,
  consumerPhoneAuthAvailable,
  saveConsumerSession,
  type ConsumerSession,
} from "@/lib/consumer-session";
import { saveDeviceProfile, forgetDeviceProfile, type DeviceProfile } from "@/lib/device-profile";
import { PhoneOtpAuthBox } from "@/components/phone-otp-auth-box";
import { flushConversionTelemetry, getCheckoutConversionContext, trackConversionEvent, type CheckoutAcceptedItemInput } from "@/lib/conversion-telemetry";
import { parseBrlReaisToCents } from "@saas/utils";

type Line = {
  itemKind?: "simple" | "combo" | "pizza";
  pizza?: import('@saas/contracts').PizzaSelection;
  notes?: string;
  productId: string;
  name: string;
  variantId: string;
  variantName: string;
  selections: { optionId: string; quantity: number; name: string }[];
  combo?: { comboVersion: number; picks: { groupId: string; itemId: string; selections: { optionId: string; quantity: number }[] }[] };
  quantity: number;
  price: number;
  valid: boolean;
  conversionOrigin?: {
    sourceKind: "manual_rule" | "co_purchase";
    ruleId?: string | null;
    placement: "product_detail" | "post_add" | "cart";
    acceptEventKey?: string;
  };
};
type Config = {
  deliveryEnabled: boolean;
  pickupEnabled: boolean;
  payments: { cash: boolean; card: boolean; pix: boolean };
  onlinePixEnabled?: boolean;
  whatsappUpdatesAvailable?: boolean;
  minOrderCents?: number;
  defaultPrepTimeMinutes?: number;
  zones: { id: string; name: string; fee_cents: number }[];
  deliveryCheckoutMode?: "zone" | "geographic" | "unavailable";
  deliveryUnavailableReason?: "geographic_not_enabled" | "no_delivery_regions" | "invalid_mode";
  operating?: PublicStoreOperatingState;
};
type AddressSuggestion = {
  suggestionId: string;
  label: string;
  zipCode: string | null;
  street: string | null;
  number: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  resultType: string;
  confidence: number;
  precision: string;
  isConfirmableBuildingLevel: boolean;
};

const deliveryAddressFields = ["zipCode", "street", "number", "neighborhood", "city", "state", "complement", "reference"] as const;
const deliveryAddressKey = (values: FormData) => JSON.stringify(deliveryAddressFields.map(name => {
  const value = String(values.get(name) || "").trim();
  return name === "zipCode" ? value.replace(/\D/g, "") : value.toLocaleLowerCase("pt-BR").replace(/\s+/g, " ");
}));

const money = (c: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    c / 100,
  );

export function CheckoutPanel({
  open,
  onClose,
  path,
  tenantSlug,
  storeSlug,
  cart,
  subtotal,
  onConfirmed,
  onOperatingUpdate,
  consumerSession,
  deviceProfile,
  preselectedCoupon,
  onOpenPortal,
  conversionSupported = false,
  storePhone,
}: {
  storePhone?: string | null;
  open: boolean;
  onClose: () => void;
  path: string;
  tenantSlug?: string;
  storeSlug?: string;
  cart: Line[];
  subtotal: number;
  onConfirmed: () => void;
  onOperatingUpdate?: (operating: PublicStoreOperatingState) => void;
  consumerSession?: ConsumerSession | null;
  deviceProfile?: DeviceProfile | null;
  preselectedCoupon?: string;
  onOpenPortal?: () => void;
  conversionSupported?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [availabilityStatus, setAvailabilityStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [refreshingAvailability, setRefreshingAvailability] = useState(false);
  const configSeqRef = useRef(0);
  const configAbortRef = useRef<AbortController | null>(null);
  const onOperatingUpdateRef = useRef(onOperatingUpdate);
  onOperatingUpdateRef.current = onOperatingUpdate;
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [whatsappConsent, setWhatsappConsent] = useState(false);
  const [confirmed, setConfirmed] = useState<any>(null);
  const [rememberDevice, setRememberDevice] = useState(true);
  const [deviceSaved, setDeviceSaved] = useState(false);
  const [deviceForgetFailed, setDeviceForgetFailed] = useState(false);
  const [pixCharge, setPixCharge] = useState<{
    chargeId: string;
    status: string;
    amountCents: number;
    qrCodePayload: string | null;
    qrCodeBase64: string | null;
    expiresAt: string | null;
  } | null>(null);
  const [pixCopied, setPixCopied] = useState(false);
  const [pixPayerEmail, setPixPayerEmail] = useState("");
  const [phoneAuthAvailable, setPhoneAuthAvailable] = useState(false);
  const [guestClaimLinked, setGuestClaimLinked] = useState(false);
  const [guestClaimError, setGuestClaimError] = useState("");
  const [confirmedPhone, setConfirmedPhone] = useState("");
  const [confirmedName, setConfirmedName] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void consumerPhoneAuthAvailable(tenantSlug, storeSlug).then((available) => {
      if (!cancelled) setPhoneAuthAvailable(available);
    });
    return () => {
      cancelled = true;
    };
  }, [open, tenantSlug, storeSlug]);
  const [generatingPix, setGeneratingPix] = useState(false);
  const [pixError, setPixError] = useState<{ message: string; retryable: boolean } | null>(null);
  const pixRequestInFlight = useRef(false);
  const [fulfillment, setFulfillment] = useState<"delivery" | "pickup">(
    "pickup",
  );
  const [payment, setPayment] = useState<"cash" | "card" | "pix">("cash");
  const [changeInput, setChangeInput] = useState("");
  const [zone, setZone] = useState("");
  const [geoQuote, setGeoQuote] = useState<any>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteNotice, setQuoteNotice] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [searchingAddress, setSearchingAddress] = useState(false);
  const [selectedSuggestion, setSelectedSuggestion] =
    useState<AddressSuggestion | null>(null);
  const [hasSearchedAddress, setHasSearchedAddress] = useState(false);
  const [cepStatus, setCepStatus] = useState<
    "idle" | "loading" | "found" | "not_found" | "unavailable"
  >("idle");
  const [precisionWarning, setPrecisionWarning] = useState("");
  const [locationRecovery,setLocationRecovery] = useState<{addressKey:string;anchor?:Point}|null>(null);
  const [searchError,setSearchError] = useState("");
  const [attributionText, setAttributionText] = useState(
    "Powered by Geoapify · © OpenStreetMap contributors",
  );
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    name: string | null;
    discountCents: number;
  } | null>(null);
  const [couponFeedback, setCouponFeedback] = useState<{
    valid: boolean;
    message: string;
  } | null>(null);
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<any[]>([]);
  const [consumerBenefits, setConsumerBenefits] = useState<any | null>(null);
  const [useCashback, setUseCashback] = useState(false);
  const [selectedRewardId, setSelectedRewardId] = useState("");

  const formRef = useRef<HTMLFormElement>(null);
  const autocompleteAbortRef = useRef<AbortController | null>(null);
  const cepAbortRef = useRef<AbortController | null>(null);
  const quoteAbortRef = useRef<AbortController | null>(null);
  const addressRevisionRef = useRef(0);
  const quotedAddressKeyRef = useRef("");
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCepQueriedRef = useRef("");
  const cepAutoFilledRef = useRef(false);
  const key = useRef("");

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);

  const refreshAvailability = useCallback(
    async (preserveSelection: boolean, clearSubmitError = false) => {
      configAbortRef.current?.abort();
      const controller = new AbortController();
      configAbortRef.current = controller;
      const seq = ++configSeqRef.current;
      setRefreshingAvailability(true);
      if (clearSubmitError) {
        setError("");
      }
      try {
        const response = await fetch(`${path}/checkout`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw Error();
        const value: Config = await response.json();
        if (controller.signal.aborted || seq !== configSeqRef.current) return;
        if (!value.operating) {
          setConfig({ ...value, operating: undefined });
          setAvailabilityStatus("error");
          return;
        }
        setConfig(value);
        if (!value.whatsappUpdatesAvailable) setWhatsappConsent(false);
        setAvailabilityStatus("ready");
        onOperatingUpdateRef.current?.(value.operating);
        if (!preserveSelection) {
          setFulfillment(value.pickupEnabled ? "pickup" : "delivery");
          setPayment(
            value.payments.cash ? "cash" : value.payments.card ? "card" : "pix",
          );
        }
      } catch (reason: any) {
        if (
          reason?.name === "AbortError" ||
          controller.signal.aborted ||
          seq !== configSeqRef.current
        ) {
          return;
        }
        setAvailabilityStatus("error");
        setConfig((prev) => (prev ? { ...prev, operating: undefined } : null));
        if (!preserveSelection) {
          setError(
            "Não foi possível consultar a disponibilidade da loja. Tente novamente.",
          );
        }
      } finally {
        if (!controller.signal.aborted && seq === configSeqRef.current) {
          setRefreshingAvailability(false);
        }
      }
    },
    [path],
  );

  useEffect(() => {
    if (!open) {
      configAbortRef.current?.abort();
      configSeqRef.current += 1;
      autocompleteAbortRef.current?.abort();
      cepAbortRef.current?.abort();
      quoteAbortRef.current?.abort();
      addressRevisionRef.current += 1;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      // Do not expose the previous checkout or its uncontrolled customer inputs
      // on reopen while the new checkout configuration is still being loaded.
      setConfig(null);
      setAvailabilityStatus("loading");
      setConfirmed(null);
      return;
    }
    setConfig(null);
    setAvailabilityStatus("loading");
    setError("");
    setConfirmed(null);
    setRememberDevice(true);
    setDeviceSaved(false);
    setDeviceForgetFailed(false);
    setWhatsappConsent(false);
    quoteAbortRef.current?.abort();
    addressRevisionRef.current += 1;
    quotedAddressKeyRef.current = "";
    setQuoting(false);
    setSearchingAddress(false);
    setGeoQuote(null);
    setQuoteNotice("");
    setSearchQuery("");
    setSearchError("");
    setLocationRecovery(null);
    setSuggestions([]);
    setSelectedSuggestion(null);
    setHasSearchedAddress(false);
    setCepStatus("idle");
    lastCepQueriedRef.current = "";
    cepAutoFilledRef.current = false;
    setPrecisionWarning("");
    setCouponInput(preselectedCoupon || "");
    setAppliedCoupon(null);
    setCouponFeedback(null);
    setUseCashback(false);
    setSelectedRewardId("");
    setChangeInput("");
    setSavedAddresses([]);
    setConsumerBenefits(null);
    key.current = crypto.randomUUID();
    if (tenantSlug && storeSlug) {
      trackConversionEvent(path, tenantSlug, storeSlug, {
        eventKey: `chk-start:${key.current}`,
        eventType: "checkout_start",
        placement: "checkout",
        sourceKind: "direct",
      });
    }
    void refreshAvailability(false, true);
  }, [open, refreshAvailability, preselectedCoupon, path, tenantSlug, storeSlug]);

  useEffect(() => {
    if (!open || !consumerSession?.authenticated || !tenantSlug || !storeSlug) return;
    let active = true;
    const prefix = `/customer-portal/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
    Promise.all([
      consumerApiFetch<{ items: any[] }>("/customer-portal/addresses").catch(() => ({ items: [] })),
      consumerApiFetch<any>(`${prefix}/benefits`).catch(() => null),
    ]).then(([addrRes, benRes]) => {
      if (!active) return;
      setSavedAddresses(addrRes?.items ?? []);
      setConsumerBenefits(benRes);
    });
    return () => {
      active = false;
    };
  }, [open, consumerSession?.authenticated, tenantSlug, storeSlug]);

  useEffect(() => {
    if (!open || !config || (!consumerSession?.consumer && !deviceProfile) || !formRef.current) return;
    const form = formRef.current;
    const setIfEmpty = (name: string, val?: string | null) => {
      if (!val) return;
      const el = form.elements.namedItem(name) as HTMLInputElement | null;
      if (el && !el.value) el.value = val;
    };
    setIfEmpty("name", consumerSession?.consumer.fullName ?? deviceProfile?.name);
    setIfEmpty("phone", consumerSession?.consumer.phone ?? deviceProfile?.phone);
    setIfEmpty("payerEmail", consumerSession?.consumer.email);
  }, [open, config, consumerSession, deviceProfile]);

  function invalidateAddressQuote() {
    setLocationRecovery(null);
    addressRevisionRef.current += 1;
    quotedAddressKeyRef.current = "";
    quoteAbortRef.current?.abort();
    setQuoting(false);
    setGeoQuote(null);
    setQuoteNotice("");
  }

  function cancelAddressLookups() {
    autocompleteAbortRef.current?.abort();
    cepAbortRef.current?.abort();
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    lastCepQueriedRef.current = "";
    setSearchingAddress(false);
    setCepStatus("idle");
  }

  const applySavedAddress = (addr: any) => {
    const form = formRef.current;
    if (!form) return;
    cancelAddressLookups();
    invalidateAddressQuote();
    setSelectedSuggestion(null);
    setSearchQuery("");
    setPrecisionWarning("");
    const assign = (name: string, val: string) => {
      const el = form.elements.namedItem(name) as HTMLInputElement | null;
      if (el) el.value = val;
    };
    assign("zipCode", addr.zipCode || "");
    assign("street", addr.street || "");
    assign("number", addr.number || "");
    assign("complement", addr.complement || "");
    assign("neighborhood", addr.neighborhood || "");
    assign("city", addr.city || "");
    assign("state", addr.state || "");
    assign("reference", addr.reference || "");
    cepAutoFilledRef.current = false;
    setCepStatus("idle");
    setSuggestions([]);
    setHasSearchedAddress(false);
    setGeoQuote(null);
    setQuoteNotice("");
    key.current = crypto.randomUUID();
  };

  // Compatibility for older API/fixtures during coordinated rollout; modern API supplies authoritative mode.
  const deliveryCheckoutMode = config?.deliveryCheckoutMode ?? (config?.zones.length ? "zone" : "geographic");
  const isGeoQuoteFlow = deliveryCheckoutMode === "geographic";
  const deliveryModeUnavailable = deliveryCheckoutMode === "unavailable";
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
  const cashbackAvailableCents = consumerBenefits?.cashback?.enabled
    ? Number(consumerBenefits.cashback.balanceCents ?? 0)
    : 0;
  const cashbackAppliedCents =
    useCashback && cashbackAvailableCents > 0 ? Math.min(cashbackAvailableCents, subtotal) : 0;
  const redeemableRewards: any[] = (consumerBenefits?.loyalty?.rewards ?? []).filter(
    (r: any) => r.redeemable,
  );
  const selectedReward = redeemableRewards.find((r) => r.id === selectedRewardId) || null;
  const rewardAppliedCents = selectedReward
    ? Math.min(Number(selectedReward.discountCents ?? 0), subtotal)
    : 0;

  const discountCents = appliedCoupon
    ? appliedCoupon.discountCents
    : cashbackAppliedCents > 0
      ? cashbackAppliedCents
      : rewardAppliedCents;
  const total = Math.max(0, subtotal + deliveryFee - discountCents);
  const minimumMissing = Math.max(0, (config?.minOrderCents ?? 0) - Math.max(0, subtotal - (appliedCoupon?.discountCents ?? 0)));

  async function applyCoupon() {
    const code = couponInput.trim().toUpperCase();
    if (!code || applyingCoupon) return;
    setApplyingCoupon(true);
    setCouponFeedback(null);
    const phoneVal = formRef.current
      ? String(new FormData(formRef.current).get("phone") || "").trim()
      : "";
    try {
      const couponPayload = {
        code,
        fulfillmentType: fulfillment,
        customerPhone: phoneVal || undefined,
        items: cart.map((line) => ({
          productId: line.productId,
          lineTotalCents: line.price * line.quantity,
        })),
      };

      let data: any = null;
      if (consumerSession?.authenticated && tenantSlug && storeSlug) {
        data = await consumerApiFetch<any>(
          `/customer-portal/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}/coupons/validate`,
          {
            method: "POST",
            body: JSON.stringify(couponPayload),
          },
        );
      } else {
        const res = await fetch(`${path}/coupons/validate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(couponPayload),
        });
        data = await res.json().catch(() => null);
        if (!res.ok) {
          setAppliedCoupon(null);
          setCouponFeedback({
            valid: false,
            message: data?.message || "Não foi possível validar o cupom.",
          });
          return;
        }
      }
      if (!data?.valid) {
        setAppliedCoupon(null);
        setCouponFeedback({
          valid: false,
          message: data?.reason || "Cupom inválido ou não aplicável.",
        });
        return;
      }
      setUseCashback(false);
      setSelectedRewardId("");
      setAppliedCoupon({
        code: data.code,
        name: data.name ?? null,
        discountCents: Number(data.discountCents || 0),
      });
      setCouponFeedback({
        valid: true,
        message: `Cupom ${data.code} aplicado (-${money(Number(data.discountCents || 0))}).`,
      });
    } catch {
      setAppliedCoupon(null);
      setCouponFeedback({
        valid: false,
        message: "Erro ao validar cupom. Tente novamente.",
      });
    } finally {
      setApplyingCoupon(false);
    }
  }

  function removeCoupon() {
    setAppliedCoupon(null);
    setCouponFeedback(null);
    setCouponInput("");
  }

  async function fetchAddressSuggestions(
    rawText: string,
    overrideContext?: { zipCode?: string; city?: string; state?: string },
  ) {
    const trimmed = rawText.trim();
    if (trimmed.length < 3) {
      autocompleteAbortRef.current?.abort();
      setSuggestions([]);
      setHasSearchedAddress(false);
      setSearchingAddress(false);
      return;
    }

    autocompleteAbortRef.current?.abort();
    const controller = new AbortController();
    autocompleteAbortRef.current = controller;
    setSearchingAddress(true);
    setSearchError("");

    // A livre busca não herda o endereço anterior. Os campos estruturados
    // fornecem seu contexto explicitamente.
    const zipRaw = (overrideContext?.zipCode ?? "").trim();
    const cityRaw = (overrideContext?.city ?? "").trim();
    const stateRaw = (overrideContext?.state ?? "").trim();

    const body: Record<string, string> = { text: trimmed };
    if (/^\d{5}-?\d{3}$/.test(zipRaw)) body.zipCode = zipRaw;
    if (cityRaw.length >= 2) body.city = cityRaw;
    if (/^[A-Za-z]{2}$/.test(stateRaw)) body.state = stateRaw.toUpperCase();

    try {
      const response = await fetch(`${path}/address-autocomplete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setSuggestions([]);
        setHasSearchedAddress(true);
        setSearchError(data?.message || "Não foi possível buscar sugestões. Você pode preencher o CEP normalmente.");
        return;
      }
      setSuggestions(Array.isArray(data?.suggestions) ? data.suggestions : []);
      setHasSearchedAddress(true);
      if (typeof data?.attribution === "string" && data.attribution) {
        setAttributionText(data.attribution);
      }
    } catch (reason: any) {
      if (reason?.name === "AbortError" || controller.signal.aborted) {
        return;
      }
      setSuggestions([]);
      setSearchError("Busca de sugestões indisponível. Preencha pelo CEP.");
    } finally {
      if (!controller.signal.aborted) {
        setSearchingAddress(false);
      }
    }
  }

  async function lookupCep(rawCep: string, force = false) {
    const digits = rawCep.replace(/\D/g, "");
    if (digits.length !== 8) {
      cepAbortRef.current?.abort();
      setCepStatus("idle");
      lastCepQueriedRef.current = "";
      return;
    }
    if (!force && digits === lastCepQueriedRef.current) return;
    lastCepQueriedRef.current = digits;

    cepAbortRef.current?.abort();
    const controller = new AbortController();
    cepAbortRef.current = controller;
    setCepStatus("loading");

    try {
      const response = await fetch(`${path}/cep/${digits}`, {
        method: "GET",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setCepStatus("unavailable");
        return;
      }
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted || !data) return;
      if (data.status === "not_found") {
        setCepStatus("not_found");
        return;
      }
      if (data.status !== "found") {
        setCepStatus("unavailable");
        return;
      }

      const form = formRef.current;
      if (form) {
        const currentCep = String(new FormData(form).get("zipCode") || "").replace(/\D/g, "");
        if (currentCep !== digits) return;
        invalidateAddressQuote();
        const assignIfSafe = (fieldName: string, nextVal: string) => {
          if (!nextVal) return;
          const el = form.elements.namedItem(fieldName) as HTMLInputElement | null;
          if (el && (!el.value.trim() || cepAutoFilledRef.current)) {
            el.value = nextVal;
          }
        };
        const zipEl = form.elements.namedItem("zipCode") as HTMLInputElement | null;
        if (zipEl && typeof data.zipCode === "string" && data.zipCode.replace(/\D/g, "") === digits) zipEl.value = data.zipCode;
        assignIfSafe("street", data.street || "");
        assignIfSafe("neighborhood", data.neighborhood || "");
        assignIfSafe("city", data.city || "");
        assignIfSafe("state", data.state || "");
        cepAutoFilledRef.current = true;

        const numberEl = form.elements.namedItem("number") as HTMLInputElement | null;
        const currentNumber = numberEl?.value.trim() || "";
        if (data.street && !currentNumber && numberEl) {
          numberEl.focus();
        }

      }
      setCepStatus("found");
      setGeoQuote(null);
      setQuoteNotice("");
      setPrecisionWarning("");
    } catch (reason: any) {
      if (reason?.name === "AbortError" || controller.signal.aborted) return;
      setCepStatus("unavailable");
    }
  }

  function handleSearchInputChange(nextValue: string) {
    setSearchQuery(nextValue);
    autocompleteAbortRef.current?.abort();
    setSearchingAddress(false);
    setSuggestions([]);
    setHasSearchedAddress(false);
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    if (nextValue.trim().length < 3) {
      autocompleteAbortRef.current?.abort();
      setSuggestions([]);
      setHasSearchedAddress(false);
      setSearchingAddress(false);
      return;
    }
    debounceTimerRef.current = setTimeout(() => {
      void fetchAddressSuggestions(nextValue);
    }, 300);
  }

  function applySuggestion(suggestion: AddressSuggestion) {
    const form = formRef.current;
    if (!form) return;
    const previous = new FormData(form);
    const previousCep = String(previous.get("zipCode") || "").trim();
    const normalize = (value: unknown) => String(value ?? "").normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
    const sameAddress = Boolean(normalize(previous.get("street")) &&
      normalize(previous.get("street")) === normalize(suggestion.street) &&
      normalize(previous.get("city")) === normalize(suggestion.city) &&
      normalize(previous.get("state")) === normalize(suggestion.state));
    if (cepStatus === "found" && !sameAddress) {
      setSearchError("O CEP já identificado corresponde a outro endereço. Altere o CEP antes de escolher uma nova sugestão.");
      return;
    }
    cancelAddressLookups();
    invalidateAddressQuote();
    const preservedCep = sameAddress ? previousCep : "";
    const setField = (fieldName: string, value: string | null) => {
      const input = form.elements.namedItem(fieldName) as HTMLInputElement | null;
      if (input) {
        input.value = value ?? "";
      }
    };
    if (!preservedCep) {
      const cep = suggestion.zipCode ?? "";
      setField("zipCode", cep.length === 8 ? `${cep.slice(0, 5)}-${cep.slice(5)}` : cep);
    }
    if (!preservedCep) {
      setField("street", suggestion.street);
      setField("neighborhood", suggestion.neighborhood);
      setField("city", suggestion.city);
      setField("state", suggestion.state);
    }
    if (!sameAddress || suggestion.number) setField("number", suggestion.number);

    cepAutoFilledRef.current = false;
    setSelectedSuggestion(suggestion);
    setSearchQuery(suggestion.label);
    setSuggestions([]);
    setHasSearchedAddress(false);
    setGeoQuote(null);
    setQuoteNotice("");
    setError("");
    key.current = crypto.randomUUID();

    if (!suggestion.isConfirmableBuildingLevel) {
      const numEl = form.elements.namedItem("number") as HTMLInputElement | null;
      if (numEl && !numEl.value.trim()) {
        numEl.focus();
      }
      setPrecisionWarning(
        "Sugestão aproximada selecionada (sem número exato do imóvel). Informe ou confira o número, rua e CEP antes de calcular o frete.",
      );
    } else if (preservedCep && suggestion.zipCode && preservedCep.replace(/\D/g, "") !== suggestion.zipCode.replace(/\D/g, "")) {
      setPrecisionWarning("O CEP da sugestão diverge do informado. Confira o CEP atual antes de calcular o frete.");
    } else {
      setPrecisionWarning("");
    }
  }

  async function requestDeliveryQuote(confirmedLocation?: Point) {
    const form = formRef.current;
    if (!form || quoting || deliveryModeUnavailable || cepStatus === "loading") return;
    const values = new FormData(form);
    const stateVal = String(values.get("state") || "").trim().toUpperCase();
    const address: Record<string, string | undefined> = {
      zipCode: String(values.get("zipCode") || "").trim(),
      street: String(values.get("street") || "").trim(),
      number: String(values.get("number") || "").trim(),
      neighborhood: String(values.get("neighborhood") || "").trim(),
      city: String(values.get("city") || "").trim(),
      state: stateVal || undefined,
      complement: String(values.get("complement") || "").trim() || undefined,
      reference: String(values.get("reference") || "").trim() || undefined,
    };
    if (!/^\d{5}-?\d{3}$/.test(address.zipCode ?? "") || !address.street || !address.number || !address.neighborhood || !address.city || (address.state && !/^[A-Z]{2}$/.test(address.state))) {
      setError("Confira CEP, rua, número, bairro, cidade e UF antes de calcular o frete.");
      return;
    }
    quoteAbortRef.current?.abort();
    const controller = new AbortController();
    quoteAbortRef.current = controller;
    const revision = addressRevisionRef.current;
    const addressKey = deliveryAddressKey(values);
    if (confirmedLocation && locationRecovery?.addressKey !== addressKey) return;
    quotedAddressKeyRef.current = "";
    setQuoting(true);
    setError("");
    setQuoteNotice("");
    setGeoQuote(null);
    try {
      const response = await fetch(`${path}/delivery-quote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, ...(confirmedLocation ? {confirmedLocation} : {}) }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted || revision !== addressRevisionRef.current || !formRef.current || deliveryAddressKey(new FormData(formRef.current)) !== addressKey) return;
      if (!response.ok || !data) {
        if(data?.code === "location_confirmation_required") {
          setLocationRecovery({addressKey, anchor:data.anchor});
          setQuoteNotice("Confirme o local da entrega para continuar.");
          return;
        }
        throw Error(
          data?.message ||
          "Não foi possível validar o endereço para entrega.",
        );
      }
      quotedAddressKeyRef.current = addressKey;
      setLocationRecovery(null);
      setGeoQuote(data);
      setPrecisionWarning("");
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
      if (controller.signal.aborted || revision !== addressRevisionRef.current) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Não foi possível consultar a cobertura de entrega.",
      );
    } finally {
      if (!controller.signal.aborted && revision === addressRevisionRef.current) setQuoting(false);
    }
  }

  async function generatePix(token: string, payerEmail: string) {
    if (pixRequestInFlight.current) return;
    pixRequestInFlight.current = true;
    setGeneratingPix(true);
    setPixError(null);
    try {
      const publicOrdersBase = path.replace(/\/public\/menu\/.*$/, "/public/orders");
      const deviceSessionId = (window as Window & { MP_DEVICE_SESSION_ID?: unknown }).MP_DEVICE_SESSION_ID;
      const response = await fetch(`${publicOrdersBase}/${encodeURIComponent(token)}/pix-charge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        referrerPolicy: "no-referrer",
        body: JSON.stringify({ payerEmail, ...(typeof deviceSessionId === "string" && deviceSessionId.trim() ? { deviceSessionId } : {}) }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setPixError({
          message: data?.message && typeof data.message === "string"
            ? data.message
            : "Não foi possível gerar o Pix para este pedido.",
          retryable: response.status === 429 || response.status >= 500,
        });
        return;
      }
      const charge = data?.charge;
      if (charge?.status === "confirmed" ||
        (charge?.status === "pending" && (charge.qrCodePayload || charge.qrCodeBase64))) {
        setPixCharge(charge);
        return;
      }
      setPixError({ message: "O código Pix ainda está indisponível. Confira pelo acompanhamento do pedido.", retryable: false });
    } catch {
      setPixError({ message: "Falha de conexão ao gerar o Pix. Tente novamente neste pedido.", retryable: true });
    } finally {
      pixRequestInFlight.current = false;
      setGeneratingPix(false);
    }
  }

  async function submit(form: HTMLFormElement) {
    if (!config || saving || confirmed) return;
    if (fulfillment === "delivery" && (deliveryModeUnavailable || quoting || cepStatus === "loading")) { setError("A entrega ainda não está disponível para confirmação. Confira os dados e tente novamente."); return; }
    if (minimumMissing > 0) { setError(`Faltam ${money(minimumMissing)} em produtos para atingir o pedido mínimo.`); return; }
    setSaving(true);
    setError("");
    const values = new FormData(form);
    const onlinePix = payment === "pix" && config?.onlinePixEnabled === true;
    const payerEmail = String(values.get("payerEmail") || "").trim();
    const payload: any = {
      idempotencyKey: key.current,
      expectedSubtotalCents: subtotal,
      ...(config.whatsappUpdatesAvailable && whatsappConsent ? { whatsappConsent: "order-updates-v1" } : {}),
      customer: {
        name: String(values.get("name") || "").trim(),
        phone: String(values.get("phone") || "").trim(),
      },
      fulfillmentType: fulfillment,
      paymentMethod: payment,
      couponCode: appliedCoupon?.code || undefined,
      ...(consumerSession?.authenticated && cashbackAppliedCents > 0
        ? { cashbackRedeemedCents: cashbackAppliedCents }
        : {}),
      ...(consumerSession?.authenticated && selectedReward
        ? { pointsRewardId: selectedReward.id }
        : {}),
      notes: String(values.get("notes") || "").trim() || undefined,
      items: cart.map((line) =>
        line.itemKind === 'pizza' && line.pizza
          ? {itemKind:'pizza' as const,productId:line.productId,variantId:line.variantId,quantity:line.quantity,notes:line.notes,pizza:line.pizza}
          :
        line.itemKind === "combo" && line.combo
          ? {
              itemKind: "combo" as const,
              productId: line.productId,
              variantId: line.variantId,
              quantity: line.quantity,
              combo: line.combo,
            }
          : {
              productId: line.productId,
              variantId: line.variantId,
              quantity: line.quantity,
              selections: line.selections.map((item) => ({
                optionId: item.optionId,
                quantity: item.quantity,
              })),
            },
      ),
      ...(() => {
        if (!conversionSupported || !tenantSlug || !storeSlug) return {};
        const acceptedItems: CheckoutAcceptedItemInput[] = cart
          .map((line, lineIndex) => ({ line, lineIndex }))
          .filter(({ line }) => Boolean(line.conversionOrigin?.acceptEventKey))
          .map(({ line: l, lineIndex }) => ({
            lineIndex,
            productId: l.productId,
            variantId: l.variantId,
            itemKind: l.itemKind ?? "simple",
            sourceKind: l.conversionOrigin!.sourceKind,
            ...(l.conversionOrigin!.ruleId !== undefined ? { ruleId: l.conversionOrigin!.ruleId } : {}),
            placement: l.conversionOrigin!.placement,
            acceptEventKey: l.conversionOrigin!.acceptEventKey!,
          }));
        const ctx = getCheckoutConversionContext(tenantSlug, storeSlug, acceptedItems);
        return ctx ? { conversion: ctx } : {};
      })(),
    };
    const rawChange = (changeInput || String(values.get("changeForCents") || "")).trim();
    if (payment === "cash" && rawChange) {
      const parsedChange = parseBrlReaisToCents(rawChange);
      if (!parsedChange.ok) {
        setSaving(false);
        setError(parsedChange.error);
        return;
      }
      if (parsedChange.cents !== null && parsedChange.cents > 0) {
        if (parsedChange.cents < total) {
          setSaving(false);
          setError(
            `O valor para troco deve ser maior ou igual ao total do pedido (${money(total)}).`,
          );
          return;
        }
        payload.changeForCents = parsedChange.cents;
      }
    }
    if (fulfillment === "delivery") {
      if (isGeoQuoteFlow) {
        if (!activeGeoQuote || quotedAddressKeyRef.current !== deliveryAddressKey(values) || Date.parse(activeGeoQuote.expiresAt) <= Date.now()) {
          invalidateAddressQuote();
          setSaving(false);
          setError("Confirme o endereço e calcule o frete antes de finalizar.");
          return;
        }
        payload.deliveryQuoteId = activeGeoQuote.quoteId;
        payload.expectedDeliveryFeeCents = activeGeoQuote.feeCents;
      } else {
        if (!selectedZone) {
          setSaving(false);
          setError("Selecione a região de entrega antes de confirmar o pedido.");
          return;
        }
        payload.deliveryZoneId = zone;
      }
      const stateVal = String(values.get("state") || "").trim().toUpperCase();
      if (stateVal && !/^[A-Z]{2}$/.test(stateVal)) {
        setSaving(false);
        setError("UF inválida. Informe exatamente 2 letras (ex.: SP).");
        return;
      }
      payload.deliveryAddress = {
        zipCode: String(values.get("zipCode") || "").trim(),
        street: String(values.get("street") || "").trim(),
        number: String(values.get("number") || "").trim(),
        neighborhood: String(values.get("neighborhood") || "").trim(),
        city: String(values.get("city") || "").trim(),
        state: stateVal || undefined,
        complement: String(values.get("complement") || "").trim() || undefined,
        reference: String(values.get("reference") || "").trim() || undefined,
      };
    }
    try {
      if (conversionSupported) {
        await flushConversionTelemetry().catch(() => undefined);
      }
      const useAuthenticatedEndpoint =
        Boolean(consumerSession?.authenticated) && Boolean(tenantSlug) && Boolean(storeSlug);
      let data: any;
      if (useAuthenticatedEndpoint) {
        try {
          data = await consumerApiFetch<any>(
            `/customer-portal/menu/${encodeURIComponent(tenantSlug!)}/${encodeURIComponent(storeSlug!)}/orders`,
            {
              method: "POST",
              body: JSON.stringify(payload),
            },
          );
        } catch (err: any) {
          if (err?.status === 409) {
            const msg = String(err?.message || "");
            const isOperatingConflict = msg.includes("não está aceitando pedidos");
            const isCouponConflict = msg.toLowerCase().includes("cupom");
            void refreshAvailability(true, false);
            if (isGeoQuoteFlow && !isOperatingConflict && !isCouponConflict) {
              setGeoQuote(null);
              setQuoteNotice("");
              key.current = crypto.randomUUID();
            }
          }
          throw err;
        }
      } else {
        const response = await fetch(`${path}/orders`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        data = await response.json().catch(() => null);
        if (!response.ok) {
          if (response.status === 409) {
            const msg = String(data?.message || "");
            const isOperatingConflict = msg.includes("não está aceitando pedidos");
            const isCouponConflict = msg.toLowerCase().includes("cupom");
            void refreshAvailability(true, false);
            if (isGeoQuoteFlow && !isOperatingConflict && !isCouponConflict) {
              setGeoQuote(null);
              setQuoteNotice("");
              key.current = crypto.randomUUID();
            }
          }
          throw Error(
            data?.message ||
            "Não foi possível confirmar o pedido. Revise os dados e tente novamente.",
          );
        }
      }
      // Optional convenience only: the order was already accepted. Failure to
      // remember this browser must never turn the confirmed order into an error.
      if (!useAuthenticatedEndpoint && tenantSlug && storeSlug) {
        if (rememberDevice && typeof data?.deviceProfileTicket === "string") {
          try {
            const saved = await saveDeviceProfile(tenantSlug, storeSlug, data.deviceProfileTicket);
            setDeviceSaved(Boolean(saved));
          } catch { /* Checkout is independent of the device profile. */ }
        } else if (!rememberDevice) {
          await forgetDeviceProfile(tenantSlug, storeSlug).catch(() => setDeviceForgetFailed(true));
        }
      }
      // Never retain the short-lived encrypted exchange ticket in the receipt state.
      const { deviceProfileTicket: _deviceTicket, ...receipt } = data ?? {};
      setConfirmed({ ...receipt, onlinePix });
      setGuestClaimLinked(false);
      setGuestClaimError("");
      setConfirmedPhone(String(payload?.customer?.phone ?? ""));
      setConfirmedName(String(payload?.customer?.name ?? ""));
      if (!consumerSession && rememberDevice && data?.publicToken && data?.claimProof) {
        try {
          sessionStorage.setItem(
            `pedehub_last_guest_claim_${tenantSlug}_${storeSlug}`,
            JSON.stringify({
              publicToken: data.publicToken,
              claimProof: data.claimProof,
              orderNumber: data.orderNumber,
            }),
          );
        } catch {
          // Ignore storage restrictions
        }
      }
      setPixCharge(null);
      setPixCopied(false);
      setPixError(null);
      if (onlinePix && data?.publicToken) {
        setPixPayerEmail(payerEmail);
        await generatePix(data.publicToken, payerEmail);
      }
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
    <dialog ref={dialog} onClose={onClose} className={`sheet checkout-sheet${confirmed ? " checkout-sheet-confirmed" : ""}`}>
      {open && config?.onlinePixEnabled && (
        <Script
          id="mercado-pago-security"
          src="https://www.mercadopago.com/v2/security.js"
          strategy="afterInteractive"
          {...{ view: "checkout" }}
        />
      )}
      {!open ? null : confirmed ? (
        <div className="sheet-inner checkout-form">
          <div className="sheet-head">
            <div>
              <small>FINALIZAR PEDIDO</small>
              <h2>Pedido enviado</h2>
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
          <section className="confirmation">
            <p className="confirmation-mark" aria-hidden="true">✓</p>
            <h3>Seu pedido foi enviado para a loja.</h3>
            <p className="confirmation-order">
              <span>Pedido #{confirmed.orderNumber}</span>
              <strong>{money(confirmed.totalCents)}</strong>
            </p>
            {confirmed.onlinePix && generatingPix && <p role="status">Gerando QR Code Pix…</p>}
            {confirmed.onlinePix && pixError && (
              <div>
                <p role="alert" className="state">{pixError.message}</p>
                {pixError.retryable && (
                  <button
                    type="button"
                    className="secondary full"
                    onClick={() => void generatePix(confirmed.publicToken, pixPayerEmail)}
                  >
                    Tentar gerar Pix novamente
                  </button>
                )}
              </div>
            )}
            {pixCharge?.status === "pending" && (
              <div
                data-testid="storefront-online-pix-box"
                style={{
                  margin: "14px 0",
                  padding: "14px",
                  borderRadius: "12px",
                  border: "1px solid #d4d4d8",
                  display: "grid",
                  gap: "10px",
                  justifyItems: "center",
                }}
              >
                <strong style={{ fontSize: "0.95rem" }}>Pague com Pix Online</strong>
                {pixCharge.qrCodeBase64 && (
                  <img
                    src={`data:image/png;base64,${pixCharge.qrCodeBase64}`}
                    alt="QR Code Pix"
                    style={{ width: 180, height: 180, borderRadius: 8 }}
                  />
                )}
                {pixCharge.qrCodePayload && (
                  <>
                    <textarea
                      readOnly
                      rows={3}
                      value={pixCharge.qrCodePayload}
                      aria-label="Pix Copia e Cola"
                      style={{ width: "100%", fontSize: "0.75rem", fontFamily: "monospace" }}
                    />
                    <button
                      type="button"
                      className="secondary full"
                      onClick={() => {
                        void navigator.clipboard?.writeText(pixCharge.qrCodePayload || "");
                        setPixCopied(true);
                      }}
                    >
                      {pixCopied ? "Código Pix copiado!" : "Copiar código Pix"}
                    </button>
                  </>
                )}
                {pixCharge.expiresAt && (
                  <small className="hint">
                    Válido até {new Date(pixCharge.expiresAt).toLocaleString("pt-BR")}
                  </small>
                )}
              </div>
            )}
            <p className="confirmation-status hint">
              <span>Aguardando confirmação da loja.</span>
              <span>Pagamento: {pixCharge?.status === "confirmed" ? "confirmado" : "pendente"}.</span>
            </p>
            {deviceForgetFailed && (
              <p className="state" role="alert">Pedido confirmado. Não foi possível apagar os dados lembrados anteriormente neste dispositivo. Tente sair em Minha conta.</p>
            )}
            {deviceSaved && !consumerSession && (
              <p className="state ok" role="status" data-testid="device-profile-saved">
                Seus dados foram salvos neste dispositivo. Aqui você poderá acompanhar seus pedidos e comprar novamente sem cadastro.
              </p>
            )}
            {!consumerSession && tenantSlug && storeSlug && confirmed.claimProof && phoneAuthAvailable && !guestClaimLinked && !guestClaimError && (
              <div
                className="portal-card"
                data-testid="guest-post-checkout-verify"
                style={{ margin: "12px 0", textAlign: "left" }}
              >
                <strong style={{ display: "block", marginBottom: 4 }}>
                  Salve seus dados para os próximos pedidos
                </strong>
                <p className="hint" style={{ marginBottom: 10 }}>
                  Confirme seu celular pelo WhatsApp para acompanhar este pedido e não precisar preencher tudo de novo.
                </p>
                <PhoneOtpAuthBox
                  tenantSlug={tenantSlug}
                  storeSlug={storeSlug}
                  initialPhone={confirmedPhone}
                  initialName={confirmedName}
                  claimOrder={{
                    publicToken: confirmed.publicToken,
                    claimProof: confirmed.claimProof,
                  }}
                  submitLabel="Confirmar celular e salvar pedido"
                  onAuthenticated={(consumer, result) => {
                    saveConsumerSession({ authenticated: true, consumer });
                    if (result?.claimedOrder && (result.claimedOrder as any).claimed === true) {
                      setGuestClaimLinked(true);
                      try {
                        sessionStorage.removeItem(`pedehub_last_guest_claim_${tenantSlug}_${storeSlug}`);
                      } catch {
                        // Ignore
                      }
                    } else {
                      setGuestClaimError(
                        result?.claimOrderError ||
                          "Conta acessada, mas não foi possível vincular este pedido automaticamente.",
                      );
                    }
                  }}
                />
              </div>
            )}
            {guestClaimLinked && (
              <p role="status" className="state ok" data-testid="guest-post-checkout-linked">
                Celular confirmado! Pedido #{confirmed.orderNumber} salvo na sua conta.
              </p>
            )}
            {guestClaimError && (
              <p role="alert" className="state" data-testid="guest-post-checkout-claim-error">
                {guestClaimError}
              </p>
            )}
            <div className="confirmation-actions" data-testid="checkout-confirmation-actions">
              <Link className="primary full" href={`/order/${confirmed.publicToken}`}>Acompanhar pedido</Link>
              {open && confirmed.publicToken && <ConfirmedOrderWhatsapp token={confirmed.publicToken} orderNumber={confirmed.orderNumber} storePhone={storePhone} />}
              <button type="button" className="link" onClick={onClose}>Voltar ao cardápio</button>
            </div>
          </section>
        </div>
      ) : (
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
              <h2>Revise e confirme</h2>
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
          <>
            {error && (
              <p role="alert" className="state">
                {error}
              </p>
            )}
            {!config ? (
              availabilityStatus === "error" ? (
                <div
                  role="alert"
                  className="operating-alert blocked"
                  data-testid="checkout-operating-alert"
                >
                  <div>
                    <strong>Disponibilidade indisponível</strong>
                    <p>
                      Não foi possível confirmar se a loja está aceitando pedidos
                      no momento.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    disabled={refreshingAvailability}
                    onClick={() => void refreshAvailability(false, true)}
                  >
                    {refreshingAvailability
                      ? "Consultando..."
                      : "Tentar novamente"}
                  </button>
                </div>
              ) : (
                <p className="state">Preparando checkout...</p>
              )
            ) : (
              (() => {
                const availability =
                  availabilityStatus === "ready" && config.operating
                    ? evaluateStorefrontCheckoutAvailability(
                      config.operating,
                      fulfillment,
                    )
                    : {
                      state: "unknown" as const,
                      canConfirm: false,
                      badgeLabel: "Indisponível" as const,
                      reasonText:
                        "Não foi possível confirmar se a loja está aceitando pedidos no momento.",
                    };
                const blockedByStore = !availability.canConfirm;
                const confirmLabel = saving
                  ? "Confirmando..."
                  : blockedByStore
                    ? availability.state === "unknown"
                      ? "Disponibilidade indisponível"
                      : availability.badgeLabel === "Em pausa"
                        ? "Loja em pausa no momento"
                        : "Loja fechada no momento"
                    : "Confirmar pedido";
                return (
                  <>
                    {!availability.canConfirm && (
                      <div
                        role="alert"
                        className="operating-alert blocked"
                        data-testid="checkout-operating-alert"
                      >
                        <div>
                          <strong>
                            {availability.state === "unknown"
                              ? "Disponibilidade indisponível"
                              : availability.badgeLabel === "Em pausa"
                                ? "Loja em pausa no momento"
                                : "Não é possível confirmar o pedido agora"}
                          </strong>
                          <p>{availability.reasonText}</p>
                        </div>
                        <button
                          type="button"
                          className="secondary"
                          disabled={refreshingAvailability}
                          onClick={() => void refreshAvailability(true, true)}
                        >
                          {refreshingAvailability
                            ? "Consultando..."
                            : "Consultar disponibilidade novamente"}
                        </button>
                      </div>
                    )}
                    {availability &&
                      availability.state === "outside_hours_accepted" && (
                        <div
                          role="status"
                          className="operating-alert notice"
                          data-testid="checkout-operating-notice"
                        >
                          <p>{availability.reasonText}</p>
                        </div>
                      )}
                    <div className="checkout-grid">
                      <section>
                        <div className="checkout-identity-bar">
                          <h3>1. Seus dados</h3>
                          {consumerSession ? (
                            <span className="pill ok">Conectado: {consumerSession.consumer.fullName}</span>
                          ) : deviceProfile ? (
                            <span className="pill ok">Perfil neste dispositivo</span>
                          ) : onOpenPortal ? (
                            <button type="button" className="link" onClick={onOpenPortal}>
                              Entrar para usar endereços e cashback
                            </button>
                          ) : null}
                        </div>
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
                        {config.whatsappUpdatesAvailable && <label style={{ display: "flex", flexDirection: "row", alignItems: "flex-start", gap: "10px", padding: "12px", border: "1px solid var(--border, #ddd)", borderRadius: "12px" }}>
                          <input type="checkbox" name="whatsappConsent" value="yes" checked={whatsappConsent} onChange={(event) => setWhatsappConsent(event.target.checked)} style={{ width: "20px", height: "20px", flexShrink: 0 }} />
                          <span><strong>Receber atualizações pelo WhatsApp</strong><br /><small>Opcional. Apenas sobre este pedido, no telefone informado acima. Você pode cancelar os avisos no acompanhamento.</small></span>
                        </label>}
                        <h3>2. Como receber?</h3>
                        <div className="choice-row">
                          {config.pickupEnabled && (
                            <label>
                              <input
                                type="radio"
                                checked={fulfillment === "pickup"}
                                onChange={() => { cancelAddressLookups(); invalidateAddressQuote(); setSelectedSuggestion(null); setSuggestions([]); setSearchQuery(""); setFulfillment("pickup"); }}
                              />{" "}
                              Retirar na loja
                            </label>
                          )}
                          {config.deliveryEnabled && (
                            <label>
                              <input
                                type="radio"
                                checked={fulfillment === "delivery"}
                                disabled={deliveryModeUnavailable}
                                onChange={() => setFulfillment("delivery")}
                              />{" "}
                              Entrega
                            </label>
                          )}
                        </div>
                        {config.deliveryEnabled && deliveryModeUnavailable && <p role="status" className="field-error">{config.deliveryUnavailableReason === "geographic_not_enabled" ? "A entrega está temporariamente indisponível nesta loja." : "Não há regiões disponíveis para entrega no momento."} {config.pickupEnabled ? "Você pode retirar seu pedido na loja." : "Tente novamente mais tarde."}</p>}
                        {!consumerSession && tenantSlug && storeSlug && (
                          <label className="checkbox-row">
                            <input type="checkbox" checked={rememberDevice} onChange={e => setRememberDevice(e.target.checked)} />
                            Lembrar meus dados e pedidos neste dispositivo
                          </label>
                        )}
                        {fulfillment === "delivery" && !deliveryModeUnavailable && (
                          <>
                            {!consumerSession && deviceProfile?.address && (
                              <div className="saved-addresses-bar">
                                <button type="button" className="secondary" onClick={() => applySavedAddress(deviceProfile.address)}>
                                  Usar último endereço: {deviceProfile.address.street}, {deviceProfile.address.number}
                                </button>
                              </div>
                            )}
                            {consumerSession && savedAddresses.length > 0 && (
                              <div className="saved-addresses-bar">
                                <small className="hint">Endereços salvos:</small>
                                <div className="saved-addresses-chips">
                                  {savedAddresses.map((addr) => (
                                    <button
                                      key={addr.id}
                                      type="button"
                                      className="secondary"
                                      onClick={() => applySavedAddress(addr)}
                                    >
                                      {addr.label}: {addr.street}, {addr.number}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                            {!isGeoQuoteFlow && !deliveryModeUnavailable && (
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
                            {isGeoQuoteFlow && (
                              <div className="address-autocomplete-box">
                                <label htmlFor="checkout-address-search">
                                  Não sabe o CEP? Buscar sugestões de endereço
                                </label>
                                <div className="address-search-row">
                                  <input
                                    id="checkout-address-search"
                                    type="search"
                                    data-testid="address-autocomplete-input"
                                    value={searchQuery}
                                    onChange={(event) =>
                                      handleSearchInputChange(event.target.value)
                                    }
                                    placeholder="Digite rua, número e cidade..."
                                  />
                                  <button
                                    type="button"
                                    className="secondary"
                                    data-testid="address-autocomplete-btn"
                                    disabled={
                                      searchingAddress || searchQuery.trim().length < 3
                                    }
                                    onClick={() =>
                                      void fetchAddressSuggestions(searchQuery)
                                    }
                                  >
                                    {searchingAddress
                                      ? "Buscando..."
                                      : "Buscar sugestões"}
                                  </button>
                                </div>
                                {searchError && <p role="status" className="field-error">{searchError}</p>}
                                {suggestions.length > 0 && (
                                  <ul
                                    data-testid="address-suggestions-list"
                                    className="suggestions-list"
                                  >
                                    {suggestions.map((item) => (
                                      <li key={item.suggestionId}>
                                        <button
                                          type="button"
                                          data-testid={`address-suggestion-${item.suggestionId}`}
                                          onClick={() => applySuggestion(item)}
                                        >
                                          <span>{item.label}</span>
                                          <small
                                            className={`suggestion-badge ${
                                              item.isConfirmableBuildingLevel
                                                ? "confirmed"
                                                : "approx"
                                            }`}
                                          >
                                            {item.isConfirmableBuildingLevel
                                              ? "Imóvel encontrado — confira os dados"
                                              : "Localização aproximada (informe o número)"}
                                          </small>
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                                {hasSearchedAddress && !searchingAddress && suggestions.length === 0 && (
                                  <p className="hint" role="status">
                                    Nenhuma sugestão encontrada. Preencha pelo CEP ou informe rua, número, bairro, cidade e UF abaixo.
                                  </p>
                                )}
                                {selectedSuggestion && (
                                  <p
                                    data-testid="selected-address-confirmation"
                                    className="hint"
                                  >
                                    Endereço selecionado: {selectedSuggestion.label}
                                  </p>
                                )}
                                {precisionWarning && (
                                  <p
                                    role="status"
                                    data-testid="address-precision-warning"
                                    className="quote-status warning"
                                  >
                                    {precisionWarning}
                                  </p>
                                )}
                              </div>
                            )}
                            <div
                              className="address-grid"
                              onChangeCapture={(event) => {
                                const target = event.target as HTMLInputElement | null;
                                if (!target?.name) return;
                                if (["street", "neighborhood", "city", "state"].includes(target.name)) {
                                  cepAutoFilledRef.current = false;
                                  setCepStatus("idle");
                                }
                                const hadQuote = Boolean(geoQuote);
                                if (target.name === "zipCode" || ["street", "neighborhood", "city", "state"].includes(target.name)) cancelAddressLookups();
                                else { autocompleteAbortRef.current?.abort(); if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current); setSearchingAddress(false); }
                                invalidateAddressQuote();
                                setSelectedSuggestion(null);
                                setSearchQuery("");
                                setSearchError("");
                                setSuggestions([]);
                                setHasSearchedAddress(false);
                                setPrecisionWarning("");
                                if (hadQuote) key.current = crypto.randomUUID();
                              }}
                            >
                              <div>
                                <label htmlFor="checkout-zipcode">CEP</label>
                                <div className="cep-input-row">
                                  <input
                                    id="checkout-zipcode"
                                    name="zipCode"
                                    inputMode="numeric"
                                    maxLength={9}
                                    placeholder="00000-000"
                                    required
                                    onChange={(e) => {
                                      const digits = e.target.value.replace(/\D/g, "").slice(0, 8);
                                      if (digits.length === 8) {
                                        e.target.value = `${digits.slice(0, 5)}-${digits.slice(5)}`;
                                        void lookupCep(digits);
                                      } else {
                                        void lookupCep(digits);
                                      }
                                    }}
                                  />
                                  <button
                                    type="button"
                                    className="secondary"
                                    disabled={cepStatus === "loading"}
                                    onClick={() => {
                                      const val = (formRef.current?.elements.namedItem("zipCode") as HTMLInputElement | null)?.value || "";
                                      void lookupCep(val, true);
                                    }}
                                  >
                                    {cepStatus === "loading" ? "..." : "Buscar CEP"}
                                  </button>
                                </div>
                                {cepStatus === "found" && (
                                  <small className="hint">CEP localizado! Informe o número do imóvel.</small>
                                )}
                                {cepStatus === "not_found" && (
                                  <small className="field-error">CEP não encontrado. Preencha o endereço manualmente.</small>
                                )}
                              </div>
                              <label>
                                Número
                                <input
                                  name="number"
                                  required
                                  placeholder="Ex.: 150"
                                />
                              </label>
                              <label className="wide">
                                Rua
                                <input
                                  name="street"
                                  required
                                  placeholder="Nome da rua ou avenida"
                                />
                              </label>
                              <label>
                                Bairro
                                <input name="neighborhood" required placeholder="Seu bairro" />
                              </label>
                              <label>
                                Cidade
                                <input name="city" required placeholder="Sua cidade" />
                              </label>
                              {isGeoQuoteFlow && (
                                <label>
                                  UF
                                  <input
                                    name="state"
                                    maxLength={2}
                                    placeholder="SP"
                                  />
                                </label>
                              )}
                              <label>
                                Complemento
                                <input name="complement" placeholder="Apto, bloco, casa..." />
                              </label>
                              <label>
                                Referência
                                <input name="reference" placeholder="Próximo a..." />
                              </label>
                            </div>
                            {isGeoQuoteFlow && locationRecovery && <DeliveryLocationPicker key={locationRecovery.addressKey} anchor={locationRecovery.anchor} busy={quoting} onConfirm={point=>void requestDeliveryQuote(point)} />}
                            {isGeoQuoteFlow && (
                              <div className="quote-box">
                                <button
                                  type="button"
                                  className="secondary full"
                                  disabled={quoting || cepStatus === "loading"}
                                  onClick={() => void requestDeliveryQuote()}
                                >
                                  {quoting
                                    ? "Consultando cobertura..."
                                    : "Calcular cobertura e frete"}
                                </button>
                                {quoteNotice && (
                                  <p
                                    data-testid="delivery-quote-notice"
                                    className={`quote-status ${
                                      activeGeoQuote
                                        ? "success"
                                        : geoQuote?.decision === "excluded"
                                          ? "error"
                                          : "warning"
                                    }`}
                                  >
                                    {quoteNotice}
                                  </p>
                                )}
                                <small
                                  data-testid="geoapify-attribution"
                                  className="hint"
                                >
                                  {attributionText}
                                </small>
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
                              {config.onlinePixEnabled ? "Pix online (QR Code)" : "Pix no recebimento"}
                            </label>
                          )}
                        </div>
                        {payment === "pix" && config.onlinePixEnabled && (
                          <label>
                            E-mail do pagador
                            <input
                              name="payerEmail"
                              type="email"
                              autoComplete="email"
                              maxLength={254}
                              required
                            />
                          </label>
                        )}
                        {payment === "cash" && (
                          <label>
                            Troco para (opcional — em R$)
                            <input
                              name="changeForCents"
                              inputMode="decimal"
                              placeholder="Ex.: 50,00"
                              value={changeInput}
                              onChange={(e) => setChangeInput(e.target.value)}
                            />
                            {(() => {
                              const parsedPreview = parseBrlReaisToCents(changeInput);
                              if (!changeInput.trim() || (parsedPreview.ok && parsedPreview.cents === 0)) {
                                return (
                                  <small className="muted">
                                    Sem troco (deixe vazio ou informe 0,00).
                                  </small>
                                );
                              }
                              if (!parsedPreview.ok) {
                                return (
                                  <small className="field-error">
                                    {parsedPreview.error}
                                  </small>
                                );
                              }
                              if (parsedPreview.cents !== null && parsedPreview.cents < total) {
                                return (
                                  <small className="field-error">
                                    {`O valor para troco deve ser maior ou igual ao total (${money(total)}).`}
                                  </small>
                                );
                              }
                              if (parsedPreview.cents !== null) {
                                return (
                                  <small className="muted" data-testid="calculated-change">
                                    {`Troco calculado: ${money(parsedPreview.cents - total)}`}
                                  </small>
                                );
                              }
                              return null;
                            })()}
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
                        <div style={{ margin: "10px 0", display: "grid", gap: "6px" }}>
                          <label style={{ fontSize: "0.875rem", fontWeight: 500 }}>
                            Cupom promocional
                            <div style={{ display: "flex", gap: "6px", marginTop: "4px" }}>
                              <input
                                type="text"
                                value={couponInput}
                                onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                                placeholder="Ex.: BEMVINDO10"
                                maxLength={32}
                                disabled={Boolean(appliedCoupon)}
                                style={{ flex: 1 }}
                              />
                              {appliedCoupon ? (
                                <button
                                  type="button"
                                  className="secondary"
                                  onClick={removeCoupon}
                                >
                                  Remover
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={applyingCoupon || !couponInput.trim()}
                                  onClick={() => void applyCoupon()}
                                >
                                  {applyingCoupon ? "..." : "Aplicar"}
                                </button>
                              )}
                            </div>
                          </label>
                          {couponFeedback && (
                            <p
                              role="status"
                              style={{
                                margin: 0,
                                fontSize: "0.8rem",
                                color: couponFeedback.valid ? "#15803d" : "#b91c1c",
                              }}
                            >
                              {couponFeedback.message}
                            </p>
                          )}
                        </div>
                        {consumerSession && (cashbackAvailableCents > 0 || redeemableRewards.length > 0) && (
                          <div className="checkout-loyalty-box">
                            <small className="hint">Benefícios da sua conta (1 por pedido):</small>
                            {cashbackAvailableCents > 0 && (
                              <label className="checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={useCashback}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setUseCashback(checked);
                                    if (checked) {
                                      setAppliedCoupon(null);
                                      setSelectedRewardId("");
                                    }
                                  }}
                                />
                                <span>Usar cashback disponível ({money(cashbackAvailableCents)})</span>
                              </label>
                            )}
                            {redeemableRewards.length > 0 && (
                              <label>
                                Trocar pontos por recompensa
                                <select
                                  value={selectedRewardId}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setSelectedRewardId(val);
                                    if (val) {
                                      setAppliedCoupon(null);
                                      setUseCashback(false);
                                    }
                                  }}
                                >
                                  <option value="">Não usar recompensa</option>
                                  {redeemableRewards.map((r) => (
                                    <option key={r.id} value={r.id}>
                                      {r.name} (-{money(r.discountCents)} · {r.pointsCost} pts)
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                          </div>
                        )}
                        {discountCents > 0 && (
                          <div className="review-line" style={{ color: "#15803d" }}>
                            <span>
                              Desconto ({appliedCoupon ? appliedCoupon.code : cashbackAppliedCents > 0 ? "Cashback" : selectedReward?.name})
                            </span>
                            <b>-{money(discountCents)}</b>
                          </div>
                        )}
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
                        {config.defaultPrepTimeMinutes && <p>Preparo estimado: {config.defaultPrepTimeMinutes} min.</p>}
                        {minimumMissing > 0 && <p role="status">Faltam {money(minimumMissing)} em produtos para atingir o pedido mínimo.</p>}
                        <button
                          className="primary full"
                          disabled={
                            saving ||
                            minimumMissing > 0 ||
                            refreshingAvailability ||
                            blockedByStore ||
                            (fulfillment === "delivery" &&
                              (deliveryModeUnavailable || quoting || cepStatus === "loading" || (isGeoQuoteFlow ? !activeGeoQuote : !selectedZone)))
                          }
                        >
                          {confirmLabel}
                        </button>
                      </aside>
                    </div>
                  </>
                );
              })()
            )}
          </>
        </form>
      )}
    </dialog>
  );
}

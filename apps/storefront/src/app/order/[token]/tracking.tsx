'use client';
import { orderWhatsappUrl } from '@/lib/order-whatsapp';

import { useCallback, useEffect, useRef, useState } from 'react';
import { PublicDeliveryMap } from './public-delivery-map';
import {
  buildTrackingTimeline,
  classifyTrackingHttpError,
  getPublicDeliveryLocationDisplay,
  getPublicStatusLabel,
  getPublicStatusPresentation,
  isTerminalTrackingStatus,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  shouldPollTracking,
  type PublicOrderTrackingData,
  type TrackingErrorKind,
} from './tracking-model';

const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';
const POLL_INTERVAL_MS = 3000;
const MAX_TRANSIENT_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;

const money = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    (Number(cents) || 0) / 100,
  );

const formatTime = (iso?: string | null) => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
};

function WhatsappPreference({ token }: { token: string }) {
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = `${base}/public/orders/${encodeURIComponent(token)}/whatsapp`;
  useEffect(() => {
    const controller = new AbortController();
    setActive(false);
    setMessage("");
    void fetch(endpoint, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const result = await response.json();
      if (!controller.signal.aborted) setActive(result.active === true);
    }).catch(() => { /* Tracking remains available even when preferences are unavailable. */ });
    return () => controller.abort();
  }, [endpoint]);
  async function stop() {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(endpoint + "/stop", { method: "POST", cache: "no-store" });
      if (!response.ok || (await response.json()).revoked !== true) throw new Error();
      setActive(false);
      setMessage("Você não receberá novos avisos deste pedido pelo WhatsApp.");
    } catch { setMessage("Não conseguimos alterar sua preferência. Tente novamente."); }
    finally { setBusy(false); }
  }
  if (!active && !message) return null;
  return <div className="state tracking-card">
    <h2>Atualizações pelo WhatsApp</h2>
    {active && <><p>Você autorizou avisos sobre este pedido.</p><button type="button" className="link" onClick={stop} disabled={busy}>{busy ? "Salvando..." : "Parar de receber avisos"}</button></>}
    {message && <p role="status">{message}</p>}
  </div>;
}

export default function Tracking({ token }: { token: string }) {
  const [data, setData] = useState<PublicOrderTrackingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [errorKind, setErrorKind] = useState<TrackingErrorKind | null>(null);
  const [connectionWarning, setConnectionWarning] = useState('');
  const [isOffline, setIsOffline] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [pixCharge, setPixCharge] = useState<{
    chargeId: string;
    status: string;
    qrCodePayload: string | null;
    qrCodeBase64: string | null;
    expiresAt: string | null;
  } | null>(null);
  const [pixCopied, setPixCopied] = useState(false);

  const dataRef = useRef<PublicOrderTrackingData | null>(null);
  dataRef.current = data;

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    setIsOffline(typeof navigator !== 'undefined' && navigator.onLine === false);
    return () => {
      mountedRef.current = false;
      clearRetryTimer();
      abortControllerRef.current?.abort();
    };
  }, [clearRetryTimer]);

  useEffect(() => {
    if (!data || data.paymentMethod !== 'pix' || data.paymentStatus !== 'pending') {
      setPixCharge(null);
      return;
    }
    let active = true;
    fetch(`${base}/public/orders/${encodeURIComponent(token)}/pix-charge`, {
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (active && payload?.hasCharge && payload?.charge) {
          setPixCharge(payload.charge);
        }
      })
      .catch(() => {
        // Silent fallback
      });
    return () => {
      active = false;
    };
  }, [data?.paymentMethod, data?.paymentStatus, token]);

  const load = useCallback(
    async (options?: { silent?: boolean; retryAttempt?: number }) => {
      const silent = Boolean(options?.silent);
      const retryAttempt = options?.retryAttempt ?? 0;

      if (silent && inFlightRef.current && retryAttempt === 0) {
        return;
      }

      clearRetryTimer();
      if (!silent && retryAttempt === 0) {
        abortControllerRef.current?.abort();
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightRef.current = true;

      if (!mountedRef.current) return;

      if (!dataRef.current) {
        setLoading(true);
        if (retryAttempt === 0) {
          setError('');
          setErrorKind(null);
        }
      } else {
        setRefreshing(true);
      }

      try {
        const response = await fetch(`${base}/public/orders/${encodeURIComponent(token)}`, {
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });

        if (controller.signal.aborted || !mountedRef.current) return;

        if (!response.ok) {
          const kind = classifyTrackingHttpError(response.status);
          if (kind === 'not_found') {
            inFlightRef.current = false;
            setData(null);
            setErrorKind('not_found');
            setError(
              'Pedido não encontrado. Confira se o link de acompanhamento está completo e tente novamente.',
            );
            setConnectionWarning('');
            setLoading(false);
            setRefreshing(false);
            return;
          }
          throw new Error(`HTTP_${response.status}`);
        }

        const payload = (await response.json()) as PublicOrderTrackingData;
        if (controller.signal.aborted || !mountedRef.current) return;

        inFlightRef.current = false;
        setData(payload);
        setError('');
        setErrorKind(null);
        setConnectionWarning('');
        setIsOffline(false);
        setLastUpdatedAt(
          new Date().toLocaleTimeString('pt-BR', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        );
        setLoading(false);
        setRefreshing(false);
      } catch (caught) {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          (caught instanceof Error && caught.name === 'AbortError')
        ) {
          return;
        }

        // Bounded automatic retry for transient network / 5xx failures
        if (retryAttempt < MAX_TRANSIENT_RETRIES) {
          const nextAttempt = retryAttempt + 1;
          const delayMs = RETRY_BASE_DELAY_MS * nextAttempt;
          retryTimerRef.current = setTimeout(() => {
            if (mountedRef.current) {
              void load({ silent, retryAttempt: nextAttempt });
            }
          }, delayMs);
          return;
        }

        inFlightRef.current = false;
        setErrorKind('transient');

        if (dataRef.current) {
          setConnectionWarning(
            'Conexão instável: exibindo a última atualização conhecida. Tentaremos reconectar automaticamente.',
          );
        } else {
          setError(
            'Falha temporária de comunicação ao consultar o pedido. Verifique sua conexão e tente novamente.',
          );
        }
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token, clearRetryTimer],
  );

  useEffect(() => {
    void load({ silent: false });
  }, [load]);

  useEffect(() => {
    const canPoll = shouldPollTracking({
      operationalStatus: data?.operationalStatus,
      errorKind,
      isDocumentHidden: typeof document !== 'undefined' ? document.hidden : false,
    });
    if (!canPoll) return;

    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isTerminalTrackingStatus(dataRef.current?.operationalStatus)) return;
      void load({ silent: true });
    }, POLL_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        if (!isTerminalTrackingStatus(dataRef.current?.operationalStatus)) {
          void load({ silent: true });
        }
      }
    };

    const onOnline = () => {
      setIsOffline(false);
      if (!isTerminalTrackingStatus(dataRef.current?.operationalStatus)) {
        void load({ silent: true });
      }
    };

    const onOffline = () => {
      setIsOffline(true);
      if (dataRef.current) {
        setConnectionWarning(
          'Sem conexão com a internet no momento. Exibindo os dados mais recentes do seu pedido.',
        );
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [data?.operationalStatus, errorKind, load]);

  const presentation = data ? getPublicStatusPresentation(data) : null;
  const timeline = data ? buildTrackingTimeline(data) : [];
  const isTerminal = data ? isTerminalTrackingStatus(data.operationalStatus) : false;

  return (
    <main className="site">
      <header className="top">
        <div className="brand">
          <span className="mark">✦</span>
          <div>
            <strong>{data?.storeName || 'Acompanhamento'}</strong>
            <small>
              {data
                ? data.fulfillmentType === 'delivery'
                  ? 'Entrega a domicílio'
                  : 'Retirada no balcão'
                : 'Consulta em tempo real'}
            </small>
          </div>
        </div>
        {data ? (
          <div className="top-actions">
            <span
              data-testid="tracking-auto-refresh-badge"
              className={`tracking-live-pill ${isTerminal ? 'terminal' : refreshing ? 'syncing' : 'live'}`}
            >
              {isTerminal
                ? 'Pedido finalizado'
                : refreshing
                  ? 'Atualizando...'
                  : 'Atualização automática ativa'}
            </span>
          </div>
        ) : null}
      </header>

      <section className="wrap tracking-wrap">
        {loading && !data ? (
          <div className="state tracking-card" data-testid="tracking-loading">
            <p className="tracking-eyebrow">ACOMPANHAMENTO DO PEDIDO</p>
            <p>Atualizando pedido...</p>
          </div>
        ) : error && !data ? (
          <div
            className="state tracking-card tracking-error-card"
            data-testid={
              errorKind === 'not_found' ? 'tracking-not-found-error' : 'tracking-transient-error'
            }
          >
            <p className="tracking-eyebrow">ACOMPANHAMENTO DO PEDIDO</p>
            <h1 className="tracking-error-title">
              {errorKind === 'not_found'
                ? 'Link de pedido não localizado'
                : 'Conexão temporariamente indisponível'}
            </h1>
            <p role="alert">{error}</p>
            <button
              type="button"
              className="primary"
              data-testid="tracking-retry-button"
              onClick={() => void load({ silent: false })}
            >
              Tentar novamente
            </button>
          </div>
        ) : data && presentation ? (
          <div className="tracking-stack">
            {(connectionWarning || isOffline) && (
              <div
                role="alert"
                data-testid="tracking-connection-warning"
                className="tracking-warning-banner"
              >
                <span>
                  {connectionWarning ||
                    'Conexão instável: exibindo a última atualização conhecida.'}
                </span>
                <button
                  type="button"
                  className="primary tracking-retry-inline"
                  data-testid="tracking-retry-button"
                  onClick={() => void load({ silent: false })}
                >
                  Tentar novamente
                </button>
              </div>
            )}

            <WhatsappPreference key={token} token={token} />

            {/* Main Order Status Card */}
            <div className="state tracking-card">
              <div className="tracking-header-row">
                <div>
                  <p className="tracking-eyebrow">ACOMPANHAMENTO DO PEDIDO</p>
                  <h1>Pedido #{data.orderNumber}</h1>
                </div>
                <span
                  data-testid="tracking-status-badge"
                  className={`tracking-status-pill status-${data.operationalStatus}`}
                >
                  {presentation.label}
                </span>
              </div>

              <div className="tracking-hero-box" data-testid="tracking-hero-box">
                <h2 data-testid="tracking-headline">{presentation.headline}</h2>
                <p data-testid="tracking-description">{presentation.description}</p>
              </div>

              {orderWhatsappUrl(data.storePhone,data.orderNumber,data.totalCents)&&<a className="secondary full" target="_blank" rel="noopener noreferrer" href={orderWhatsappUrl(data.storePhone,data.orderNumber,data.totalCents)!}>Enviar pedido pelo WhatsApp</a>}

              {presentation.deliveryNote && data.fulfillmentType === 'delivery' ? (
                <div
                  className="tracking-delivery-box"
                  data-testid="tracking-delivery-status"
                >
                  <div className="tracking-delivery-header">
                    <strong>
                      {data.delivery?.driverAssigned
                        ? `Entregador: ${data.delivery.driverDisplayName || 'Entregador da loja'}`
                        : 'Aguardando atribuição de entregador'}
                    </strong>
                    {data.delivery?.zoneName ? (
                      <small>Região: {data.delivery.zoneName}</small>
                    ) : null}
                  </div>
                  <p>{presentation.deliveryNote}</p>
                  {data.operationalStatus === 'dispatched' ? (() => {
                    const pubLoc = getPublicDeliveryLocationDisplay(data);
                    return pubLoc ? (
                      <div
                        data-testid="tracking-delivery-location"
                        style={{
                          marginTop: 8,
                          padding: '8px 10px',
                          borderRadius: 8,
                          background: 'rgba(16, 185, 129, 0.08)',
                          fontSize: '0.85rem',
                          display: 'grid',
                          gap: 4,
                        }}
                      >
                        <strong>
                          Última posição aproximada da entrega
                        </strong>
                        <PublicDeliveryMap location={pubLoc} store={data.deliveryMap?.store} destination={data.deliveryMap?.destination} />
                        <span>Previsão de chegada indisponível no momento.</span>
                      </div>
                    ) : (
                      <p data-testid="tracking-delivery-location-unavailable" style={{ marginTop: 6, fontSize: '0.85rem', opacity: 0.85 }}>
                        Localização em tempo real indisponível no momento · ETA indisponível.
                      </p>
                    );
                  })() : null}
                </div>
              ) : null}

              <div className="tracking-meta-grid">
                <p>
                  Status operacional: <b>{presentation.label}</b>
                </p>
                <p>
                  Status financeiro:{' '}
                  <b>{PAYMENT_STATUS_LABELS[data.paymentStatus] || data.paymentStatus}</b> (
                  {data.paymentStatus})
                </p>
                <p>
                  Modalidade:{' '}
                  <b>{data.fulfillmentType === 'delivery' ? 'Entrega' : 'Retirada'}</b> ·{' '}
                  {PAYMENT_METHOD_LABELS[data.paymentMethod] || data.paymentMethod} (
                  {data.paymentMethod})
                </p>
                {lastUpdatedAt ? (
                  <p className="tracking-updated-at">Última verificação às {lastUpdatedAt}</p>
                ) : null}
              </div>

              {pixCharge?.status === 'failed' && data.paymentStatus === 'pending' && (
                <p className="state" role="alert">
                  A cobrança Pix deste pedido foi recusada. Entre em contato com a loja sobre o pagamento.
                </p>
              )}

              {pixCharge?.status === 'expired' && data.paymentStatus === 'pending' && (
                <p className="state">O código Pix deste pedido expirou.</p>
              )}

              {pixCharge?.status === 'pending' && (pixCharge.qrCodeBase64 || pixCharge.qrCodePayload)
                && data.paymentStatus === 'pending' && (
                <div
                  className="tracking-section"
                  data-testid="tracking-online-pix-box"
                  style={{
                    padding: '14px',
                    borderRadius: '12px',
                    border: '1px solid #d4d4d8',
                    display: 'grid',
                    gap: '10px',
                    justifyItems: 'center',
                  }}
                >
                  <h3>Pagamento Pix Online</h3>
                  {pixCharge.qrCodeBase64 ? (
                    <img
                      src={`data:image/png;base64,${pixCharge.qrCodeBase64}`}
                      alt="QR Code Pix"
                      style={{ width: 180, height: 180, borderRadius: 8 }}
                    />
                  ) : null}
                  {pixCharge.qrCodePayload ? (
                    <>
                      <textarea
                        readOnly
                        rows={3}
                        value={pixCharge.qrCodePayload}
                        aria-label="Pix Copia e Cola"
                        style={{ width: '100%', fontSize: '0.75rem', fontFamily: 'monospace' }}
                      />
                      <button
                        type="button"
                        className="secondary full"
                        onClick={() => {
                          void navigator.clipboard?.writeText(pixCharge.qrCodePayload || '');
                          setPixCopied(true);
                        }}
                      >
                        {pixCopied ? 'Código Pix copiado!' : 'Copiar código Pix'}
                      </button>
                    </>
                  ) : null}
                  {pixCharge.expiresAt ? (
                    <small>Válido até {new Date(pixCharge.expiresAt).toLocaleString('pt-BR')}</small>
                  ) : null}
                </div>
              )}

              {/* Visual Timeline */}
              <div className="tracking-section" data-testid="tracking-timeline">
                <h3>Linha do tempo do pedido</h3>
                <ol className="tracking-timeline-list">
                  {timeline.map((step) => (
                    <li
                      key={step.key}
                      data-testid={`timeline-step-${step.key}`}
                      data-state={step.state}
                      className={`tracking-timeline-item state-${step.state}`}
                    >
                      <span className="tracking-timeline-dot" aria-hidden="true">
                        {step.state === 'completed'
                          ? '✓'
                          : step.state === 'current'
                            ? '●'
                            : step.state === 'canceled'
                              ? '✕'
                              : '○'}
                      </span>
                      <div className="tracking-timeline-content">
                        <div className="tracking-timeline-title-row">
                          <strong>{step.label}</strong>
                          {step.timestamp ? (
                            <time dateTime={step.timestamp}>{formatTime(step.timestamp)}</time>
                          ) : null}
                        </div>
                        <span>{step.description}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Event History */}
              {Array.isArray(data.statusHistory) && data.statusHistory.length > 0 ? (
                <div className="tracking-section" data-testid="tracking-history">
                  <h3>Histórico de eventos</h3>
                  <ul className="tracking-history-list">
                    {data.statusHistory.map((event, idx) => (
                      <li key={`${event.status}-${idx}`} className="tracking-history-item">
                        <div>
                          <strong>
                            {getPublicStatusLabel(event.status, data.fulfillmentType)}
                          </strong>
                          {event.reason ? <p>Motivo: {event.reason}</p> : null}
                        </div>
                        <time dateTime={event.timestamp}>{formatTime(event.timestamp)}</time>
                      </li>
                    ))}
                    {data.fulfillmentType === 'delivery' &&
                    data.delivery?.driverAssigned &&
                    data.delivery.assignedAt ? (
                      <li
                        className="tracking-history-item"
                        data-testid="tracking-history-driver-assigned"
                      >
                        <div>
                          <strong>
                            Entregador vinculado ({data.delivery.driverDisplayName || 'Entregador da loja'})
                          </strong>
                        </div>
                        <time dateTime={data.delivery.assignedAt}>
                          {formatTime(data.delivery.assignedAt)}
                        </time>
                      </li>
                    ) : null}
                  </ul>
                </div>
              ) : null}

              {/* Order Items & Totals */}
              <div className="tracking-section" data-testid="tracking-items">
                <h3>Resumo dos itens</h3>
                <div className="tracking-items-list">
                  {data.items.map((item, index) => (
                    <div key={index} className="tracking-item-row">
                      <div>
                        <p>
                          {item.quantity}× {item.product_name} · {item.variant_name} —{' '}
                          {money(item.total_cents)}
                        </p>
                        {Array.isArray(item.comboComponents) && item.comboComponents.length > 0 ? (
                          <div className="tracking-item-modifiers">
                            {item.comboComponents.map((comp, cIdx) => (
                              <div key={cIdx}>
                                • {comp.productName}
                                {comp.variantName ? ` (${comp.variantName})` : ''}
                                {Array.isArray(comp.modifiers) && comp.modifiers.length > 0
                                  ? ` — ${comp.modifiers.map((m) => `${m.quantity}× ${m.optionName}`).join(', ')}`
                                  : ''}
                              </div>
                            ))}
                          </div>
                        ) : null}
                        {Array.isArray(item.modifiers) && item.modifiers.length > 0 ? (
                          <small className="tracking-item-modifiers">
                            Adicionais:{' '}
                            {item.modifiers
                              .map((m) => `${m.quantity}× ${m.option_name}`)
                              .join(', ')}
                          </small>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
                {typeof data.deliveryFeeCents === 'number' && data.deliveryFeeCents > 0 ? (
                  <p className="tracking-fee-line">
                    Taxa de entrega: <b>{money(data.deliveryFeeCents)}</b>
                  </p>
                ) : null}
                <h2>Total {money(data.totalCents)}</h2>
              </div>

              <div className="tracking-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={refreshing}
                  onClick={() => void load({ silent: false })}
                >
                  {refreshing ? 'Atualizando...' : 'Atualizar status'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  consumerApiFetch,
  consumerBffAuth,
  consumerPhoneAuthAvailable,
  formatBrazilianPhoneMask,
  loadConsumerSession,
  logoutConsumerSession,
  saveConsumerSession,
  type ConsumerProfile,
  type ConsumerSession,
} from '@/lib/consumer-session';
import { forgetDeviceProfile, type DeviceProfile } from '@/lib/device-profile';
import { PhoneOtpAuthBox } from './phone-otp-auth-box';

type PortalTab = 'orders' | 'benefits' | 'favorites' | 'addresses' | 'profile';
type AuthMode = 'phone' | 'login' | 'register' | 'forgot';

export interface RebuyCartLine {
  key: string;
  itemKind?: 'simple' | 'combo' | 'pizza';
  pizza?: import('@saas/contracts').PizzaSelection;
  notes?: string;
  productId: string;
  name: string;
  variantId: string;
  variantName: string;
  selections: { optionId: string; quantity: number; name: string }[];
  combo?: { comboVersion: number; picks: { groupId: string; itemId: string; selections: { optionId: string; quantity: number }[] }[] };
  comboComponents?: Array<{
    productName: string;
    variantName: string;
    modifiers?: Array<{ optionName: string; quantity: number }>;
  }>;
  componentsSummary?: string[];
  quantity: number;
  price: number;
  previousUnitTotalCents: number;
  priceChanged: boolean;
  valid: boolean;
}

const money = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(cents) || 0) / 100);

const OP_STATUS_LABEL: Record<string, string> = {
  pending: 'Aguardando confirmação',
  accepted: 'Aceito',
  preparing: 'Em preparo',
  ready: 'Pronto',
  dispatched: 'Saiu para entrega',
  delivered: 'Entregue',
  canceled: 'Cancelado',
};

const PAY_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente',
  paid: 'Confirmado',
  canceled: 'Cancelado',
  refunded: 'Estornado',
};

export function ConsumerPortalDrawer({
  open,
  onClose,
  tenantSlug,
  storeSlug,
  storeName,
  initialTab = 'orders',
  session,
  deviceProfile,
  onDeviceForgotten,
  onSessionChange,
  onRequestOpen,
  onRebuyToCart,
  onOpenProduct,
  onApplyCouponFromPortal,
  onFavoritesChanged,
}: {
  open: boolean;
  onClose: () => void;
  tenantSlug: string;
  storeSlug: string;
  storeName: string;
  initialTab?: PortalTab;
  session: ConsumerSession | null;
  deviceProfile?: DeviceProfile | null;
  onDeviceForgotten?: () => void;
  onSessionChange: (next: ConsumerSession | null) => void;
  onRequestOpen?: (targetTab?: PortalTab) => void;
  onRebuyToCart: (lines: RebuyCartLine[], notice: string) => void;
  onOpenProduct: (productId: string) => void;
  onApplyCouponFromPortal?: (code: string) => void;
  onFavoritesChanged?: (favoriteProductIds: string[]) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onRequestOpenRef = useRef(onRequestOpen);
  onRequestOpenRef.current = onRequestOpen;
  const onFavoritesChangedRef = useRef(onFavoritesChanged);
  onFavoritesChangedRef.current = onFavoritesChanged;
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;
  const authTransitionRef = useRef(false);
  const storePrefix = `/customer-portal/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;

  const [tab, setTab] = useState<PortalTab>(initialTab);
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [phoneAuthAvailable, setPhoneAuthAvailable] = useState<boolean | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [showDeviceAuth, setShowDeviceAuth] = useState(false);
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceError, setDeviceError] = useState('');
  useEffect(() => {
    if (open) {
      setShowDeviceAuth(false);
      setDeviceError('');
    }
  }, [open, tenantSlug, storeSlug]);
  const [authError, setAuthError] = useState('');
  const [authMessage, setAuthMessage] = useState('');

  // Link phone for existing email+password accounts (or changing verified phone)
  const [linkPhone, setLinkPhone] = useState('');
  const [linkCode, setLinkCode] = useState('');
  const [linkStep, setLinkStep] = useState<'idle' | 'code'>('idle');
  const [linkBusy, setLinkBusy] = useState(false);
  const [showChangeVerifiedPhone, setShowChangeVerifiedPhone] = useState(false);
  const [pendingGuestClaim, setPendingGuestClaim] = useState<{
    publicToken: string;
    claimProof: string;
    orderNumber?: number;
  } | null>(null);

  // Auth form fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [acceptPrivacy, setAcceptPrivacy] = useState(false);
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);

  // Portal data states
  const [loadingTab, setLoadingTab] = useState(false);
  const [portalError, setPortalError] = useState('');
  const [portalNotice, setPortalNotice] = useState('');

  // Orders
  const [ordersData, setOrdersData] = useState<{ activeOrders: any[]; historyOrders: any[] } | null>(null);
  const [selectedOrderDetail, setSelectedOrderDetail] = useState<any | null>(null);
  const [rebuyBlockedItems, setRebuyBlockedItems] = useState<
    Array<{
      productName: string;
      variantName: string;
      reason: string;
      productKind?: 'simple' | 'combo';
      productId?: string | null;
      reconfigurable?: boolean;
    }>
  >([]);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState('');
  const [afterSalesType, setAfterSalesType] = useState<'cancellation_request' | 'support' | 'refund_inquiry'>('support');
  const [afterSalesSubject, setAfterSalesSubject] = useState('');
  const [afterSalesMessage, setAfterSalesMessage] = useState('');

  // Benefits
  const [benefitsData, setBenefitsData] = useState<any | null>(null);

  // Favorites
  const [favoritesData, setFavoritesData] = useState<any[]>([]);

  // Addresses
  const [addresses, setAddresses] = useState<any[]>([]);
  const [addrLabel, setAddrLabel] = useState('Casa');
  const [addrZip, setAddrZip] = useState('');
  const [addrStreet, setAddrStreet] = useState('');
  const [addrNumber, setAddrNumber] = useState('');
  const [addrComplement, setAddrComplement] = useState('');
  const [addrNeighborhood, setAddrNeighborhood] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrState, setAddrState] = useState('');
  const [addrDefault, setAddrDefault] = useState(true);

  // Profile & support
  const [profile, setProfile] = useState<ConsumerProfile | null>(session?.consumer ?? null);
  const [profName, setProfName] = useState('');
  const [profPhone, setProfPhone] = useState('');
  const [profMarketing, setProfMarketing] = useState(false);
  const [profWhatsapp, setProfWhatsapp] = useState(false);
  const [profPush, setProfPush] = useState(false);
  const [afterSalesList, setAfterSalesList] = useState<any[]>([]);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  // Processa callbacks de confirmação de e-mail ou recuperação de senha na URL sem manter tokens no histórico
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const code = url.searchParams.get('code');
    const tokenHash = url.searchParams.get('token_hash');
    const qType = url.searchParams.get('type');
    const hAccess = hashParams.get('access_token');
    const hRefresh = hashParams.get('refresh_token');
    const hType = hashParams.get('type');

    if (!code && !tokenHash && !hAccess) return;

    const cleanUrl = `${url.pathname}`;
    window.history.replaceState(null, '', cleanUrl);

    const callbackType = (hType || qType || 'email') as 'signup' | 'recovery' | 'email' | 'magiclink';
    setAuthBusy(true);
    setAuthError('');
    setAuthMessage('');
    void consumerBffAuth('confirm', {
      ...(code ? { code } : {}),
      ...(tokenHash ? { tokenHash } : {}),
      ...(hAccess ? { accessToken: hAccess } : {}),
      ...(hRefresh ? { refreshToken: hRefresh } : {}),
      type: callbackType,
    })
      .then((res) => {
        if (res?.consumer) {
          const nextSession: ConsumerSession = { authenticated: true, consumer: res.consumer };
          saveConsumerSession(nextSession, { bumpEpoch: false, csrfToken: res.csrfToken });
          onSessionChange(nextSession);
          if (res.isRecovery === true) {
            setRecoveryMode(true);
            setTab('profile');
            setPortalNotice('Link de recuperação verificado. Defina sua nova senha abaixo.');
            onRequestOpenRef.current?.('profile');
          } else {
            setAuthMessage('E-mail confirmado com sucesso!');
            setTab('orders');
            onRequestOpenRef.current?.('orders');
          }
        }
      })
      .catch((err) => {
        setAuthError(err instanceof Error ? err.message : 'Link de confirmação inválido ou expirado.');
        onRequestOpenRef.current?.('orders');
      })
      .finally(() => {
        setAuthBusy(false);
      });
  }, [onSessionChange]);

  const loadTabContent = useCallback(async () => {
    if (!open || !session?.authenticated || authTransitionRef.current) return;
    setLoadingTab(true);
    setPortalError('');
    try {
      if (tab === 'orders') {
        const res = await consumerApiFetch<{ activeOrders: any[]; historyOrders: any[] }>(`${storePrefix}/orders`);
        setOrdersData(res);
      } else if (tab === 'benefits') {
        const res = await consumerApiFetch<any>(`${storePrefix}/benefits`);
        setBenefitsData(res);
      } else if (tab === 'favorites') {
        const res = await consumerApiFetch<{ items: any[] }>(`${storePrefix}/favorites`);
        const items = res.items ?? [];
        setFavoritesData(items);
        onFavoritesChangedRef.current?.(items.map((i) => i.productId));
      } else if (tab === 'addresses') {
        const res = await consumerApiFetch<{ items: any[] }>('/customer-portal/addresses');
        setAddresses(res.items ?? []);
      } else if (tab === 'profile') {
        const [me, support] = await Promise.all([
          consumerApiFetch<ConsumerProfile>('/customer-portal/me'),
          consumerApiFetch<{ items: any[] }>(`${storePrefix}/after-sales`),
        ]);
        setProfile(me);
        setProfName(me.fullName ?? '');
        setProfPhone(me.phone ?? '');
        setProfMarketing(me.marketingOptIn);
        setProfWhatsapp(me.whatsappOptIn);
        setProfPush(me.pushOptIn);
        setAfterSalesList(support.items ?? []);
      }
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Não foi possível carregar os dados.');
      if (!loadConsumerSession()) {
        onSessionChangeRef.current(null);
      }
    } finally {
      setLoadingTab(false);
    }
  }, [open, session?.authenticated, session?.consumer?.id, tab, storePrefix]);

  useEffect(() => {
    void loadTabContent();
  }, [loadTabContent]);

  const isAuthenticated = Boolean(session?.authenticated);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void consumerPhoneAuthAvailable(tenantSlug, storeSlug).then((available) => {
      if (!cancelled) {
        setPhoneAuthAvailable(available);
        if (available && !isAuthenticated) {
          setAuthMode((prev) => (prev === 'login' ? 'phone' : prev));
        } else if (!available && !isAuthenticated) {
          setAuthMode((prev) => (prev === 'phone' ? 'login' : prev));
        }
      }
    });
    try {
      const raw = sessionStorage.getItem(`pedehub_last_guest_claim_${tenantSlug}_${storeSlug}`);
      if (raw) {
        const parsed = JSON.parse(raw) as { publicToken?: string; claimProof?: string; orderNumber?: number };
        if (parsed?.publicToken && parsed?.claimProof) {
          setPendingGuestClaim({
            publicToken: parsed.publicToken,
            claimProof: parsed.claimProof,
            orderNumber: parsed.orderNumber,
          });
        } else {
          setPendingGuestClaim(null);
        }
      } else {
        setPendingGuestClaim(null);
      }
    } catch {
      setPendingGuestClaim(null);
    }
    return () => {
      cancelled = true;
    };
  }, [open, tenantSlug, storeSlug, isAuthenticated]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError('');
    setAuthMessage('');
    try {
      if (authMode === 'login') {
        const data = await consumerBffAuth('login', { email, password });
        onSessionChange({ authenticated: true, consumer: data.consumer });
        setPassword('');
      } else if (authMode === 'register') {
        const redirectTo = `/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
        const data = await consumerBffAuth('register', {
          fullName,
          email,
          password,
          phone: phone.trim() || null,
          acceptPrivacy,
          marketingOptIn,
          whatsappOptIn,
          redirectTo,
        });
        if (data?.authenticated && data?.consumer) {
          onSessionChange({ authenticated: true, consumer: data.consumer });
          setPassword('');
        } else {
          setAuthMessage(
            data?.message ||
            'Se o e-mail for elegível, enviamos as instruções para confirmar o cadastro.',
          );
          setAuthMode('login');
        }
      } else {
        const redirectTo = `/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
        const data = await consumerBffAuth('forgot-password', { email, redirectTo });
        setAuthMessage(data?.message || 'Se o e-mail estiver cadastrado, enviaremos instruções.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Erro de autenticação.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async (scope: 'local' | 'global' = 'local') => {
    await forgetDeviceProfile(tenantSlug, storeSlug).catch(() => undefined);
    await logoutConsumerSession(scope);
    onSessionChange(null);
    setRecoveryMode(false);
    setConfirmDeactivate(false);
    setSelectedOrderDetail(null);
    setOrdersData(null);
    setBenefitsData(null);
    setFavoritesData([]);
    setAddresses([]);
    setAfterSalesList([]);
    setProfile(null);
    onFavoritesChanged?.([]);
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadingTab(true);
    setPortalError('');
    setPortalNotice('');
    authTransitionRef.current = true;
    try {
      const payload = recoveryMode
        ? { password: newPassword }
        : { password: newPassword, currentPassword };
      await consumerBffAuth('update-password', payload);
      setCurrentPassword('');
      setNewPassword('');
      setRecoveryMode(false);
      onSessionChange(null);
      setOrdersData(null);
      setBenefitsData(null);
      setFavoritesData([]);
      setAddresses([]);
      setAfterSalesList([]);
      setProfile(null);
      setSelectedOrderDetail(null);
      setAuthMode('login');
      setAuthMessage('Senha atualizada e sessões anteriores encerradas. Entre com sua nova senha.');
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Não foi possível atualizar a senha.');
    } finally {
      authTransitionRef.current = false;
      setLoadingTab(false);
    }
  };

  const handleDeactivateAccount = async () => {
    setLoadingTab(true);
    setPortalError('');
    authTransitionRef.current = true;
    try {
      await consumerApiFetch('/customer-portal/me/deactivate', {
        method: 'POST',
        body: JSON.stringify({ anonymize: true }),
      });
      await handleLogout('global');
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Não foi possível encerrar a conta.');
    } finally {
      authTransitionRef.current = false;
      setLoadingTab(false);
    }
  };

  const openOrderDetail = async (orderId: string) => {
    setLoadingTab(true);
    setPortalError('');
    setPortalNotice('');
    setRebuyBlockedItems([]);
    try {
      const detail = await consumerApiFetch<any>(`${storePrefix}/orders/${orderId}`);
      setSelectedOrderDetail(detail);
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Erro ao abrir pedido.');
    } finally {
      setLoadingTab(false);
    }
  };

  const handleRebuy = async (orderId: string) => {
    setLoadingTab(true);
    setPortalError('');
    setPortalNotice('');
    setRebuyBlockedItems([]);
    try {
      const res = await consumerApiFetch<{
        items: RebuyCartLine[];
        unavailableItems: {
          productName: string;
          variantName: string;
          reason: string;
          productKind?: 'simple' | 'combo';
          productId?: string | null;
          reconfigurable?: boolean;
        }[];
        priceChangedCount: number;
        notice: string;
      }>(`${storePrefix}/orders/${orderId}/rebuy`, { method: 'POST' });

      const normalizedItems: RebuyCartLine[] = (res.items ?? []).map((it) => ({
        ...it,
        ...(it.itemKind === 'combo' && Array.isArray(it.comboComponents)
          ? {
              componentsSummary: it.comboComponents.map((c) => {
                const mods = c.modifiers?.length
                  ? ` (${c.modifiers.map((m) => `${m.quantity}× ${m.optionName}`).join(', ')})`
                  : '';
                return `${c.productName}${c.variantName ? ` · ${c.variantName}` : ''}${mods}`;
              }),
            }
          : {}),
      }));

      if (normalizedItems.length === 0) {
        setRebuyBlockedItems(res.unavailableItems ?? []);
        setPortalError('Nenhum item deste pedido pôde ser adicionado automaticamente ao carrinho.');
        return;
      }
      const unavailMsg =
        res.unavailableItems.length > 0
          ? ` Indisponíveis/alterados: ${res.unavailableItems.map((u) => `${u.productName} (${u.reason})`).join('; ')}.`
          : '';
      const priceMsg =
        res.priceChangedCount > 0 ? ` ${res.priceChangedCount} item(ns) tiveram preço atualizado.` : '';
      onRebuyToCart(normalizedItems, `${res.notice}${priceMsg}${unavailMsg}`);
      onClose();
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Não foi possível refazer o pedido.');
    } finally {
      setLoadingTab(false);
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrderDetail) return;
    setLoadingTab(true);
    setPortalError('');
    try {
      await consumerApiFetch(`${storePrefix}/orders/${selectedOrderDetail.id}/review`, {
        method: 'POST',
        body: JSON.stringify({ rating: reviewRating, comment: reviewComment.trim() || null }),
      });
      setPortalNotice('Avaliação enviada! Obrigado pelo feedback.');
      setReviewComment('');
      await openOrderDetail(selectedOrderDetail.id);
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Não foi possível enviar avaliação.');
    } finally {
      setLoadingTab(false);
    }
  };

  const handleCreateAfterSales = async (e: React.FormEvent, orderId?: string) => {
    e.preventDefault();
    setLoadingTab(true);
    setPortalError('');
    setPortalNotice('');
    try {
      const res = await consumerApiFetch<any>(`${storePrefix}/after-sales`, {
        method: 'POST',
        body: JSON.stringify({
          orderId,
          requestType: orderId ? afterSalesType : 'support',
          subject: afterSalesSubject,
          message: afterSalesMessage,
        }),
      });
      setPortalNotice(res.note || 'Solicitação registrada para atendimento da loja.');
      setAfterSalesSubject('');
      setAfterSalesMessage('');
      if (orderId) await openOrderDetail(orderId);
      else await loadTabContent();
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Não foi possível enviar solicitação.');
    } finally {
      setLoadingTab(false);
    }
  };

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadingTab(true);
    setPortalError('');
    setPortalNotice('');
    try {
      await consumerApiFetch('/customer-portal/addresses', {
        method: 'POST',
        body: JSON.stringify({
          label: addrLabel,
          zipCode: addrZip,
          street: addrStreet,
          number: addrNumber,
          complement: addrComplement || null,
          neighborhood: addrNeighborhood,
          city: addrCity,
          state: addrState,
          isDefault: addrDefault,
        }),
      });
      setAddrZip('');
      setAddrStreet('');
      setAddrNumber('');
      setAddrComplement('');
      setAddrNeighborhood('');
      setAddrCity('');
      setAddrState('');
      setPortalNotice('Endereço salvo com sucesso.');
      await loadTabContent();
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Não foi possível salvar o endereço.');
    } finally {
      setLoadingTab(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadingTab(true);
    setPortalError('');
    setPortalNotice('');
    try {
      const isVerifiedPhone = Boolean(profile?.phoneVerified || session?.consumer.phoneVerified);
      const updated = await consumerApiFetch<ConsumerProfile>('/customer-portal/me', {
        method: 'PATCH',
        body: JSON.stringify({
          ...(profName.trim().length >= 2 ? { fullName: profName.trim() } : {}),
          ...(!isVerifiedPhone ? { phone: profPhone.trim() || null } : {}),
          marketingOptIn: profMarketing,
          whatsappOptIn: profWhatsapp,
          pushOptIn: profPush,
        }),
      });
      setProfile(updated);
      if (session) {
        const nextSession = { ...session, consumer: updated };
        saveConsumerSession(nextSession);
        onSessionChange(nextSession);
      }
      setPortalNotice('Preferências e perfil atualizados.');
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Erro ao atualizar perfil.');
    } finally {
      setLoadingTab(false);
    }
  };

  return (
    <dialog ref={dialogRef} onClose={onClose} className="sheet portal-sheet" aria-label="Portal do cliente">
      <div className="sheet-inner portal-inner">
        <div className="sheet-head">
          <div>
            <small>{session || deviceProfile ? 'MINHA CONTA' : 'PORTAL DO CLIENTE'}</small>
            <h2>
              {session
                ? session.consumer.fullName ||
                  (session.consumer.phone ? formatBrazilianPhoneMask(session.consumer.phone) : 'Minha conta')
                : deviceProfile?.name || storeName}
            </h2>
          </div>
          <button type="button" className="icon" onClick={onClose} aria-label="Fechar portal">
            ×
          </button>
        </div>

        {!session && deviceProfile && !showDeviceAuth ? (
          <div className="portal-auth-box" data-testid="device-profile-portal">
            <div className="portal-card">
              <strong>Seu perfil neste dispositivo</strong>
              <p className="hint">Seus dados estão salvos neste navegador. O telefone ainda não foi verificado.</p>
              <h3>Seus pedidos neste dispositivo</h3>
              {deviceProfile.orders.map(order => (
                <div className="portal-card" key={order.publicToken}>
                  <strong>Pedido #{order.orderNumber}</strong>
                  <Link className="secondary full" prefetch={false} href={`/order/${order.publicToken}`}>Acompanhar pedido</Link>
                </div>
              ))}
            </div>
            <button type="button" className="primary full" onClick={onClose}>Continuar comprando</button>
            <button type="button" className="secondary full" onClick={() => setShowDeviceAuth(true)}>
              {phoneAuthAvailable ? 'Confirmar celular ou acessar conta' : 'Acessar conta com e-mail'}
            </button>
            <button type="button" className="link" disabled={deviceBusy} onClick={async () => {
              setDeviceBusy(true);
              setDeviceError('');
              try {
                await forgetDeviceProfile(tenantSlug, storeSlug);
                setPendingGuestClaim(null);
                onDeviceForgotten?.();
              } catch {
                setDeviceError('Não foi possível sair deste dispositivo. Tente novamente.');
              } finally { setDeviceBusy(false); }
            }}>Sair deste dispositivo</button>
            {deviceError && <p className="state" role="alert">{deviceError}</p>}
          </div>
        ) : !session ? (
          <div className="portal-auth-box">
            {deviceProfile && <button className="link" type="button" onClick={() => setShowDeviceAuth(false)}>Voltar aos meus pedidos</button>}
            <div className="portal-auth-tabs" role="tablist">
              {phoneAuthAvailable === true && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={authMode === 'phone'}
                  className={authMode === 'phone' ? 'portal-tab active' : 'portal-tab'}
                  onClick={() => { setAuthMode('phone'); setAuthError(''); setAuthMessage(''); }}
                >
                  Celular (WhatsApp)
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'login'}
                className={authMode === 'login' ? 'portal-tab active' : 'portal-tab'}
                onClick={() => { setAuthMode('login'); setAuthError(''); setAuthMessage(''); }}
              >
                {phoneAuthAvailable === true ? 'E-mail e senha' : 'Entrar'}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'register'}
                className={authMode === 'register' ? 'portal-tab active' : 'portal-tab'}
                onClick={() => { setAuthMode('register'); setAuthError(''); setAuthMessage(''); }}
              >
                Criar conta
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'forgot'}
                className={authMode === 'forgot' ? 'portal-tab active' : 'portal-tab'}
                onClick={() => { setAuthMode('forgot'); setAuthError(''); setAuthMessage(''); }}
              >
                Recuperar senha
              </button>
            </div>

            {authMode === 'phone' && phoneAuthAvailable === true ? (
              <PhoneOtpAuthBox
                tenantSlug={tenantSlug}
                storeSlug={storeSlug}
                initialName={deviceProfile?.name}
                initialPhone={deviceProfile?.phone}
                onAuthenticated={(consumer) => {
                  onSessionChange({ authenticated: true, consumer });
                }}
                onFallbackEmail={() => setAuthMode('login')}
              />
            ) : (
            <>
            {authError && <p role="alert" className="state">{authError}</p>}
            {authMessage && <p role="status" className="state ok">{authMessage}</p>}

            <form className="portal-form" onSubmit={(e) => void handleAuthSubmit(e)}>
              {authMode === 'register' && (
                <>
                  <label>
                    Nome completo *
                    <input value={fullName} onChange={(e) => setFullName(e.target.value)} required minLength={2} />
                  </label>
                  <label>
                    Telefone / WhatsApp (opcional)
                    <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="11999999999" />
                  </label>
                </>
              )}
              <label>
                E-mail *
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </label>
              {authMode !== 'forgot' && (
                <label>
                  Senha *
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={authMode === 'register' ? 8 : 1}
                  />
                </label>
              )}
              {authMode === 'register' && (
                <div className="portal-consents">
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={acceptPrivacy}
                      onChange={(e) => setAcceptPrivacy(e.target.checked)}
                      required
                    />
                    <span>Aceito o tratamento dos meus dados pessoais para pedidos e atendimento nesta conta (LGPD).</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={marketingOptIn}
                      onChange={(e) => setMarketingOptIn(e.target.checked)}
                    />
                    <span>Quero receber novidades e promoções por e-mail (opcional).</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={whatsappOptIn}
                      onChange={(e) => setWhatsappOptIn(e.target.checked)}
                    />
                    <span>Autorizo contato por WhatsApp sobre meus pedidos e benefícios (opcional).</span>
                  </label>
                </div>
              )}
              <button type="submit" className="primary full" disabled={authBusy}>
                {authBusy
                  ? 'Processando…'
                  : authMode === 'login'
                    ? 'Entrar na minha conta'
                    : authMode === 'register'
                      ? 'Criar minha conta'
                      : 'Enviar link de recuperação'}
              </button>
              <p className="hint">
                Você também pode continuar comprando como visitante sem criar conta. Contas de consumidor são isoladas do painel operacional da loja.
              </p>
            </form>
            </>
            )}
          </div>
        ) : (
          <div className="portal-body">
            <nav className="portal-nav" aria-label="Navegação do portal">
              {(
                [
                  ['orders', 'Pedidos'],
                  ['benefits', 'Cupons & Cashback'],
                  ['favorites', 'Favoritos'],
                  ['addresses', 'Endereços'],
                  ['profile', 'Perfil'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={tab === key ? 'portal-tab active' : 'portal-tab'}
                  onClick={() => {
                    setSelectedOrderDetail(null);
                    setPortalError('');
                    setPortalNotice('');
                    setTab(key);
                  }}
                >
                  {label}
                </button>
              ))}
            </nav>

            {portalError && <p role="alert" className="state">{portalError}</p>}
            {portalNotice && <p role="status" className="state ok">{portalNotice}</p>}
            {loadingTab && <p className="hint">Carregando…</p>}

            {tab === 'orders' && !selectedOrderDetail && ordersData && (
              <div className="portal-section">
                {ordersData.activeOrders.length > 0 && (
                  <>
                    <h3>Em andamento</h3>
                    <div className="portal-list">
                      {ordersData.activeOrders.map((o) => (
                        <article key={o.id} className="portal-card">
                          <div className="portal-card-head">
                            <strong>Pedido #{o.orderNumber}</strong>
                            <span className="pill">{OP_STATUS_LABEL[o.operationalStatus] || o.operationalStatus}</span>
                          </div>
                          <p className="hint">
                            {new Date(o.createdAt).toLocaleString('pt-BR')} · Total {money(o.totalCents)} · Pagamento {PAY_STATUS_LABEL[o.paymentStatus] || o.paymentStatus}
                          </p>
                          <div className="portal-card-actions">
                            <button type="button" className="secondary" onClick={() => void openOrderDetail(o.id)}>
                              Detalhes &amp; recibo
                            </button>
                            <Link className="secondary link-btn" href={`/order/${o.publicToken}`}>
                              Acompanhar ao vivo
                            </Link>
                          </div>
                        </article>
                      ))}
                    </div>
                  </>
                )}

                <h3>Histórico nesta loja</h3>
                {ordersData.historyOrders.length === 0 && ordersData.activeOrders.length === 0 ? (
                  <p className="hint">Você ainda não fez pedidos autenticado nesta unidade.</p>
                ) : (
                  <div className="portal-list">
                    {ordersData.historyOrders.map((o) => (
                      <article key={o.id} className="portal-card">
                        <div className="portal-card-head">
                          <strong>Pedido #{o.orderNumber}</strong>
                          <span className="pill">{OP_STATUS_LABEL[o.operationalStatus] || o.operationalStatus}</span>
                        </div>
                        <p className="hint">
                          {new Date(o.createdAt).toLocaleString('pt-BR')} · {money(o.totalCents)} · Pagamento {PAY_STATUS_LABEL[o.paymentStatus] || o.paymentStatus}
                        </p>
                        <div className="portal-card-actions">
                          <button type="button" className="secondary" onClick={() => void openOrderDetail(o.id)}>
                            Detalhes
                          </button>
                          <button type="button" className="primary" onClick={() => void handleRebuy(o.id)}>
                            Pedir novamente
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}

                {pendingGuestClaim && (profile?.phoneVerified || session.consumer.phoneVerified) && (
                  <div className="portal-card" data-testid="pending-guest-claim-card">
                    <div className="portal-card-head">
                      <strong>
                        Pedido recente {pendingGuestClaim.orderNumber ? `#${pendingGuestClaim.orderNumber}` : ''}
                      </strong>
                      <span className="pill">Visitante</span>
                    </div>
                    <p className="hint">
                      Encontramos o pedido feito neste aparelho. Vincule à sua conta com um clique.
                    </p>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        void (async () => {
                          setPortalError('');
                          setPortalNotice('');
                          try {
                            await consumerApiFetch(`${storePrefix}/orders/claim`, {
                              method: 'POST',
                              body: JSON.stringify({
                                publicToken: pendingGuestClaim.publicToken,
                                claimProof: pendingGuestClaim.claimProof,
                              }),
                            });
                            sessionStorage.removeItem(`pedehub_last_guest_claim_${tenantSlug}_${storeSlug}`);
                            setPendingGuestClaim(null);
                            setPortalNotice('Pedido vinculado à sua conta!');
                            await loadTabContent();
                          } catch (err) {
                            setPortalError(
                              err instanceof Error ? err.message : 'Não foi possível vincular o pedido.',
                            );
                          }
                        })();
                      }}
                    >
                      Vincular pedido à minha conta
                    </button>
                  </div>
                )}
              </div>
            )}

            {tab === 'orders' && selectedOrderDetail && (
              <div className="portal-section">
                <button type="button" className="link" onClick={() => setSelectedOrderDetail(null)}>
                  ← Voltar aos pedidos
                </button>
                <div className="portal-card">
                  <div className="portal-card-head">
                    <h3>Pedido #{selectedOrderDetail.orderNumber}</h3>
                    <span className="pill">
                      {OP_STATUS_LABEL[selectedOrderDetail.operationalStatus] || selectedOrderDetail.operationalStatus}
                    </span>
                  </div>
                  <p className="hint">
                    Criado em {new Date(selectedOrderDetail.createdAt).toLocaleString('pt-BR')} · {selectedOrderDetail.fulfillmentType === 'delivery' ? 'Entrega' : 'Retirada'}
                  </p>
                  <ul className="portal-items-list">
                    {selectedOrderDetail.items.map((it: any) => (
                      <li key={it.id} className="portal-order-item-row">
                        <div>
                          <span>{it.quantity}× {it.productName} ({it.variantName})</span>
                          {Array.isArray(it.comboComponents) && it.comboComponents.length > 0 && (
                            <div className="hint">
                              {it.comboComponents.map((c: any, ci: number) => (
                                <div key={ci}>
                                  • {c.productName}{c.variantName ? ` (${c.variantName})` : ''}
                                  {Array.isArray(c.modifiers) && c.modifiers.length > 0
                                    ? ` — ${c.modifiers.map((m: any) => `${m.quantity}× ${m.optionName}`).join(', ')}`
                                    : ''}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                        <strong>{money(it.totalCents)}</strong>
                      </li>
                    ))}
                  </ul>
                  {rebuyBlockedItems.length > 0 && (
                    <div className="portal-card">
                      <strong>Itens que exigem nova configuração ou estão indisponíveis:</strong>
                      {rebuyBlockedItems.map((u, ui) => (
                        <div key={ui} className="portal-card-head">
                          <div>
                            <p><strong>{u.productName}</strong></p>
                            <small className="hint">{u.reason}</small>
                          </div>
                          {u.reconfigurable && u.productId && (
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => {
                                onOpenProduct(u.productId!);
                                onClose();
                              }}
                            >
                              Configurar novamente
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="portal-totals">
                    <div><span>Subtotal</span><span>{money(selectedOrderDetail.subtotalCents)}</span></div>
                    {selectedOrderDetail.deliveryFeeCents > 0 && (
                      <div><span>Entrega</span><span>{money(selectedOrderDetail.deliveryFeeCents)}</span></div>
                    )}
                    {selectedOrderDetail.discountCents > 0 && (
                      <div><span>Desconto</span><span>-{money(selectedOrderDetail.discountCents)}</span></div>
                    )}
                    <div className="total-line"><strong>Total</strong><strong>{money(selectedOrderDetail.totalCents)}</strong></div>
                  </div>
                  <div className="portal-finance-box">
                    <p><strong>Pagamento:</strong> {selectedOrderDetail.paymentMethod.toUpperCase()} · Status: {PAY_STATUS_LABEL[selectedOrderDetail.paymentStatus] || selectedOrderDetail.paymentStatus}</p>
                    {selectedOrderDetail.financial?.refundedCents > 0 && (
                      <p><strong>Valor estornado:</strong> {money(selectedOrderDetail.financial.refundedCents)}</p>
                    )}
                    {selectedOrderDetail.financial?.nonFiscalReceipt?.available && (
                      <p className="hint">{selectedOrderDetail.financial.nonFiscalReceipt.legalNote}</p>
                    )}
                  </div>
                  <div className="portal-card-actions">
                    <button type="button" className="primary" onClick={() => void handleRebuy(selectedOrderDetail.id)}>
                      Pedir novamente (revalidar)
                    </button>
                    <Link className="secondary link-btn" href={`/order/${selectedOrderDetail.publicToken}`}>
                      Rastreio público
                    </Link>
                  </div>
                </div>

                {selectedOrderDetail.review ? (
                  <div className="portal-card">
                    <strong>Sua avaliação: {'★'.repeat(selectedOrderDetail.review.rating)} ({selectedOrderDetail.review.rating}/5)</strong>
                    {selectedOrderDetail.review.comment && <p className="hint">{selectedOrderDetail.review.comment}</p>}
                  </div>
                ) : selectedOrderDetail.canReview ? (
                  <form className="portal-subform" onSubmit={(e) => void handleSubmitReview(e)}>
                    <h4>Avaliar pedido entregue</h4>
                    <label>
                      Nota (1 a 5)
                      <select value={reviewRating} onChange={(e) => setReviewRating(Number(e.target.value))}>
                        {[5, 4, 3, 2, 1].map((n) => (
                          <option key={n} value={n}>{n} estrela{n > 1 ? 's' : ''}</option>
                        ))}
                      </select>
                    </label>
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="Conte como foi seu pedido (opcional)"
                    />
                    <button type="submit" className="primary">Enviar avaliação</button>
                  </form>
                ) : null}

                <form className="portal-subform" onSubmit={(e) => void handleCreateAfterSales(e, selectedOrderDetail.id)}>
                  <h4>Solicitar cancelamento ou suporte do pedido</h4>
                  <p className="hint">Solicitações são analisadas pela loja; estornos nunca são aprovados automaticamente.</p>
                  <select
                    value={afterSalesType}
                    onChange={(e) => setAfterSalesType(e.target.value as any)}
                  >
                    <option value="support">Suporte / Dúvida sobre o pedido</option>
                    {selectedOrderDetail.operationalStatus !== 'delivered' && selectedOrderDetail.operationalStatus !== 'canceled' && (
                      <option value="cancellation_request">Solicitar cancelamento</option>
                    )}
                    <option value="refund_inquiry">Dúvida sobre pagamento / estorno</option>
                  </select>
                  <input
                    value={afterSalesSubject}
                    onChange={(e) => setAfterSalesSubject(e.target.value)}
                    placeholder="Assunto"
                    required
                  />
                  <textarea
                    rows={2}
                    value={afterSalesMessage}
                    onChange={(e) => setAfterSalesMessage(e.target.value)}
                    placeholder="Descreva sua solicitação..."
                    required
                  />
                  <button type="submit" className="secondary">Enviar solicitação</button>
                </form>
              </div>
            )}

            {tab === 'benefits' && benefitsData && (
              <div className="portal-section">
                <p className="hint policy-note">{benefitsData.policy?.note}</p>

                <div className="portal-stats-grid">
                  <div className="portal-stat">
                    <small>Cashback disponível</small>
                    <strong>{money(benefitsData.cashback?.balanceCents ?? 0)}</strong>
                    {benefitsData.cashback?.expiringSoonCents > 0 && (
                      <span className="hint">{money(benefitsData.cashback.expiringSoonCents)} expira em breve</span>
                    )}
                  </div>
                  <div className="portal-stat">
                    <small>Pontos de fidelidade</small>
                    <strong>{benefitsData.loyalty?.pointsBalance ?? 0} pts</strong>
                    {benefitsData.loyalty?.enabled && (
                      <span className="hint">{benefitsData.loyalty.pointsPerReal} pt / R$ 1,00</span>
                    )}
                  </div>
                </div>

                <h3>Cupons da loja</h3>
                {(benefitsData.coupons ?? []).length === 0 ? (
                  <p className="hint">Nenhum cupom ativo no momento.</p>
                ) : (
                  <div className="portal-list">
                    {benefitsData.coupons.map((c: any) => (
                      <div key={c.id} className="portal-card">
                        <div className="portal-card-head">
                          <strong>{c.code}</strong>
                          <span className="pill">
                            {c.discountType === 'percentage' ? `${c.discountValue}% OFF` : `${money(c.discountValue)} OFF`}
                          </span>
                        </div>
                        <p className="hint">{c.name}{c.minOrderCents > 0 ? ` · Mín. ${money(c.minOrderCents)}` : ''}</p>
                        {onApplyCouponFromPortal && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => {
                              onApplyCouponFromPortal(c.code);
                              onClose();
                            }}
                          >
                            Usar no checkout
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {benefitsData.loyalty?.enabled && (benefitsData.loyalty?.rewards ?? []).length > 0 && (
                  <>
                    <h3>Recompensas</h3>
                    <div className="portal-list">
                      {benefitsData.loyalty.rewards.map((r: any) => (
                        <div key={r.id} className="portal-card">
                          <div className="portal-card-head">
                            <strong>{r.name}</strong>
                            <span className="pill">{r.pointsCost} pts</span>
                          </div>
                          <p className="hint">Desconto de {money(r.discountCents)} · {r.redeemable ? 'Disponível para resgate no checkout!' : `Faltam ${Math.max(0, r.pointsCost - (benefitsData.loyalty?.pointsBalance ?? 0))} pts`}</p>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {(benefitsData.cashback?.history ?? []).length > 0 && (
                  <>
                    <h3>Extrato de cashback</h3>
                    <div className="portal-list">
                      {benefitsData.cashback.history.slice(0, 10).map((tx: any) => (
                        <div key={tx.id} className="portal-tx-row">
                          <span>{tx.description || tx.type}</span>
                          <strong>{tx.type === 'earn' ? '+' : '-'}{money(tx.amountCents)}</strong>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {tab === 'favorites' && (
              <div className="portal-section">
                <h3>Seus favoritos nesta loja</h3>
                {favoritesData.length === 0 ? (
                  <p className="hint">Toque no coração em qualquer produto do cardápio para salvar aqui.</p>
                ) : (
                  <div className="portal-list">
                    {favoritesData.map((fav) => (
                      <div key={fav.productId} className="portal-card">
                        <div className="portal-card-head">
                          <strong>{fav.name}</strong>
                          <span>{fav.available && fav.minPriceCents !== null ? money(fav.minPriceCents) : 'Indisponível'}</span>
                        </div>
                        <div className="portal-card-actions">
                          <button
                            type="button"
                            className="primary"
                            disabled={!fav.available}
                            onClick={() => {
                              onClose();
                              onOpenProduct(fav.productId);
                            }}
                          >
                            Escolher item
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => {
                              void consumerApiFetch(`${storePrefix}/favorites/${fav.productId}`, { method: 'DELETE' }).then(() =>
                                loadTabContent(),
                              );
                            }}
                          >
                            Remover
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'addresses' && (
              <div className="portal-section">
                <h3>Endereços salvos</h3>
                {addresses.map((addr) => (
                  <div key={addr.id} className="portal-card">
                    <div className="portal-card-head">
                      <strong>{addr.label}</strong>
                      {addr.isDefault && <span className="pill">Padrão</span>}
                    </div>
                    <p className="hint">
                      {addr.street}, {addr.number} {addr.complement ? `(${addr.complement})` : ''} · {addr.neighborhood} · {addr.city}/{addr.state} · CEP {addr.zipCode}
                    </p>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        void consumerApiFetch(`/customer-portal/addresses/${addr.id}`, { method: 'DELETE' }).then(() =>
                          loadTabContent(),
                        );
                      }}
                    >
                      Excluir
                    </button>
                  </div>
                ))}

                <form className="portal-subform" onSubmit={(e) => void handleAddAddress(e)}>
                  <h4>Adicionar novo endereço</h4>
                  <input value={addrLabel} onChange={(e) => setAddrLabel(e.target.value)} placeholder="Apelido (Casa, Trabalho)" required />
                  <input value={addrZip} onChange={(e) => setAddrZip(e.target.value)} placeholder="CEP (8 dígitos)" required />
                  <input value={addrStreet} onChange={(e) => setAddrStreet(e.target.value)} placeholder="Rua / Logradouro" required />
                  <div className="row2">
                    <input value={addrNumber} onChange={(e) => setAddrNumber(e.target.value)} placeholder="Número" required />
                    <input value={addrComplement} onChange={(e) => setAddrComplement(e.target.value)} placeholder="Complemento" />
                  </div>
                  <input value={addrNeighborhood} onChange={(e) => setAddrNeighborhood(e.target.value)} placeholder="Bairro" required />
                  <div className="row2">
                    <input value={addrCity} onChange={(e) => setAddrCity(e.target.value)} placeholder="Cidade" required />
                    <input value={addrState} onChange={(e) => setAddrState(e.target.value.toUpperCase())} placeholder="UF (SP)" maxLength={2} required />
                  </div>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={addrDefault} onChange={(e) => setAddrDefault(e.target.checked)} />
                    <span>Definir como endereço padrão</span>
                  </label>
                  <button type="submit" className="primary">Salvar endereço</button>
                </form>
              </div>
            )}

            {tab === 'profile' && (
              <div className="portal-section">
                <form className="portal-subform" onSubmit={(e) => void handleSaveProfile(e)}>
                  <h3>Perfil e privacidade</h3>
                  {(profile?.email || session.consumer.email) && (
                    <p className="hint">E-mail: {profile?.email || session.consumer.email}</p>
                  )}
                  <label>
                    Nome completo
                    <input value={profName} onChange={(e) => setProfName(e.target.value)} minLength={2} />
                  </label>
                  {profile?.phoneVerified || session.consumer.phoneVerified ? (
                    <div className="portal-card" data-testid="verified-phone-readonly">
                      <div className="portal-card-head">
                        <strong>Celular verificado</strong>
                        <span className="pill">Confirmado</span>
                      </div>
                      <p className="hint">
                        {formatBrazilianPhoneMask(profile?.phone || session.consumer.phone || '')}
                      </p>
                      {phoneAuthAvailable === true && !showChangeVerifiedPhone && (
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            setShowChangeVerifiedPhone(true);
                            setLinkStep('idle');
                            setLinkPhone('');
                            setLinkCode('');
                          }}
                        >
                          Trocar celular verificado
                        </button>
                      )}
                    </div>
                  ) : (
                    <label>
                      Telefone de contato (não verificado)
                      <input
                        value={profPhone}
                        onChange={(e) => setProfPhone(formatBrazilianPhoneMask(e.target.value))}
                        placeholder="(11) 99999-9999"
                      />
                    </label>
                  )}
                  <label className="checkbox-row">
                    <input type="checkbox" checked={profMarketing} onChange={(e) => setProfMarketing(e.target.checked)} />
                    <span>Receber ofertas e cupons por e-mail</span>
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={profWhatsapp} onChange={(e) => setProfWhatsapp(e.target.checked)} />
                    <span>Receber atualizações por WhatsApp</span>
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={profPush} onChange={(e) => setProfPush(e.target.checked)} />
                    <span>Consentir notificações futuras quando disponíveis</span>
                  </label>
                  <button type="submit" className="primary">Salvar preferências</button>
                </form>

                <form className="portal-subform" onSubmit={(e) => void handleCreateAfterSales(e)}>
                  <h4>Suporte da loja</h4>
                  <input
                    value={afterSalesSubject}
                    onChange={(e) => setAfterSalesSubject(e.target.value)}
                    placeholder="Assunto do atendimento"
                    required
                  />
                  <textarea
                    rows={2}
                    value={afterSalesMessage}
                    onChange={(e) => setAfterSalesMessage(e.target.value)}
                    placeholder="Como podemos ajudar?"
                    required
                  />
                  <button type="submit" className="secondary">Enviar mensagem à loja</button>
                </form>

                {afterSalesList.length > 0 && (
                  <div className="portal-list">
                    <h4>Minhas solicitações</h4>
                    {afterSalesList.map((s) => (
                      <div key={s.id} className="portal-card">
                        <div className="portal-card-head">
                          <strong>{s.subject}</strong>
                          <span className="pill">{s.status}</span>
                        </div>
                        <p className="hint">{s.message}</p>
                        {s.merchantResponse && (
                          <p className="state ok"><strong>Resposta da loja:</strong> {s.merchantResponse}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {phoneAuthAvailable === true &&
                  (!(profile?.phoneVerified || session.consumer.phoneVerified) || showChangeVerifiedPhone) && (
                  <div className="portal-subform" data-testid="link-phone-section">
                    <h4>
                      {profile?.phoneVerified || session.consumer.phoneVerified
                        ? 'Trocar celular verificado'
                        : 'Vincular celular pelo WhatsApp'}
                    </h4>
                    <p className="hint">
                      Associe um número verificado para entrar sem senha nas próximas compras.
                    </p>
                    {linkStep === 'idle' ? (
                      <div className="portal-form">
                        <input
                          type="tel"
                          inputMode="tel"
                          value={linkPhone}
                          onChange={(e) => setLinkPhone(formatBrazilianPhoneMask(e.target.value))}
                          placeholder="(11) 99999-9999"
                        />
                        <button
                          type="button"
                          className="secondary"
                          disabled={linkBusy || linkPhone.replace(/\D/g, '').length < 11}
                          onClick={() => {
                            void (async () => {
                              setLinkBusy(true);
                              setPortalError('');
                              setPortalNotice('');
                              try {
                                await consumerBffAuth('phone/link/send-otp', {
                                  phone: linkPhone,
                                  tenantSlug,
                                  storeSlug,
                                });
                                setLinkStep('code');
                                setPortalNotice('Código enviado no seu WhatsApp!');
                              } catch (err) {
                                setPortalError(err instanceof Error ? err.message : 'Não foi possível enviar o código.');
                              } finally {
                                setLinkBusy(false);
                              }
                            })();
                          }}
                        >
                          {linkBusy ? 'Enviando…' : 'Enviar código no WhatsApp'}
                        </button>
                      </div>
                    ) : (
                      <div className="portal-form">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={linkCode}
                          onChange={(e) => setLinkCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="Código de 6 dígitos"
                        />
                        <button
                          type="button"
                          className="primary"
                          disabled={linkBusy || linkCode.length < 6}
                          onClick={() => {
                            void (async () => {
                              setLinkBusy(true);
                              setPortalError('');
                              setPortalNotice('');
                              try {
                                const res = await consumerBffAuth<{ linked: boolean; consumer: ConsumerProfile }>(
                                  'phone/link/verify-otp',
                                  {
                                    phone: linkPhone,
                                    code: linkCode,
                                    tenantSlug,
                                    storeSlug,
                                  },
                                );
                                if (res?.consumer) {
                                  setProfile(res.consumer);
                                  const nextSession: ConsumerSession = { authenticated: true, consumer: res.consumer };
                                  saveConsumerSession(nextSession, { bumpEpoch: false });
                                  onSessionChange(nextSession);
                                }
                                setLinkStep('idle');
                                setLinkCode('');
                                setShowChangeVerifiedPhone(false);
                                setPortalNotice('Celular verificado e vinculado à sua conta!');
                              } catch (err) {
                                setPortalError(err instanceof Error ? err.message : 'Código inválido ou expirado.');
                              } finally {
                                setLinkBusy(false);
                              }
                            })();
                          }}
                        >
                          {linkBusy ? 'Verificando…' : 'Confirmar número'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {session.consumer.email && (
                  <form className="portal-subform" onSubmit={(e) => void handleUpdatePassword(e)}>
                  <h4>{recoveryMode ? 'Definir nova senha (recuperação)' : 'Alterar senha'}</h4>
                  {!recoveryMode && (
                    <input
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Senha atual"
                      required
                    />
                  )}
                  <input
                    type="password"
                    minLength={8}
                    maxLength={128}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Nova senha (mínimo 8 caracteres)"
                    required
                  />
                  <button type="submit" className="secondary">Atualizar senha</button>
                </form>
                )}

                <button type="button" className="secondary full" onClick={() => void handleLogout('local')}>
                  Sair deste dispositivo
                </button>
                <button type="button" className="secondary full" onClick={() => void handleLogout('global')}>
                  Encerrar todas as sessões
                </button>

                {!confirmDeactivate ? (
                  <button type="button" className="secondary full" onClick={() => setConfirmDeactivate(true)}>
                    Excluir e anonimizar minha conta
                  </button>
                ) : (
                  <div className="portal-card">
                    <p className="hint">
                      Seus endereços e favoritos serão removidos e seus dados pessoais serão anonimizados, preservando apenas registros legais/fiscais de pedidos já realizados.
                    </p>
                    <div className="choice-row">
                      <button type="button" className="primary" onClick={() => void handleDeactivateAccount()}>
                        Confirmar exclusão definitiva
                      </button>
                      <button type="button" className="secondary" onClick={() => setConfirmDeactivate(false)}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}

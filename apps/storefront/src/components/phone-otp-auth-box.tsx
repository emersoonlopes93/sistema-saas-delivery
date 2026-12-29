'use client';

import { useEffect, useState } from 'react';
import {
  consumerBffAuth,
  formatBrazilianPhoneMask,
  type ConsumerProfile,
} from '@/lib/consumer-session';

export interface PhoneOtpAuthResult {
  claimedOrder?: Record<string, unknown> | null;
  claimOrderError?: string | null;
}

export function PhoneOtpAuthBox({
  tenantSlug,
  storeSlug,
  initialPhone = '',
  initialName = '',
  claimOrder,
  submitLabel = 'Confirmar código e entrar',
  onAuthenticated,
  onFallbackEmail,
}: {
  tenantSlug: string;
  storeSlug: string;
  initialPhone?: string;
  initialName?: string;
  claimOrder?: { publicToken: string; claimProof: string } | null;
  submitLabel?: string;
  onAuthenticated: (consumer: ConsumerProfile, result?: PhoneOtpAuthResult) => void;
  onFallbackEmail?: () => void;
}) {
  const [phone, setPhone] = useState(() => (initialPhone ? formatBrazilianPhoneMask(initialPhone) : ''));
  const [code, setCode] = useState('');
  const [fullName, setFullName] = useState(initialName);
  const [acceptPrivacy, setAcceptPrivacy] = useState(false);
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    if (initialPhone && !phone) {
      setPhone(formatBrazilianPhoneMask(initialPhone));
    }
  }, [initialPhone, phone]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const phoneDigitsLen = phone.replace(/\D/g, '').length;

  const handleSendCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    if (!acceptPrivacy) {
      setError('Confirme ciência da política de privacidade para receber o código.');
      return;
    }
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const res = await consumerBffAuth<{ sent: boolean; retryAfterSeconds?: number; message?: string }>(
        'phone/send-otp',
        {
          phone,
          tenantSlug,
          storeSlug,
          acceptPrivacy: true,
        },
      );
      if (!res?.sent) {
        setError('Não foi possível confirmar o envio do código agora. Você pode continuar como visitante.');
        return;
      }
      setStep('code');
      setCooldown(res.retryAfterSeconds ?? 60);
      setInfo(res.message || 'Código de 6 dígitos enviado para o seu WhatsApp.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o código agora. Você pode continuar como visitante.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setBusy(true);
    setError('');
    try {
      const res = await consumerBffAuth<{
        authenticated: boolean;
        consumer: ConsumerProfile;
        claimedOrder?: Record<string, unknown> | null;
        claimOrderError?: string | null;
      }>('phone/verify-otp', {
        phone,
        tenantSlug,
        storeSlug,
        code: code.replace(/\D/g, '').slice(0, 6),
        ...(fullName.trim().length >= 2 ? { fullName: fullName.trim() } : {}),
        ...(claimOrder ? { claimOrder } : {}),
      });
      if (res?.authenticated && res?.consumer) {
        onAuthenticated(res.consumer, {
          claimedOrder: res.claimedOrder ?? null,
          claimOrderError: res.claimOrderError ?? null,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Código inválido ou expirado.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="portal-phone-auth" data-testid="phone-otp-auth-box">
      {error && (
        <p role="alert" className="state">
          {error}
        </p>
      )}
      {info && (
        <p role="status" className="state ok">
          {info}
        </p>
      )}

      {step === 'phone' ? (
        <form className="portal-form" onSubmit={(e) => void handleSendCode(e)}>
          <label>
            Celular com DDD (WhatsApp) *
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(formatBrazilianPhoneMask(e.target.value))}
              placeholder="(11) 99999-9999"
              required
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={acceptPrivacy}
              onChange={(e) => setAcceptPrivacy(e.target.checked)}
              required
            />
            <span>
              Concordo com a Política de Privacidade para criar ou acessar minha conta. O código no WhatsApp é exclusivo para verificação de acesso (sem mensagens promocionais).
            </span>
          </label>
          <button
            type="submit"
            className="primary full"
            disabled={busy || !acceptPrivacy || phoneDigitsLen < 11}
          >
            {busy ? 'Enviando código…' : 'Receber código no WhatsApp'}
          </button>
          <p className="hint">
            Enviaremos um código de 6 dígitos no seu WhatsApp. Não precisa criar senha.
          </p>
        </form>
      ) : (
        <form className="portal-form" onSubmit={(e) => void handleVerifyCode(e)}>
          <label>
            Código de 6 dígitos *
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              required
            />
          </label>
          {!initialName && (
            <label>
              Seu nome (opcional)
              <input
                type="text"
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Como prefere ser chamado"
                maxLength={160}
              />
            </label>
          )}
          <button type="submit" className="primary full" disabled={busy || code.length < 6}>
            {busy ? 'Verificando…' : submitLabel}
          </button>
          <div className="portal-card-actions" style={{ justifyContent: 'space-between' }}>
            <button
              type="button"
              className="link"
              disabled={busy || cooldown > 0}
              onClick={() => void handleSendCode()}
            >
              {cooldown > 0 ? `Reenviar em ${cooldown}s` : 'Reenviar código'}
            </button>
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => {
                setStep('phone');
                setCode('');
                setError('');
                setInfo('');
              }}
            >
              Trocar número
            </button>
          </div>
        </form>
      )}

      {onFallbackEmail && (
        <div style={{ marginTop: 8, textAlign: 'center' }}>
          <button type="button" className="link" onClick={onFallbackEmail}>
            Já tenho conta com e-mail e senha
          </button>
        </div>
      )}
    </div>
  );
}

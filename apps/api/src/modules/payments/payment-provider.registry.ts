import { Injectable } from '@nestjs/common';
import type { PixPaymentProvider } from '@saas/contracts';
import {
  createDisabledPixProvider,
  PREFERRED_PAYMENT_PROVIDER_CODE,
} from '@saas/contracts';
import { MercadoPagoPixProvider } from './mercado-pago.pix.provider.js';

@Injectable()
export class PaymentProviderRegistry {
  private readonly providers = new Map<string, PixPaymentProvider>();

  constructor() {
    this.register(new MercadoPagoPixProvider());
  }

  register(provider: PixPaymentProvider): void {
    this.providers.set(provider.code, provider);
  }

  getPreferredCode(): string {
    return PREFERRED_PAYMENT_PROVIDER_CODE;
  }

  getProvider(providerCode?: string | null): PixPaymentProvider {
    const code = (providerCode || PREFERRED_PAYMENT_PROVIDER_CODE).trim();
    return this.providers.get(code) ?? createDisabledPixProvider(code);
  }

  getMercadoPagoProvider(): MercadoPagoPixProvider {
    const provider = this.providers.get('mercado_pago');
    if (provider instanceof MercadoPagoPixProvider) {
      return provider;
    }
    return new MercadoPagoPixProvider();
  }

  listRegisteredCodes(): string[] {
    return Array.from(this.providers.keys());
  }
}

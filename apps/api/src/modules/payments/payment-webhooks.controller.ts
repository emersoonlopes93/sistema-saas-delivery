import {
  Controller,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { PixPaymentsService } from './pix-payments.service.js';

@Controller('public/payments/webhooks')
export class PaymentWebhooksController {
  constructor(private readonly pixPayments: PixPaymentsService) {}

  private extractRawBody(req: RawBodyRequest<Request>): string {
    if (req.rawBody instanceof Buffer) {
      return req.rawBody.toString('utf8');
    }
    if (typeof req.rawBody === 'string') {
      return req.rawBody;
    }
    return JSON.stringify(req.body ?? {});
  }

  @Post('mercado-pago')
  @HttpCode(200)
  async receiveMercadoPagoWebhook(
    @Headers('x-signature') xSignature: string | undefined,
    @Headers('x-request-id') xRequestId: string | undefined,
    @Query() query: Record<string, string | undefined>,
    @Req() req: RawBodyRequest<Request>,
  ) {
    return this.pixPayments.ingestMercadoPagoWebhook({
      rawBody: this.extractRawBody(req),
      headers: {
        'x-signature': xSignature,
        'x-request-id': xRequestId,
      },
      query,
    });
  }
}

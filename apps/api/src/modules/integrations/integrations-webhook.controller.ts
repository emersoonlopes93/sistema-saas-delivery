import {
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { IntegrationsService } from './integrations.service.js';

@Controller('public/integrations/99food')
export class IntegrationsWebhookController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Post('webhook/:connectionId')
  @HttpCode(200)
  async receiveWebhook(
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Headers('x-99food-signature') nine9Sig: string | undefined,
    @Headers('didi-header-sign') didiSig: string | undefined,
    @Headers('x-signature') genericSig: string | undefined,
    @Headers('x-99food-timestamp') nine9Ts: string | undefined,
    @Headers('x-timestamp') genericTs: string | undefined,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const rawBody =
      req.rawBody instanceof Buffer
        ? req.rawBody.toString('utf8')
        : typeof req.rawBody === 'string'
          ? req.rawBody
          : JSON.stringify(req.body ?? {});

    return this.integrations.ingest99FoodWebhook({
      connectionId,
      rawBody,
      signatureHeader: nine9Sig ?? genericSig,
      didiSignatureHeader: didiSig,
      timestampHeader: nine9Ts ?? genericTs,
      body: req.body,
    });
  }
}


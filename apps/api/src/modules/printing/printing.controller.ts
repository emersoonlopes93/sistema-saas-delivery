import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  createAndroidAgentBootstrapSchema,
  createPrintAgentSchema,
  enqueueCashClosurePrintSchema,
  enqueueOrderPrintSchema,
  printJobsQuerySchema,
  reprintJobSchema,
  resolveIndeterminateJobSchema,
  setAgentPrintersSchema,
  upsertStorePrinterSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PrintingService } from './printing.service.js';

@Controller('printing')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('orders')
export class PrintingController {
  constructor(private readonly printing: PrintingService) {}

  @Get('printers')
  @RequirePermissions(Permissions.PRINTING_VIEW)
  listPrinters(@Req() req: any) {
    return this.printing.listPrinters(req.tenant.id, req.store.id);
  }

  @Post('printers')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  createPrinter(@Req() req: any, @Body() body: unknown) {
    const parsed = upsertStorePrinterSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Configuração de impressora inválida: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.createPrinter(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Put('printers/:printerId')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  updatePrinter(
    @Req() req: any,
    @Param('printerId', ParseUUIDPipe) printerId: string,
    @Body() body: unknown,
  ) {
    const parsed = upsertStorePrinterSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Configuração de impressora inválida: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.updatePrinter(
      req.tenant.id,
      req.store.id,
      printerId,
      req.user.id,
      parsed.data,
    );
  }

  @Delete('printers/:printerId')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  deletePrinter(@Req() req: any, @Param('printerId', ParseUUIDPipe) printerId: string) {
    return this.printing.deletePrinter(req.tenant.id, req.store.id, printerId, req.user.id);
  }

  @Post('printers/:printerId/test')
  @RequirePermissions(Permissions.PRINTING_PRINT)
  testPrinter(@Req() req: any, @Param('printerId', ParseUUIDPipe) printerId: string) {
    return this.printing.enqueueTestPrint(req.tenant.id, req.store.id, printerId, req.user.id);
  }

  @Get('agents')
  @RequirePermissions(Permissions.PRINTING_VIEW)
  listAgents(@Req() req: any) {
    return this.printing.listAgents(req.tenant.id, req.store.id);
  }

  @Post('agents')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  createAgent(@Req() req: any, @Body() body: unknown) {
    const parsed = createPrintAgentSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para agente local: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.createAgent(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Post('agents/:agentId/revoke')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  revokeAgent(@Req() req: any, @Param('agentId', ParseUUIDPipe) agentId: string) {
    return this.printing.revokeAgent(req.tenant.id, req.store.id, agentId, req.user.id);
  }

  @Post('agents/android-bootstrap')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  createAndroidBootstrap(@Req() req: any, @Body() body: unknown) {
    const parsed = createAndroidAgentBootstrapSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para pareamento Android: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.createAndroidAgentBootstrap(
      req.tenant.id,
      req.store.id,
      req.user.id,
      parsed.data,
    );
  }

  @Put('agents/:agentId/printers')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  setAgentPrinters(
    @Req() req: any,
    @Param('agentId', ParseUUIDPipe) agentId: string,
    @Body() body: unknown,
  ) {
    const parsed = setAgentPrintersSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Lista de impressoras inválida: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.setAgentPrinters(
      req.tenant.id,
      req.store.id,
      agentId,
      req.user.id,
      parsed.data.printerIds,
    );
  }

  @Get('jobs')
  @RequirePermissions(Permissions.PRINTING_VIEW)
  listJobs(
    @Req() req: any,
    @Query('status') status = 'all',
    @Query('destination') destination = 'all',
    @Query('limit') limit = '30',
    @Query('offset') offset = '0',
  ) {
    const parsed = printJobsQuerySchema.safeParse({ status, destination, limit, offset });
    if (!parsed.success) {
      throw new BadRequestException('Filtros inválidos para fila de impressão');
    }
    return this.printing.listJobs(req.tenant.id, req.store.id, parsed.data);
  }

  @Get('jobs/:jobId')
  @RequirePermissions(Permissions.PRINTING_VIEW)
  getJobDetail(@Req() req: any, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.printing.getJobDetail(req.tenant.id, req.store.id, jobId);
  }

  @Get('events')
  @RequirePermissions(Permissions.PRINTING_VIEW)
  listAuditEvents(@Req() req: any, @Query('limit') limit = '50') {
    const parsedLimit = Number(limit);
    return this.printing.listAuditEvents(
      req.tenant.id,
      req.store.id,
      Number.isFinite(parsedLimit) ? parsedLimit : 50,
    );
  }

  @Post('orders/:orderId/enqueue')
  @RequirePermissions(Permissions.PRINTING_PRINT)
  enqueueOrder(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: unknown,
  ) {
    const parsed = enqueueOrderPrintSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Parâmetros inválidos para impressão de pedido: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.enqueueOrderPrint(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      parsed.data,
    );
  }

  @Post('cash-sessions/:sessionId/enqueue')
  @RequirePermissions(Permissions.PRINTING_PRINT)
  enqueueCashClosure(
    @Req() req: any,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: unknown,
  ) {
    const parsed = enqueueCashClosurePrintSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Parâmetros inválidos para impressão de fechamento: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.enqueueCashClosurePrint(
      req.tenant.id,
      req.store.id,
      sessionId,
      req.user.id,
      parsed.data,
    );
  }

  @Post('jobs/:jobId/reprint')
  @RequirePermissions(Permissions.PRINTING_PRINT)
  reprintJob(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const parsed = reprintJobSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Parâmetros inválidos para reimpressão: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.reprintJob(req.tenant.id, req.store.id, jobId, req.user.id, parsed.data);
  }

  @Post('jobs/:jobId/retry')
  @RequirePermissions(Permissions.PRINTING_PRINT)
  retryJob(@Req() req: any, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.printing.retryFailedJob(req.tenant.id, req.store.id, jobId, req.user.id);
  }

  @Post('jobs/:jobId/resolve-indeterminate')
  @RequirePermissions(Permissions.PRINTING_MANAGE)
  resolveIndeterminateJob(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const parsed = resolveIndeterminateJobSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Parâmetros inválidos para resolução de resultado indeterminado: ' +
          parsed.error.issues[0]?.message,
      );
    }
    return this.printing.resolveIndeterminateJob(
      req.tenant.id,
      req.store.id,
      jobId,
      req.user.id,
      parsed.data,
    );
  }

  @Post('jobs/:jobId/cancel')
  @RequirePermissions(Permissions.PRINTING_PRINT)
  cancelJob(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const reason =
      body && typeof body === 'object' && typeof (body as any).reason === 'string'
        ? (body as any).reason.trim().slice(0, 180)
        : undefined;
    return this.printing.cancelJob(req.tenant.id, req.store.id, jobId, req.user.id, reason);
  }
}

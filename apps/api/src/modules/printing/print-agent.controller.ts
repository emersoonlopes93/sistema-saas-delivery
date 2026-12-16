import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  agentAuthorizeDispatchSchema,
  agentClaimJobsSchema,
  agentCompleteJobSchema,
  agentFailJobSchema,
  agentHeartbeatSchema,
  agentReconcileCompletionSchema,
  agentRenewLeaseSchema,
} from '@saas/contracts';
import { PrintAgentGuard } from './print-agent.guard.js';
import { PrintingService } from './printing.service.js';

@Controller('print-agent')
@UseGuards(PrintAgentGuard)
export class PrintAgentController {
  constructor(private readonly printing: PrintingService) {}

  @Get('status')
  getStatus(@Req() req: any) {
    return this.printing.getAgentStatus(req.printAgent);
  }

  @Post('heartbeat')
  heartbeat(@Req() req: any, @Body() body: unknown) {
    const parsed = agentHeartbeatSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados de heartbeat inválidos: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.heartbeatAgent(req.printAgent, parsed.data);
  }

  @Post('jobs/claim')
  claimJobs(@Req() req: any, @Body() body: unknown) {
    const parsed = agentClaimJobsSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Parâmetros de claim inválidos: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.claimJobsForAgent(req.printAgent, parsed.data);
  }

  @Post('jobs/:jobId/authorize-dispatch')
  authorizeDispatch(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const parsed = agentAuthorizeDispatchSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Payload de autorização de envio inválido: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.authorizeDispatchByAgent(req.printAgent, jobId, parsed.data);
  }

  @Post('jobs/:jobId/complete')
  completeJob(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const parsed = agentCompleteJobSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Payload de conclusão inválido: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.completeJobByAgent(req.printAgent, jobId, parsed.data);
  }

  @Post('jobs/:jobId/reconcile')
  reconcileJob(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const parsed = agentReconcileCompletionSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Payload de reconciliação inválido: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.reconcileJobByAgent(req.printAgent, jobId, parsed.data);
  }

  @Post('jobs/:jobId/renew')
  renewLease(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const parsed = agentRenewLeaseSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Payload de renovação de lease inválido: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.renewJobLeaseByAgent(req.printAgent, jobId, parsed.data);
  }

  @Post('jobs/:jobId/fail')
  failJob(
    @Req() req: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() body: unknown,
  ) {
    const parsed = agentFailJobSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Payload de falha inválido: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.printing.failJobByAgent(req.printAgent, jobId, parsed.data);
  }
}

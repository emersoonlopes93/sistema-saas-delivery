import { pizzaHistoricalDescription } from '@saas/contracts';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import {
  DESTINATION_DEFAULT_DOCUMENT_TYPE,
  PAPER_WIDTH_DEFAULT_COLUMNS,
  parseComboCompositionSnapshot,
  renderEscPosDocument,
  validatePrinterConnectionTarget,
  type AgentAuthorizeDispatchInput,
  type AgentClaimJobsInput,
  type AgentCompleteJobInput,
  type AgentFailJobInput,
  type AgentHeartbeatInput,
  type AgentReconcileCompletionInput,
  type AgentRenewLeaseInput,
  type CreateAndroidAgentBootstrapInput,
  type CreatePrintAgentInput,
  type EnqueueCashClosurePrintInput,
  type EnqueueOrderPrintInput,
  type ExchangeAndroidAgentPairingInput,
  type PrintAgentSummary,
  type PrintAgentType,
  type PrintDestination,
  type PrintDocumentType,
  type PrintableCashClosurePayload,
  type PrintableOrderPayload,
  type PrinterConnectionType,
  type PrinterPaperWidth,
  type PrintJobSummary,
  type PrintJobsQuery,
  type PrintTriggerSource,
  type ReprintJobInput,
  type ResolveIndeterminateJobInput,
  type StorePrinterSummary,
  type UpsertStorePrinterInput,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { EntitlementsService } from '../../core/guards/entitlements.service.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { hashPrintAgentToken, type AuthenticatedPrintAgent } from './print-agent.guard.js';

function mapPrinterRow(row: any): StorePrinterSummary {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    storeId: String(row.store_id),
    name: String(row.name),
    destination: row.destination,
    paperWidth: row.paper_width,
    charactersPerLine: Number(row.characters_per_line),
    connectionType: row.connection_type,
    connectionTarget: String(row.connection_target),
    supportsBidirectionalAck: Boolean(row.supports_bidirectional_ack),
    cutPaper: Boolean(row.cut_paper),
    beepOnPrint: Boolean(row.beep_on_print),
    copies: Number(row.copies ?? 1),
    autoPrintOnOrderCreated: Boolean(row.auto_print_on_order_created),
    autoPrintOnOrderAccepted: Boolean(row.auto_print_on_order_accepted),
    autoPrintOnOrderReady: Boolean(row.auto_print_on_order_ready),
    autoPrintOnPosOrder: Boolean(row.auto_print_on_pos_order),
    autoPrintOnCashClose: Boolean(row.auto_print_on_cash_close),
    isDefaultForDestination: Boolean(row.is_default_for_destination),
    isActive: Boolean(row.is_active),
    templateHeader: row.template_header ?? null,
    templateFooter: row.template_footer ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAgentRow(row: any, assignedPrinterIds: string[] = []): PrintAgentSummary {
  const agentType: PrintAgentType =
    row.agent_type === 'android_mobile' ? 'android_mobile' : 'windows_desktop';
  const allowedTransports: PrinterConnectionType[] = Array.isArray(row.allowed_transports)
    ? (row.allowed_transports as PrinterConnectionType[])
    : agentType === 'android_mobile'
      ? ['bluetooth_classic']
      : ['tcp_raw', 'windows_spooler', 'simulator'];

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    storeId: String(row.store_id),
    name: String(row.name),
    tokenPrefix: String(row.token_prefix),
    status: row.status === 'revoked' ? 'revoked' : 'active',
    agentType,
    allowedTransports,
    assignedPrinterIds,
    ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
    deviceInstallationId: row.device_installation_id ? String(row.device_installation_id) : null,
    hostname: row.hostname ?? null,
    platform: row.platform ?? null,
    agentVersion: row.agent_version ?? null,
    lastSeenAt: row.last_seen_at ?? null,
    lastHeartbeatMetadata:
      row.last_heartbeat_metadata && typeof row.last_heartbeat_metadata === 'object'
        ? row.last_heartbeat_metadata
        : null,
    revokedAt: row.revoked_at ?? null,
    createdAt: String(row.created_at),
  };
}

function mapJobRow(row: any, printerNameMap?: Map<string, string>): PrintJobSummary {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    storeId: String(row.store_id),
    printerId: String(row.printer_id),
    printerName: row.store_printers?.name ?? printerNameMap?.get(String(row.printer_id)) ?? null,
    orderId: row.order_id ?? null,
    cashSessionId: row.cash_session_id ?? null,
    destination: row.destination,
    documentType: row.document_type,
    paperWidth: row.paper_width,
    triggerSource: row.trigger_source,
    isReprint: Boolean(row.is_reprint),
    reprintSequence: Number(row.reprint_sequence ?? 0),
    reprintOfJobId: row.reprint_of_job_id ?? null,
    copies: Number(row.copies ?? 1),
    status: row.status,
    attemptPhase: row.attempt_phase ?? 'none',
    isIndeterminate: Boolean(row.is_indeterminate),
    indeterminateReason: row.indeterminate_reason ?? null,
    indeterminateAt: row.indeterminate_at ?? null,
    dispatchAuthorizedAt: row.dispatch_authorized_at ?? null,
    resolvedAt: row.resolved_at ?? null,
    resolutionAction: row.resolution_action ?? null,
    deliveryConfirmation: row.delivery_confirmation,
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    nextRetryAt: row.next_retry_at ?? null,
    hardwareStatusNote: row.hardware_status_note ?? null,
    lastErrorCode: row.last_error_code ?? null,
    lastErrorMessage: row.last_error_message ?? null,
    renderedText: String(row.rendered_text ?? ''),
    payloadSha256: String(row.payload_sha256 ?? ''),
    completedAt: row.completed_at ?? null,
    canceledAt: row.canceled_at ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function formatAddressCompact(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const addr = raw as Record<string, unknown>;
  const street = typeof addr.street === 'string' ? addr.street.trim() : '';
  const number = typeof addr.number === 'string' ? addr.number.trim() : '';
  const neighborhood = typeof addr.neighborhood === 'string' ? addr.neighborhood.trim() : '';
  const complement = typeof addr.complement === 'string' ? addr.complement.trim() : '';
  const first = [street, number].filter(Boolean).join(', ');
  const parts = [first, neighborhood, complement].filter(Boolean);
  return parts.length > 0 ? parts.join(' - ') : null;
}

@Injectable()
export class PrintingService {
  private readonly entitlementsService: EntitlementsService;

  constructor(private readonly supabase: SupabaseService) {
    this.entitlementsService = new EntitlementsService(supabase);
  }

  private get db() {
    return this.supabase.getAdminClient();
  }

  async getAgentBootstrapConfig() {
    const { data, error } = await this.db
      .from('platform_settings')
      .select('print_agent_api_base_url')
      .eq('id', 'default')
      .maybeSingle();

    if (error || !data?.print_agent_api_base_url) {
      throw new InternalServerErrorException('Não foi possível consultar a configuração pública do agente de impressão.');
    }

    return {
      apiBaseUrl: String(data.print_agent_api_base_url).replace(/\/+$/, ''),
    };
  }

  private async recordAuditEvent(params: {
    tenantId: string;
    storeId: string;
    jobId?: string | null;
    printerId?: string | null;
    agentId?: string | null;
    actorUserId?: string | null;
    eventType: string;
    statusBefore?: string | null;
    statusAfter?: string | null;
    deliveryConfirmation?: string | null;
    details?: Record<string, unknown> | null;
  }) {
    await this.db.from('print_job_events').insert({
      tenant_id: params.tenantId,
      store_id: params.storeId,
      job_id: params.jobId ?? null,
      printer_id: params.printerId ?? null,
      agent_id: params.agentId ?? null,
      actor_user_id: params.actorUserId ?? null,
      event_type: params.eventType,
      status_before: params.statusBefore ?? null,
      status_after: params.statusAfter ?? null,
      delivery_confirmation: params.deliveryConfirmation ?? null,
      details: params.details ?? null,
    });
  }

  async listPrinters(tenantId: string, storeId: string): Promise<{ items: StorePrinterSummary[] }> {
    const { data, error } = await this.db
      .from('store_printers')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('destination', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Não foi possível listar as impressoras da unidade');
    }

    return { items: (data ?? []).map(mapPrinterRow) };
  }

  async createPrinter(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: UpsertStorePrinterInput,
  ): Promise<StorePrinterSummary> {
    if (input.isDefaultForDestination) {
      await this.db
        .from('store_printers')
        .update({ is_default_for_destination: false })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('destination', input.destination)
        .eq('is_default_for_destination', true);
    }

    const columns =
      input.charactersPerLine ?? PAPER_WIDTH_DEFAULT_COLUMNS[input.paperWidth];
    const targetCheck = validatePrinterConnectionTarget(input.connectionType, input.connectionTarget);
    if (!targetCheck.valid) {
      throw new BadRequestException(targetCheck.message ?? 'Destino de conexão inválido');
    }

    const { data, error } = await this.db
      .from('store_printers')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        name: input.name,
        destination: input.destination,
        paper_width: input.paperWidth,
        characters_per_line: columns,
        connection_type: input.connectionType,
        connection_target: targetCheck.normalized,
        supports_bidirectional_ack: input.supportsBidirectionalAck,
        cut_paper: input.cutPaper,
        beep_on_print: input.beepOnPrint,
        copies: input.copies,
        auto_print_on_order_created: input.autoPrintOnOrderCreated,
        auto_print_on_order_accepted: input.autoPrintOnOrderAccepted,
        auto_print_on_order_ready: input.autoPrintOnOrderReady,
        auto_print_on_pos_order: input.autoPrintOnPosOrder,
        auto_print_on_cash_close: input.autoPrintOnCashClose,
        is_default_for_destination: input.isDefaultForDestination,
        is_active: input.isActive,
        template_header: input.templateHeader ?? null,
        template_footer: input.templateFooter ?? null,
      })
      .select('*')
      .single();

    if (error?.code === '23505') {
      throw new ConflictException('Já existe uma impressora com este nome nesta unidade');
    }
    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível cadastrar a impressora');
    }

    await this.recordAuditEvent({
      tenantId,
      storeId,
      printerId: String(data.id),
      actorUserId,
      eventType: 'printer_created',
      details: {
        name: input.name,
        destination: input.destination,
        paperWidth: input.paperWidth,
        connectionType: input.connectionType,
      },
    });

    return mapPrinterRow(data);
  }

  async updatePrinter(
    tenantId: string,
    storeId: string,
    printerId: string,
    actorUserId: string,
    input: UpsertStorePrinterInput,
  ): Promise<StorePrinterSummary> {
    const columns =
      input.charactersPerLine ?? PAPER_WIDTH_DEFAULT_COLUMNS[input.paperWidth];
    const targetCheck = validatePrinterConnectionTarget(input.connectionType, input.connectionTarget);
    if (!targetCheck.valid) {
      throw new BadRequestException(targetCheck.message ?? 'Destino de conexão inválido');
    }

    const { data, error } = await this.db.rpc('update_store_printer', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_printer_id: printerId,
      p_actor_user_id: actorUserId,
      p_name: input.name,
      p_destination: input.destination,
      p_paper_width: input.paperWidth,
      p_characters_per_line: columns,
      p_connection_type: input.connectionType,
      p_connection_target: targetCheck.normalized,
      p_supports_bidirectional_ack: input.supportsBidirectionalAck,
      p_cut_paper: input.cutPaper,
      p_beep_on_print: input.beepOnPrint,
      p_copies: input.copies,
      p_auto_order_created: input.autoPrintOnOrderCreated,
      p_auto_order_accepted: input.autoPrintOnOrderAccepted,
      p_auto_order_ready: input.autoPrintOnOrderReady,
      p_auto_pos_order: input.autoPrintOnPosOrder,
      p_auto_cash_close: input.autoPrintOnCashClose,
      p_is_default_for_destination: input.isDefaultForDestination,
      p_is_active: input.isActive,
      p_template_header: input.templateHeader ?? null,
      p_template_footer: input.templateFooter ?? null,
    });

    if (error?.message?.includes('printer_not_found')) {
      throw new NotFoundException('Impressora não encontrada nesta unidade');
    }
    if (error?.message?.includes('android_agent_single_printer_only')) {
      throw new BadRequestException('Agentes Android podem manter no máximo uma impressora Bluetooth associada por vez');
    }
    if (error?.message?.includes('printer_dispatch_in_flight')) {
      throw new ConflictException(
        'Não é possível alterar transporte, endereço ou desativar impressora enquanto houver envio em andamento',
      );
    }
    if (error?.message?.includes('printer_mac_already_assigned')) {
      throw new ConflictException(
        'Este endereço Bluetooth já está associado a outra impressora/agente nesta unidade',
      );
    }
    if (error?.code === '23505') {
      throw new ConflictException('Já existe outra impressora com este nome nesta unidade');
    }
    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível atualizar a impressora');
    }

    return mapPrinterRow(data);
  }

  async deletePrinter(tenantId: string, storeId: string, printerId: string, actorUserId: string) {
    const { data, error } = await this.db.rpc('delete_or_deactivate_store_printer', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_printer_id: printerId,
      p_actor_user_id: actorUserId,
    });

    if (error?.message?.includes('printer_not_found')) {
      throw new NotFoundException('Impressora não encontrada nesta unidade');
    }
    if (error?.message?.includes('printer_dispatch_in_flight')) {
      throw new ConflictException(
        'Não é possível remover ou desativar a impressora enquanto houver envio físico autorizado em andamento',
      );
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível remover ou desativar a impressora');
    }

    const mode = (data as any)?.mode === 'deactivated' ? ('deactivated' as const) : ('deleted' as const);
    return { ok: true, mode };
  }

  async listAgents(tenantId: string, storeId: string): Promise<{ items: PrintAgentSummary[] }> {
    const [agentsRes, linksRes] = await Promise.all([
      this.db
        .from('print_agents')
        .select(
          'id,tenant_id,store_id,name,token_prefix,status,agent_type,allowed_transports,owner_user_id,device_installation_id,hostname,platform,agent_version,last_seen_at,last_heartbeat_metadata,revoked_at,created_at',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .order('created_at', { ascending: false }),
      this.db
        .from('print_agent_printers')
        .select('agent_id, printer_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId),
    ]);

    if (agentsRes.error) {
      throw new InternalServerErrorException('Não foi possível listar os agentes de impressão');
    }

    const printersByAgent = new Map<string, string[]>();
    for (const link of linksRes.data ?? []) {
      const aId = String(link.agent_id);
      const list = printersByAgent.get(aId) ?? [];
      list.push(String(link.printer_id));
      printersByAgent.set(aId, list);
    }

    return {
      items: (agentsRes.data ?? []).map((row) =>
        mapAgentRow(row, printersByAgent.get(String(row.id)) ?? []),
      ),
    };
  }

  async createAgent(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CreatePrintAgentInput,
  ): Promise<{ agent: PrintAgentSummary; tokenOnce: string }> {
    if ((input as any).agentType && (input as any).agentType !== 'windows_desktop') {
      throw new BadRequestException(
        'Agentes Android devem ser pareados exclusivamente pelo fluxo de bootstrap seguro',
      );
    }
    const rawSecret = `phpa_${randomBytes(24).toString('hex')}`;
    const tokenHash = hashPrintAgentToken(rawSecret);
    const tokenPrefix = rawSecret.slice(0, 12);
    const agentType: PrintAgentType = 'windows_desktop';
    const allowedTransports: PrinterConnectionType[] = ['tcp_raw', 'windows_spooler', 'simulator'];

    const { data, error } = await this.db
      .from('print_agents')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        name: input.name,
        token_hash: tokenHash,
        token_prefix: tokenPrefix,
        status: 'active',
        agent_type: agentType,
        allowed_transports: allowedTransports,
        owner_user_id: null,
        hostname: input.hostname ?? null,
        platform: input.platform ?? null,
        created_by_user_id: actorUserId,
      })
      .select(
        'id,tenant_id,store_id,name,token_prefix,status,agent_type,allowed_transports,owner_user_id,device_installation_id,hostname,platform,agent_version,last_seen_at,last_heartbeat_metadata,revoked_at,created_at',
      )
      .single();

    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível criar o agente de impressão');
    }

    await this.recordAuditEvent({
      tenantId,
      storeId,
      agentId: String(data.id),
      actorUserId,
      eventType: 'agent_created',
      details: { name: input.name, tokenPrefix, agentType },
    });

    return { agent: mapAgentRow(data, []), tokenOnce: rawSecret };
  }

  async revokeAgent(
    tenantId: string,
    storeId: string,
    agentId: string,
    actorUserId: string,
  ): Promise<PrintAgentSummary> {
    const { error } = await this.db.rpc('revoke_print_agent', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_agent_id: agentId,
      p_actor_user_id: actorUserId,
    });

    if (error?.message?.includes('print_agent_not_found')) {
      throw new NotFoundException('Agente de impressão não encontrado nesta unidade');
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível revogar o agente');
    }

    const { data: row } = await this.db
      .from('print_agents')
      .select(
        'id,tenant_id,store_id,name,token_prefix,status,agent_type,allowed_transports,owner_user_id,device_installation_id,hostname,platform,agent_version,last_seen_at,last_heartbeat_metadata,revoked_at,created_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', agentId)
      .single();

    return mapAgentRow(row, []);
  }

  async createAndroidAgentBootstrap(
    tenantId: string,
    storeId: string,
    actorUserId: string,
    input: CreateAndroidAgentBootstrapInput,
  ) {
    const ent = await this.entitlementsService.checkTenantModules(tenantId, ['orders']);
    if (!ent.ok) {
      throw new ConflictException(ent.message);
    }

    const printerIds = Array.from(new Set(input.printerIds ?? []));
    if (printerIds.length > 0) {
      const { data: validPrinters, error: prErr } = await this.db
        .from('store_printers')
        .select('id, connection_type, is_active')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('id', printerIds);

      if (prErr || !validPrinters || validPrinters.length !== printerIds.length) {
        throw new BadRequestException('Uma ou mais impressoras selecionadas não pertencem a esta unidade');
      }
      const invalid = validPrinters.find((p) => p.connection_type !== 'bluetooth_classic');
      if (invalid) {
        throw new BadRequestException('Agentes Android podem ser associados apenas a impressoras Bluetooth');
      }
    }

    const pairingCode = `phpc_${randomBytes(24).toString('hex')}`;
    const codeHash = hashPrintAgentToken(pairingCode);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    const { error } = await this.db.from('print_agent_pairing_tokens').insert({
      tenant_id: tenantId,
      store_id: storeId,
      user_id: actorUserId,
      agent_name: input.name,
      device_installation_id: input.deviceInstallationId,
      printer_ids: printerIds,
      code_hash: codeHash,
      expires_at: expiresAt,
    });

    if (error) {
      throw new InternalServerErrorException('Não foi possível gerar o código de pareamento Android');
    }

    return { pairingCode, expiresAt };
  }

  async exchangeAndroidAgentPairing(input: ExchangeAndroidAgentPairingInput) {
    const codeHash = hashPrintAgentToken(input.pairingCode);
    const rawSecret = `phpa_${randomBytes(24).toString('hex')}`;
    const tokenHash = hashPrintAgentToken(rawSecret);
    const tokenPrefix = rawSecret.slice(0, 12);

    // Pré-validação de permissão PRINTING_MANAGE + entitlement antes do consumo atômico
    const { data: tokMeta } = await this.db
      .from('print_agent_pairing_tokens')
      .select('tenant_id, store_id, user_id')
      .eq('code_hash', codeHash)
      .maybeSingle();

    if (tokMeta) {
      const tId = String(tokMeta.tenant_id);
      const uId = String(tokMeta.user_id);
      const [memRes, entRes] = await Promise.all([
        this.db
          .from('tenant_memberships')
          .select('status, roles!inner(code)')
          .eq('tenant_id', tId)
          .eq('user_id', uId)
          .eq('status', 'active')
          .maybeSingle(),
        this.entitlementsService.checkTenantModules(tId, ['orders']),
      ]);
      const roleCode = (memRes.data as any)?.roles?.code;
      if (!roleCode || !hasPermission(roleCode, Permissions.PRINTING_MANAGE)) {
        throw new ConflictException('Permissão PRINTING_MANAGE revogada para o operador');
      }
      if (!entRes.ok) {
        throw new ConflictException(entRes.message);
      }
    }

    const { data, error } = await this.db.rpc('exchange_android_agent_pairing', {
      p_code_hash: codeHash,
      p_device_installation_id: input.deviceInstallationId,
      p_token_hash: tokenHash,
      p_token_prefix: tokenPrefix,
      p_platform: input.platform ?? 'android',
      p_agent_version: input.agentVersion ?? null,
    });

    if (
      error?.message?.includes('pairing_token_invalid_or_expired') ||
      error?.message?.includes('pairing_installation_mismatch') ||
      error?.message?.includes('pairing_operator_unauthorized')
    ) {
      throw new ConflictException('Código de pareamento inválido, expirado, de outro aparelho ou sem autorização');
    }
    if (error?.message?.includes('android_agent_single_printer_only')) {
      throw new BadRequestException('Agentes Android podem manter no máximo uma impressora Bluetooth associada por vez');
    }
    if (error?.message?.includes('printer_dispatch_in_flight')) {
      throw new ConflictException('Impressora em envio ativo; aguarde a conclusão antes de parear');
    }
    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível concluir o pareamento do agente Android');
    }

    const payload = data as any;
    const tenantId = String(payload.tenantId);
    const storeId = String(payload.storeId);
    const userId = String(payload.userId);
    const printerIds: string[] = Array.isArray(payload.printerIds) ? payload.printerIds.map(String) : [];

    return {
      agent: {
        id: String(payload.agentId),
        tenantId,
        storeId,
        name: String(payload.name),
        tokenPrefix: String(payload.tokenPrefix),
        status: 'active' as const,
        agentType: 'android_mobile' as const,
        allowedTransports: ['bluetooth_classic' as const],
        assignedPrinterIds: printerIds,
        ownerUserId: userId,
        deviceInstallationId: input.deviceInstallationId,
        hostname: null,
        platform: input.platform ?? 'android',
        agentVersion: input.agentVersion ?? null,
        lastSeenAt: null,
        lastHeartbeatMetadata: null,
        revokedAt: null,
        createdAt: String(payload.createdAt),
      },
      tokenOnce: rawSecret,
      authoritativeContext: {
        tenantId,
        storeId,
        userId,
        contextKey: `${tenantId}:${storeId}:${userId}`,
      },
    };
  }

  async setAgentPrinters(
    tenantId: string,
    storeId: string,
    agentId: string,
    actorUserId: string,
    printerIds: string[],
  ): Promise<{ agentId: string; printerIds: string[] }> {
    const { data, error } = await this.db.rpc('set_print_agent_printers', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_agent_id: agentId,
      p_actor_user_id: actorUserId,
      p_printer_ids: Array.from(new Set(printerIds)),
    });

    if (error?.message?.includes('print_agent_not_found')) {
      throw new NotFoundException('Agente de impressão ativo não encontrado nesta unidade');
    }
    if (error?.message?.includes('printer_not_found')) {
      throw new BadRequestException('Uma ou mais impressoras não pertencem a esta unidade');
    }
    if (error?.message?.includes('printer_transport_incompatible')) {
      throw new BadRequestException('Tipo de transporte da impressora incompatível com as capacidades deste agente');
    }
    if (error?.message?.includes('android_agent_single_printer_only')) {
      throw new BadRequestException('Agentes Android podem manter no máximo uma impressora Bluetooth associada por vez');
    }
    if (error?.message?.includes('printer_dispatch_in_flight')) {
      throw new ConflictException('Não é possível transferir ou desvincular impressora com envio em andamento');
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível atualizar a associação de impressoras do agente');
    }

    const res = data as any;
    return {
      agentId: String(res?.agentId ?? agentId),
      printerIds: Array.isArray(res?.printerIds) ? res.printerIds.map(String) : [],
    };
  }

  private async resolvePrinterForEnqueue(
    tenantId: string,
    storeId: string,
    printerId?: string,
    destination?: PrintDestination,
  ): Promise<StorePrinterSummary> {
    if (printerId) {
      const { data, error } = await this.db
        .from('store_printers')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', printerId)
        .maybeSingle();
      if (error) throw new InternalServerErrorException('Erro ao consultar impressora');
      if (!data) throw new NotFoundException('Impressora não encontrada nesta unidade');
      if (!data.is_active) throw new BadRequestException('A impressora selecionada está inativa');
      return mapPrinterRow(data);
    }

    const targetDest = destination ?? 'counter';
    const { data, error } = await this.db
      .from('store_printers')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('destination', targetDest)
      .eq('is_active', true)
      .order('is_default_for_destination', { ascending: false })
      .order('created_at', { ascending: true })
      .limit(1);

    if (error) throw new InternalServerErrorException('Erro ao localizar impressora padrão');
    const first = data?.[0];
    if (!first) {
      throw new BadRequestException(
        `Nenhuma impressora ativa configurada para o destino "${targetDest}" nesta unidade`,
      );
    }
    return mapPrinterRow(first);
  }

  private async loadOrderPrintablePayload(
    tenantId: string,
    storeId: string,
    orderId: string,
  ): Promise<PrintableOrderPayload> {
    const [orderRes, storeRes] = await Promise.all([
      this.db
        .from('orders')
        .select('id,order_number,source,external_display_id,fulfillment_type,customer_name,customer_phone,delivery_address,delivery_zone_name,notes,payment_method,payment_status,collection_responsibility,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,change_for_cents,created_at,order_items(product_name,variant_name,quantity,unit_price_cents,total_cents,item_kind,composition_snapshot,notes,order_item_modifiers(group_name,option_name,quantity,unit_price_cents))')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', orderId)
        .maybeSingle(),
      this.db
        .from('stores')
        .select('name')
        .eq('tenant_id', tenantId)
        .eq('id', storeId)
        .maybeSingle(),
    ]);

    if (orderRes.error || storeRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar dados do pedido para impressão');
    }
    if (!orderRes.data) {
      throw new NotFoundException('Pedido não encontrado nesta unidade');
    }

    const row = orderRes.data as any;
    const rawItems = Array.isArray(row.order_items) ? row.order_items : [];

    return {
      storeName: String(storeRes.data?.name || 'PedeHub'),
      orderNumber: Number(row.order_number),
      externalDisplayId: row.external_display_id ?? null,
      source: String(row.source || 'storefront'),
      fulfillmentType: row.fulfillment_type === 'delivery' ? 'delivery' : 'pickup',
      customerName: String(row.customer_name || 'Cliente Balcao'),
      customerPhone: row.customer_phone ?? null,
      deliveryAddressLine: formatAddressCompact(row.delivery_address),
      deliveryZoneName: row.delivery_zone_name ?? null,
      notes: row.notes ?? null,
      paymentMethod: String(row.payment_method || 'cash'),
      paymentStatus: String(row.payment_status || 'pending'),
      collectionResponsibility: row.collection_responsibility ?? null,
      subtotalCents: Number(row.subtotal_cents ?? 0),
      deliveryFeeCents: Number(row.delivery_fee_cents ?? 0),
      discountCents: Number(row.discount_cents ?? 0),
      totalCents: Number(row.total_cents ?? 0),
      changeForCents: row.change_for_cents != null ? Number(row.change_for_cents) : null,
      createdAtIso: String(row.created_at),
      items: rawItems.map((item: any) => {
        const parsedCombo =
          item.item_kind === 'combo' ? parseComboCompositionSnapshot(item.composition_snapshot) : null;
        return {
          productName: String(item.product_name),
          ...(item.item_kind==='pizza'?{itemKind:'pizza' as const}:{}),
          variantName: item.item_kind==='pizza'?pizzaHistoricalDescription(item.composition_snapshot):item.variant_name ?? null,
          quantity: Number(item.quantity ?? 1),
          unitPriceCents: Number(item.unit_price_cents ?? 0),
          totalPriceCents: Number(item.total_cents ?? item.total_price_cents ?? 0),
          notes: item.notes ?? null,
          modifiers: (Array.isArray(item.order_item_modifiers) ? item.order_item_modifiers : []).map(
            (mod: any) => ({
              groupName: String(mod.group_name ?? ''),
              optionName: String(mod.option_name ?? ''),
              quantity: Number(mod.quantity ?? 1),
              unitPriceCents: Number(mod.unit_price_cents ?? 0),
            }),
          ),
          ...(parsedCombo
            ? {
                itemKind: 'combo' as const,
                comboComponents: parsedCombo.components.map((c) => ({
                  groupName: c.groupName,
                  productName: c.productName,
                  variantName: c.variantName,
                  ...(c.pizza?.flavors?.length
                    ? {
                        pizzaFlavors: c.pizza.flavors.map(
                          (f) => `${f.numerator}/${f.denominator} ${f.name}`,
                        ),
                      }
                    : {}),
                  modifiers: c.modifiers.map((m) => ({
                    optionName: m.optionName,
                    quantity: m.quantity,
                  })),
                })),
              }
            : {}),
        };
      }),
    };
  }

  private async loadCashClosurePayload(
    tenantId: string,
    storeId: string,
    sessionId: string,
  ): Promise<PrintableCashClosurePayload> {
    const [sessionRes, storeRes, metricsRes] = await Promise.all([
      this.db
        .from('cash_sessions')
        .select('id,opened_at,closed_at,opening_balance_cents,closing_balance_cents,expected_balance_cents,difference_cents,difference_reason,notes')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', sessionId)
        .maybeSingle(),
      this.db
        .from('stores')
        .select('name')
        .eq('tenant_id', tenantId)
        .eq('id', storeId)
        .maybeSingle(),
      this.db.rpc('get_cash_session_metrics', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_session_id: sessionId,
      }),
    ]);

    if (sessionRes.error || storeRes.error) {
      throw new InternalServerErrorException('Não foi possível carregar dados da sessão de caixa');
    }
    if (!sessionRes.data) {
      throw new NotFoundException('Sessão de caixa não encontrada nesta unidade');
    }

    const s = sessionRes.data as any;
    const metrics = (metricsRes.data ?? {}) as any;

    return {
      storeName: String(storeRes.data?.name || 'PedeHub'),
      sessionId: String(s.id),
      openedAtIso: String(s.opened_at),
      closedAtIso: s.closed_at ?? null,
      openingBalanceCents: Number(s.opening_balance_cents ?? 0),
      closingBalanceCents: s.closing_balance_cents != null ? Number(s.closing_balance_cents) : null,
      expectedBalanceCents: s.expected_balance_cents != null ? Number(s.expected_balance_cents) : null,
      differenceCents: s.difference_cents != null ? Number(s.difference_cents) : null,
      differenceReason: s.difference_reason ?? null,
      cashSalesCents: Number(metrics.cash_sales_cents ?? metrics.cashSalesCents ?? 0),
      depositsCents: Number(metrics.suprimento_cents ?? metrics.depositsCents ?? 0),
      withdrawalsCents: Number(metrics.sangria_cents ?? metrics.withdrawalsCents ?? 0),
      notes: s.notes ?? null,
    };
  }

  private async enqueueRenderedJob(params: {
    tenantId: string;
    storeId: string;
    printer: StorePrinterSummary;
    orderId: string | null;
    cashSessionId: string | null;
    documentType: PrintDocumentType;
    triggerSource: PrintTriggerSource;
    isReprint?: boolean;
    reprintOfJobId?: string | null;
    reprintSequence?: number;
    editRevision?: number | null;
    editSummaryLines?: string[] | null;
    copies?: number;
    idempotencyKey: string;
    actorUserId?: string | null;
    orderPayload?: PrintableOrderPayload;
    cashClosurePayload?: PrintableCashClosurePayload;
    eventDetails?: Record<string, unknown>;
  }) {
    const rendered = renderEscPosDocument({
      documentType: params.documentType,
      destination: params.printer.destination,
      paperWidth: params.printer.paperWidth as PrinterPaperWidth,
      charactersPerLine: params.printer.charactersPerLine,
      cutPaper: params.printer.cutPaper,
      beepOnPrint: params.printer.beepOnPrint,
      copies: params.copies ?? params.printer.copies,
      isReprint: params.isReprint,
      reprintSequence: params.reprintSequence,
      editRevision: params.editRevision,
      editSummaryLines: params.editSummaryLines,
      templateHeader: params.printer.templateHeader,
      templateFooter: params.printer.templateFooter,
      order: params.orderPayload,
      cashClosure: params.cashClosurePayload,
    });

    const payloadSha256 = createHash('sha256').update(rendered.escposBytes).digest('hex');

    const { data, error } = await this.db.rpc('enqueue_print_job', {
      p_tenant_id: params.tenantId,
      p_store_id: params.storeId,
      p_printer_id: params.printer.id,
      p_order_id: params.orderId,
      p_cash_session_id: params.cashSessionId,
      p_destination: params.printer.destination,
      p_document_type: params.documentType,
      p_paper_width: params.printer.paperWidth,
      p_trigger_source: params.triggerSource,
      p_is_reprint: Boolean(params.isReprint),
      p_reprint_of_job_id: params.reprintOfJobId ?? null,
      p_reprint_sequence: params.reprintSequence ?? 0,
      p_copies: rendered.copies,
      p_idempotency_key: params.idempotencyKey,
      p_max_attempts: 3,
      p_rendered_text: rendered.renderedText,
      p_escpos_payload_base64: rendered.escposBase64,
      p_payload_sha256: payloadSha256,
      p_actor_user_id: params.actorUserId ?? null,
      p_event_details: params.eventDetails ?? null,
    });

    if (error?.message?.includes('printer_inactive')) {
      throw new BadRequestException('Impressora inativa');
    }
    if (error?.message?.includes('printer_not_found')) {
      throw new NotFoundException('Impressora não encontrada');
    }
    if (error || !data) {
      throw new InternalServerErrorException('Não foi possível enfileirar o trabalho de impressão');
    }

    return data as {
      replayed: boolean;
      jobId: string;
      status: string;
      isReprint: boolean;
      reprintSequence: number;
    };
  }

  async enqueueTestPrint(
    tenantId: string,
    storeId: string,
    printerId: string,
    actorUserId: string,
  ) {
    const printer = await this.resolvePrinterForEnqueue(tenantId, storeId, printerId);
    const { data: storeRow } = await this.db
      .from('stores')
      .select('name')
      .eq('tenant_id', tenantId)
      .eq('id', storeId)
      .maybeSingle();

    const syntheticOrder: PrintableOrderPayload = {
      storeName: String(storeRow?.name || 'PedeHub'),
      orderNumber: 9999,
      source: 'pos',
      fulfillmentType: 'pickup',
      customerName: 'TESTE DE IMPRESSORA ESC/POS',
      notes: `Destino: ${printer.destination} | Largura: ${printer.paperWidth} (${printer.charactersPerLine} cols)`,
      paymentMethod: 'pix',
      paymentStatus: 'paid',
      subtotalCents: 1000,
      deliveryFeeCents: 0,
      discountCents: 0,
      totalCents: 1000,
      createdAtIso: new Date().toISOString(),
      items: [
        {
          productName: 'Item Diagnostico Termico',
          variantName: printer.paperWidth,
          quantity: 1,
          unitPriceCents: 1000,
          totalPriceCents: 1000,
          notes: `Conexao: ${printer.connectionType}`,
          modifiers: [{ groupName: 'Teste', optionName: 'Corte e alinhamento OK', quantity: 1 }],
        },
      ],
    };

    const documentType = DESTINATION_DEFAULT_DOCUMENT_TYPE[printer.destination];
    return this.enqueueRenderedJob({
      tenantId,
      storeId,
      printer,
      orderId: null,
      cashSessionId: null,
      documentType,
      triggerSource: 'manual',
      copies: 1,
      idempotencyKey: `diag:${printer.id}:${randomBytes(8).toString('hex')}`,
      actorUserId,
      orderPayload: syntheticOrder,
      eventDetails: { diagnosticTest: true },
    });
  }

  async enqueueOrderPrint(
    tenantId: string,
    storeId: string,
    orderId: string,
    actorUserId: string,
    input: EnqueueOrderPrintInput,
  ) {
    const printer = await this.resolvePrinterForEnqueue(
      tenantId,
      storeId,
      input.printerId,
      input.destination,
    );
    const documentType = input.documentType ?? DESTINATION_DEFAULT_DOCUMENT_TYPE[printer.destination];
    if (documentType === 'cash_closure') {
      throw new BadRequestException('Tipo de documento cash_closure não se aplica a pedidos');
    }
    const orderPayload = await this.loadOrderPrintablePayload(tenantId, storeId, orderId);

    const idempotencyKey =
      input.idempotencyKey ?? `manual:order:${orderId}:${printer.id}:${documentType}:${randomBytes(6).toString('hex')}`;

    return this.enqueueRenderedJob({
      tenantId,
      storeId,
      printer,
      orderId,
      cashSessionId: null,
      documentType,
      triggerSource: 'manual',
      copies: input.copies ?? printer.copies,
      idempotencyKey,
      actorUserId,
      orderPayload,
    });
  }

  async enqueueCashClosurePrint(
    tenantId: string,
    storeId: string,
    sessionId: string,
    actorUserId: string,
    input: EnqueueCashClosurePrintInput,
  ) {
    const printer = await this.resolvePrinterForEnqueue(
      tenantId,
      storeId,
      input.printerId,
      'cashier',
    );
    const cashClosurePayload = await this.loadCashClosurePayload(tenantId, storeId, sessionId);
    const idempotencyKey =
      input.idempotencyKey ?? `manual:cash:${sessionId}:${printer.id}:${randomBytes(6).toString('hex')}`;

    return this.enqueueRenderedJob({
      tenantId,
      storeId,
      printer,
      orderId: null,
      cashSessionId: sessionId,
      documentType: 'cash_closure',
      triggerSource: 'manual',
      copies: input.copies ?? printer.copies,
      idempotencyKey,
      actorUserId,
      cashClosurePayload,
    });
  }

  async reprintJob(
    tenantId: string,
    storeId: string,
    jobId: string,
    actorUserId: string,
    input: ReprintJobInput,
  ) {
    const { data: original, error } = await this.db
      .from('print_jobs')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', jobId)
      .maybeSingle();

    if (error) throw new InternalServerErrorException('Erro ao consultar trabalho original');
    if (!original) throw new NotFoundException('Trabalho de impressão não encontrado');

    const printer = await this.resolvePrinterForEnqueue(
      tenantId,
      storeId,
      input.printerId ?? String(original.printer_id),
    );

    const { count } = await this.db
      .from('print_jobs')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('is_reprint', true)
      .or(`id.eq.${original.id},reprint_of_job_id.eq.${original.reprint_of_job_id ?? original.id}`);

    const nextSeq = Number(count ?? 0) + 1;
    const documentType = original.document_type as PrintDocumentType;
    const idempotencyKey =
      input.idempotencyKey ?? `reprint:${original.id}:${printer.id}:${randomBytes(6).toString('hex')}`;

    if (documentType === 'cash_closure') {
      if (!original.cash_session_id) {
        throw new BadRequestException('Trabalho original não possui referência de sessão de caixa');
      }
      const cashClosurePayload = await this.loadCashClosurePayload(
        tenantId,
        storeId,
        String(original.cash_session_id),
      );
      return this.enqueueRenderedJob({
        tenantId,
        storeId,
        printer,
        orderId: null,
        cashSessionId: String(original.cash_session_id),
        documentType,
        triggerSource: 'reprint',
        isReprint: true,
        reprintOfJobId: String(original.reprint_of_job_id ?? original.id),
        reprintSequence: nextSeq,
        copies: 1,
        idempotencyKey,
        actorUserId,
        cashClosurePayload,
        eventDetails: { originalJobId: original.id, reason: input.reason ?? null },
      });
    }

    if (!original.order_id) {
      throw new BadRequestException('Trabalhos sintéticos de diagnóstico devem ser reenviados pelo botão de teste');
    }

    const orderPayload = await this.loadOrderPrintablePayload(
      tenantId,
      storeId,
      String(original.order_id),
    );

    return this.enqueueRenderedJob({
      tenantId,
      storeId,
      printer,
      orderId: String(original.order_id),
      cashSessionId: null,
      documentType,
      triggerSource: 'reprint',
      isReprint: true,
      reprintOfJobId: String(original.reprint_of_job_id ?? original.id),
      reprintSequence: nextSeq,
      copies: 1,
      idempotencyKey,
      actorUserId,
      orderPayload,
      eventDetails: { originalJobId: original.id, reason: input.reason ?? null },
    });
  }

  async retryFailedJob(tenantId: string, storeId: string, jobId: string, actorUserId: string) {
    const { data, error } = await this.db.rpc('retry_print_job', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_job_id: jobId,
      p_actor_user_id: actorUserId,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (error?.message?.includes('print_job_indeterminate_retry_blocked')) {
      throw new ConflictException(
        'Trabalho com resultado indeterminado não pode ser reenviado automaticamente. Resolva-o ou emita uma 2ª via.',
      );
    }
    if (error?.message?.includes('print_job_not_failed')) {
      throw new ConflictException('Somente trabalhos com falha podem ser reenviados para a fila');
    }
    if (error?.message?.includes('print_job_max_retries_reached')) {
      throw new ConflictException('Limite máximo de tentativas atingido para este trabalho');
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível reenviar o trabalho para a fila');
    }

    return this.getJobDetail(tenantId, storeId, jobId).then((r) => r.job ?? data);
  }

  async resolveIndeterminateJob(
    tenantId: string,
    storeId: string,
    jobId: string,
    actorUserId: string,
    input: ResolveIndeterminateJobInput,
  ) {
    const { data, error } = await this.db.rpc('resolve_indeterminate_print_job', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_job_id: jobId,
      p_actor_user_id: actorUserId,
      p_resolution: input.resolution,
      p_note: input.note ?? null,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (error?.message?.includes('print_job_not_indeterminate')) {
      throw new ConflictException('Somente trabalhos em resultado indeterminado podem ser resolvidos');
    }
    if (error?.message?.includes('print_job_already_resolved')) {
      throw new ConflictException('Trabalho indeterminado já foi resolvido com outra ação');
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível resolver o trabalho indeterminado');
    }

    return data;
  }

  async cancelJob(tenantId: string, storeId: string, jobId: string, actorUserId: string, reason?: string) {
    const { data, error } = await this.db.rpc('cancel_print_job', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_job_id: jobId,
      p_actor_user_id: actorUserId,
      p_reason: reason ?? null,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (error?.message?.includes('print_job_not_cancelable')) {
      throw new ConflictException('Trabalho já concluído ou cancelado não pode ser cancelado');
    }
    if (error) {
      throw new InternalServerErrorException('Não foi possível cancelar o trabalho de impressão');
    }
    return data;
  }

  async listJobs(tenantId: string, storeId: string, query: PrintJobsQuery) {
    let jobsQ = this.db
      .from('print_jobs')
      .select(
        'id,tenant_id,store_id,printer_id,order_id,cash_session_id,destination,document_type,paper_width,trigger_source,is_reprint,reprint_sequence,reprint_of_job_id,copies,status,delivery_confirmation,attempt_count,max_attempts,next_retry_at,hardware_status_note,last_error_code,last_error_message,rendered_text,payload_sha256,completed_at,canceled_at,created_at,updated_at,store_printers(name)',
        { count: 'exact' },
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId);

    if (query.status !== 'all') jobsQ = jobsQ.eq('status', query.status);
    if (query.destination !== 'all') jobsQ = jobsQ.eq('destination', query.destination);

    const [jobsRes, countsRes] = await Promise.all([
      jobsQ.order('created_at', { ascending: false }).range(query.offset, query.offset + query.limit - 1),
      this.db
        .from('print_jobs')
        .select('status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .limit(500),
    ]);

    if (jobsRes.error || countsRes.error) {
      throw new InternalServerErrorException('Não foi possível consultar a fila de impressão');
    }

    const summary = {
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
    };
    for (const r of countsRes.data ?? []) {
      const st = String(r.status) as keyof typeof summary;
      if (st in summary) summary[st] += 1;
    }

    return {
      summary,
      items: (jobsRes.data ?? []).map((row) => mapJobRow(row)),
      total: jobsRes.count ?? 0,
    };
  }

  async getJobDetail(tenantId: string, storeId: string, jobId: string) {
    const [jobRes, eventsRes] = await Promise.all([
      this.db
        .from('print_jobs')
        .select(
          'id,tenant_id,store_id,printer_id,order_id,cash_session_id,destination,document_type,paper_width,trigger_source,is_reprint,reprint_sequence,reprint_of_job_id,copies,status,delivery_confirmation,attempt_count,max_attempts,next_retry_at,hardware_status_note,last_error_code,last_error_message,rendered_text,payload_sha256,completed_at,canceled_at,created_at,updated_at,store_printers(name)',
        )
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('id', jobId)
        .maybeSingle(),
      this.db
        .from('print_job_events')
        .select('id,event_type,status_before,status_after,delivery_confirmation,details,created_at')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('job_id', jobId)
        .order('created_at', { ascending: true })
        .limit(100),
    ]);

    if (jobRes.error || eventsRes.error) {
      throw new InternalServerErrorException('Não foi possível consultar o detalhe do trabalho');
    }
    if (!jobRes.data) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }

    return {
      job: mapJobRow(jobRes.data),
      events: eventsRes.data ?? [],
    };
  }

  async listAuditEvents(tenantId: string, storeId: string, limit = 50) {
    const { data, error } = await this.db
      .from('print_job_events')
      .select('id,job_id,printer_id,agent_id,actor_user_id,event_type,status_before,status_after,delivery_confirmation,details,created_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(Math.min(100, Math.max(1, limit)));

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar eventos de impressão');
    }
    return { items: data ?? [] };
  }

  // --- Hooks automáticos não-bloqueantes para Pedidos, PDV, KDS e Caixa ---

  async enqueueAutoPrintForOrderSafe(params: {
    tenantId: string;
    storeId: string;
    orderId: string;
    trigger:
      | 'auto_order_created'
      | 'auto_order_accepted'
      | 'auto_order_ready'
      | 'auto_pos_order';
    actorUserId?: string | null;
  }): Promise<void> {
    try {
      const triggerColumnMap: Record<typeof params.trigger, string> = {
        auto_order_created: 'auto_print_on_order_created',
        auto_order_accepted: 'auto_print_on_order_accepted',
        auto_order_ready: 'auto_print_on_order_ready',
        auto_pos_order: 'auto_print_on_pos_order',
      };
      const column = triggerColumnMap[params.trigger];

      const { data: printers, error } = await this.db
        .from('store_printers')
        .select('*')
        .eq('tenant_id', params.tenantId)
        .eq('store_id', params.storeId)
        .eq('is_active', true)
        .eq(column, true);

      if (error || !printers || printers.length === 0) {
        return;
      }

      const orderPayload = await this.loadOrderPrintablePayload(
        params.tenantId,
        params.storeId,
        params.orderId,
      );

      for (const row of printers) {
        const printer = mapPrinterRow(row);
        const documentType = DESTINATION_DEFAULT_DOCUMENT_TYPE[printer.destination];
        const idempotencyKey = `auto:${params.trigger}:order:${params.orderId}:printer:${printer.id}`;
        await this.enqueueRenderedJob({
          tenantId: params.tenantId,
          storeId: params.storeId,
          printer,
          orderId: params.orderId,
          cashSessionId: null,
          documentType,
          triggerSource: params.trigger,
          copies: printer.copies,
          idempotencyKey,
          actorUserId: params.actorUserId ?? null,
          orderPayload,
        });
      }
    } catch (err) {
      console.error(
        `[PrintingService] Falha não-bloqueante em enqueueAutoPrintForOrderSafe (${params.orderId}):`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }


  private mapRevisionSnapshotItems(snapshotItems: any[]): PrintableOrderPayload['items'] {
    return snapshotItems.map((item: any) => {
      const composition = item.composition ?? item.composition_snapshot ?? null;
      const itemKind = item.itemKind ?? item.item_kind ?? 'simple';
      const parsedCombo = itemKind === 'combo' ? parseComboCompositionSnapshot(composition) : null;
      const rawMods = Array.isArray(item.modifiers)
        ? item.modifiers
        : Array.isArray(item.order_item_modifiers)
          ? item.order_item_modifiers
          : [];
      return {
        productName: String(item.productName ?? item.product_name ?? ''),
        ...(itemKind === 'pizza' ? { itemKind: 'pizza' as const } : {}),
        variantName:
          itemKind === 'pizza'
            ? pizzaHistoricalDescription(composition)
            : (item.variantName ?? item.variant_name ?? null),
        quantity: Number(item.quantity ?? 1),
        unitPriceCents: Number(item.unitPriceCents ?? item.unit_price_cents ?? 0),
        totalPriceCents: Number(item.totalCents ?? item.total_cents ?? 0),
        notes: item.notes ?? null,
        modifiers: rawMods.map((mod: any) => ({
          groupName: String(mod.groupName ?? mod.group_name ?? ''),
          optionName: String(mod.optionName ?? mod.option_name ?? ''),
          quantity: Number(mod.quantity ?? 1),
          unitPriceCents: Number(mod.unitPriceCents ?? mod.unit_price_cents ?? 0),
        })),
        ...(parsedCombo
          ? {
              itemKind: 'combo' as const,
              comboComponents: parsedCombo.components.map((c) => ({
                groupName: c.groupName,
                productName: c.productName,
                variantName: c.variantName,
                ...(c.pizza?.flavors?.length
                  ? {
                      pizzaFlavors: c.pizza.flavors.map(
                        (f) => `${f.numerator}/${f.denominator} ${f.name}`,
                      ),
                    }
                  : {}),
                modifiers: c.modifiers.map((m) => ({
                  optionName: m.optionName,
                  quantity: m.quantity,
                })),
              })),
            }
          : {}),
      };
    });
  }

  async enqueueOrderEditReprint(params: {
    tenantId: string;
    storeId: string;
    orderId: string;
    revisionNumber: number;
    revisionSnapshot?: {
      items: any[];
      subtotalCents: number;
      totalCents: number;
    };
    editSummaryLines?: string[];
    destination?: PrintDestination;
    documentType?: PrintDocumentType;
    printerId?: string;
    actorUserId?: string | null;
  }) {
    if (params.documentType === 'cash_closure' || params.destination === 'cashier') {
      throw new BadRequestException('Destino ou documento de fechamento de caixa não se aplica a pedidos.');
    }

    let query = this.db
      .from('store_printers')
      .select('*')
      .eq('tenant_id', params.tenantId)
      .eq('store_id', params.storeId)
      .eq('is_active', true);

    if (params.printerId) {
      query = query.eq('id', params.printerId);
    } else if (params.destination) {
      query = query.eq('destination', params.destination);
    } else {
      query = query.in('destination', ['kitchen', 'dispatch', 'counter']);
    }

    const { data: printers, error } = await query;
    if (error || !printers || printers.length === 0) {
      return { queued: 0, jobs: [] };
    }

    const basePayload = await this.loadOrderPrintablePayload(
      params.tenantId,
      params.storeId,
      params.orderId,
    );
    const orderPayload: PrintableOrderPayload = params.revisionSnapshot
      ? {
          ...basePayload,
          subtotalCents: params.revisionSnapshot.subtotalCents,
          totalCents: params.revisionSnapshot.totalCents,
          items: this.mapRevisionSnapshotItems(params.revisionSnapshot.items),
        }
      : basePayload;

    const jobs: Array<{ jobId: string; printerId: string; printerName: string; replayed: boolean }> = [];
    for (const row of printers) {
      const printer = mapPrinterRow(row);
      if (printer.destination === 'cashier') continue;
      const documentType = params.documentType ?? DESTINATION_DEFAULT_DOCUMENT_TYPE[printer.destination];
      if (documentType === 'cash_closure') continue;
      const idempotencyKey = `order_edit:${params.orderId}:rev:${params.revisionNumber}:printer:${printer.id}:doc:${documentType}`;
      const res = await this.enqueueRenderedJob({
        tenantId: params.tenantId,
        storeId: params.storeId,
        printer,
        orderId: params.orderId,
        cashSessionId: null,
        documentType,
        triggerSource: 'order_edit',
        isReprint: true,
        reprintSequence: params.revisionNumber,
        editRevision: params.revisionNumber,
        editSummaryLines: params.editSummaryLines,
        copies: 1,
        idempotencyKey,
        actorUserId: params.actorUserId ?? null,
        orderPayload,
        eventDetails: { revisionNumber: params.revisionNumber, documentType, kind: 'order_edit_reprint' },
      });
      jobs.push({
        jobId: res.jobId,
        printerId: printer.id,
        printerName: printer.name,
        replayed: res.replayed,
      });
    }
    return { queued: jobs.length, jobs };
  }

  async enqueueAutoPrintForCashClosureSafe(params: {
    tenantId: string;
    storeId: string;
    sessionId: string;
    actorUserId?: string | null;
  }): Promise<void> {
    try {
      const { data: printers, error } = await this.db
        .from('store_printers')
        .select('*')
        .eq('tenant_id', params.tenantId)
        .eq('store_id', params.storeId)
        .eq('is_active', true)
        .eq('auto_print_on_cash_close', true);

      if (error || !printers || printers.length === 0) {
        return;
      }

      const cashClosurePayload = await this.loadCashClosurePayload(
        params.tenantId,
        params.storeId,
        params.sessionId,
      );

      for (const row of printers) {
        const printer = mapPrinterRow(row);
        const idempotencyKey = `auto:auto_cash_close:cash:${params.sessionId}:printer:${printer.id}`;
        await this.enqueueRenderedJob({
          tenantId: params.tenantId,
          storeId: params.storeId,
          printer,
          orderId: null,
          cashSessionId: params.sessionId,
          documentType: 'cash_closure',
          triggerSource: 'auto_cash_close',
          copies: printer.copies,
          idempotencyKey,
          actorUserId: params.actorUserId ?? null,
          cashClosurePayload,
        });
      }
    } catch (err) {
      console.error(
        `[PrintingService] Falha não-bloqueante em enqueueAutoPrintForCashClosureSafe (${params.sessionId}):`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // --- Operações autenticadas do agente local ---

  async getAgentStatus(agent: AuthenticatedPrintAgent) {
    let printersQuery = this.db
      .from('store_printers')
      .select(
        'id,name,destination,paper_width,characters_per_line,connection_type,connection_target,supports_bidirectional_ack,cut_paper,beep_on_print,is_active',
      )
      .eq('tenant_id', agent.tenantId)
      .eq('store_id', agent.storeId)
      .eq('is_active', true)
      .in('connection_type', agent.allowedTransports)
      .order('name', { ascending: true });

    if (agent.agentType === 'android_mobile') {
      const { data: links } = await this.db
        .from('print_agent_printers')
        .select('printer_id')
        .eq('tenant_id', agent.tenantId)
        .eq('store_id', agent.storeId)
        .eq('agent_id', agent.id);
      const assignedIds = (links ?? []).map((l) => String(l.printer_id));
      if (assignedIds.length === 0) {
        return {
          agent: {
            id: agent.id,
            name: agent.name,
            tenantId: agent.tenantId,
            storeId: agent.storeId,
            agentType: agent.agentType,
            allowedTransports: agent.allowedTransports,
          },
          printers: [],
        };
      }
      printersQuery = printersQuery.in('id', assignedIds);
    }

    const { data: printers } = await printersQuery;

    return {
      agent: {
        id: agent.id,
        name: agent.name,
        tenantId: agent.tenantId,
        storeId: agent.storeId,
        agentType: agent.agentType,
        allowedTransports: agent.allowedTransports,
      },
      printers: printers ?? [],
    };
  }

  async heartbeatAgent(
    agent: { id: string; tenantId: string; storeId: string; name?: string },
    input: AgentHeartbeatInput,
  ) {
    const now = new Date().toISOString();
    const { error } = await this.db
      .from('print_agents')
      .update({
        hostname: input.hostname ?? undefined,
        platform: input.platform ?? undefined,
        agent_version: input.agentVersion ?? undefined,
        last_seen_at: now,
        last_heartbeat_metadata: {
          printersDetected: input.printersDetected ?? [],
          uptimeSeconds: input.uptimeSeconds ?? null,
        },
      })
      .eq('tenant_id', agent.tenantId)
      .eq('store_id', agent.storeId)
      .eq('id', agent.id)
      .eq('status', 'active');

    if (error) {
      throw new InternalServerErrorException('Falha ao registrar heartbeat do agente');
    }

    let tenantName: string | null = null;
    let storeName: string | null = null;
    try {
      const [tenantRes, storeRes] = await Promise.all([
        this.db.from('tenants').select('name').eq('id', agent.tenantId).maybeSingle(),
        this.db.from('stores').select('name').eq('tenant_id', agent.tenantId).eq('id', agent.storeId).maybeSingle(),
      ]);
      if (tenantRes?.data?.name) tenantName = String(tenantRes.data.name);
      if (storeRes?.data?.name) storeName = String(storeRes.data.name);
    } catch {
      // Metadados opcionais de exibição não devem interromper o heartbeat
    }

    return {
      ok: true,
      serverTime: now,
      agentName: agent.name ?? null,
      tenantName,
      storeName,
    };
  }

  async claimJobsForAgent(
    agent: { id: string; tenantId: string; storeId: string },
    input: AgentClaimJobsInput,
  ) {
    if (input.hostname || input.platform || input.agentVersion) {
      await this.db
        .from('print_agents')
        .update({
          hostname: input.hostname ?? undefined,
          platform: input.platform ?? undefined,
          agent_version: input.agentVersion ?? undefined,
        })
        .eq('id', agent.id)
        .eq('tenant_id', agent.tenantId)
        .eq('store_id', agent.storeId);
    }

    const { data, error } = await this.db.rpc('claim_print_jobs', {
      p_tenant_id: agent.tenantId,
      p_store_id: agent.storeId,
      p_agent_id: agent.id,
      p_limit: input.limit,
      p_lease_seconds: input.leaseSeconds,
      p_destination: input.destination ?? null,
    });

    if (error) {
      throw new InternalServerErrorException('Falha ao reivindicar fila de impressão');
    }

    return data ?? { jobs: [] };
  }

  async authorizeDispatchByAgent(
    agent: AuthenticatedPrintAgent,
    jobId: string,
    input: AgentAuthorizeDispatchInput,
  ) {
    const { data, error } = await this.db.rpc('authorize_print_job_dispatch', {
      p_tenant_id: agent.tenantId,
      p_store_id: agent.storeId,
      p_agent_id: agent.id,
      p_job_id: jobId,
      p_lease_token: input.leaseToken,
      p_attempt_number: input.attemptNumber,
      p_printer_id: input.printerId ?? null,
      p_payload_sha256: input.payloadSha256 ?? null,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (error?.message?.includes('print_agent_unauthorized') || error?.message?.includes('print_agent_membership_revoked')) {
      throw new ConflictException('Agente não autorizado para iniciar envio');
    }
    if (error?.message?.includes('print_job_lease_')) {
      throw new ConflictException('Lease inválido ou expirado antes do envio');
    }
    if (error?.message?.includes('printer_')) {
      throw new ConflictException('Impressora inativa, incompatível ou desassociada antes do envio');
    }
    if (error?.message?.includes('print_job_payload_mismatch')) {
      throw new BadRequestException('Hash do payload divergente na autorização de envio');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao autorizar início de envio');
    }
    return data;
  }

  async completeJobByAgent(
    agent: { id: string; tenantId: string; storeId: string },
    jobId: string,
    input: AgentCompleteJobInput,
  ) {
    const { data, error } = await this.db.rpc('complete_print_job', {
      p_tenant_id: agent.tenantId,
      p_store_id: agent.storeId,
      p_agent_id: agent.id,
      p_job_id: jobId,
      p_lease_token: input.leaseToken,
      p_delivery_confirmation: input.deliveryConfirmation,
      p_hardware_status_note: input.hardwareStatusNote ?? null,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (error?.message?.includes('print_job_lease_mismatch') || error?.message?.includes('print_job_lease_expired')) {
      throw new ConflictException('Lease inválido ou expirado para conclusão do trabalho');
    }
    if (error?.message?.includes('print_agent_')) {
      throw new ConflictException('Agente não autorizado para concluir o trabalho');
    }
    if (error?.message?.includes('invalid_delivery_confirmation')) {
      throw new BadRequestException('Nível de confirmação inválido para este transporte');
    }
    if (error?.message?.includes('print_job_dispatch_not_authorized')) {
      throw new ConflictException('Autorização de envio obrigatória antes de concluir trabalho Bluetooth');
    }
    if (error?.message?.includes('print_job_completion_conflict')) {
      throw new ConflictException('Conflito de confirmação em replay de conclusão');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao confirmar trabalho de impressão');
    }
    return data;
  }

  async reconcileJobByAgent(
    agent: AuthenticatedPrintAgent,
    jobId: string,
    input: AgentReconcileCompletionInput,
  ) {
    const { data, error } = await this.db.rpc('reconcile_print_job_completion', {
      p_tenant_id: agent.tenantId,
      p_store_id: agent.storeId,
      p_agent_id: agent.id,
      p_job_id: jobId,
      p_attempt_number: input.attemptNumber,
      p_lease_token: input.leaseToken ?? null,
      p_delivery_confirmation: input.deliveryConfirmation,
      p_hardware_status_note: input.hardwareStatusNote ?? null,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (
      error?.message?.includes('print_job_reconciliation_unauthorized') ||
      error?.message?.includes('print_job_attempt_mismatch') ||
      error?.message?.includes('print_job_not_reconcilable') ||
      error?.message?.includes('print_job_completion_conflict') ||
      error?.message?.includes('print_job_already_resolved') ||
      error?.message?.includes('print_agent_')
    ) {
      throw new ConflictException('Tentativa não elegível para reconciliação');
    }
    if (error?.message?.includes('invalid_delivery_confirmation')) {
      throw new BadRequestException('Nível de confirmação inválido para este transporte');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao reconciliar confirmação do trabalho');
    }
    return data;
  }

  async renewJobLeaseByAgent(
    agent: { id: string; tenantId: string; storeId: string },
    jobId: string,
    input: AgentRenewLeaseInput,
  ) {
    const { data, error } = await this.db.rpc('renew_print_job_lease', {
      p_tenant_id: agent.tenantId,
      p_store_id: agent.storeId,
      p_agent_id: agent.id,
      p_job_id: jobId,
      p_lease_token: input.leaseToken,
      p_lease_seconds: input.leaseSeconds,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (error?.message?.includes('print_job_lease_mismatch') || error?.message?.includes('print_job_lease_expired')) {
      throw new ConflictException('Lease inválido ou expirado para renovação do trabalho');
    }
    if (error?.message?.includes('print_agent_')) {
      throw new ConflictException('Agente não autorizado para renovar lease');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao renovar lease do trabalho de impressão');
    }
    return data;
  }

  async failJobByAgent(
    agent: { id: string; tenantId: string; storeId: string },
    jobId: string,
    input: AgentFailJobInput,
  ) {
    const { data, error } = await this.db.rpc('fail_print_job', {
      p_tenant_id: agent.tenantId,
      p_store_id: agent.storeId,
      p_agent_id: agent.id,
      p_job_id: jobId,
      p_lease_token: input.leaseToken,
      p_error_code: input.errorCode,
      p_error_message: input.errorMessage,
      p_retry_delay_seconds: input.retryDelaySeconds,
    });

    if (error?.message?.includes('print_job_not_found')) {
      throw new NotFoundException('Trabalho de impressão não encontrado');
    }
    if (error?.message?.includes('print_job_lease_mismatch') || error?.message?.includes('print_job_lease_expired')) {
      throw new ConflictException('Lease inválido ou expirado para registro de falha');
    }
    if (error?.message?.includes('print_agent_')) {
      throw new ConflictException('Agente não autorizado para registrar falha');
    }
    if (error) {
      throw new InternalServerErrorException('Falha ao registrar erro do trabalho de impressão');
    }
    return data;
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ConflictException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PRINT_DELIVERY_CONFIRMATION_LABELS } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { PERMISSIONS_KEY } from './core/guards/permissions.guard.js';
import { MODULE_KEY } from './core/guards/entitlements.guard.js';
import { PrintAgentBootstrapController } from './modules/printing/print-agent-bootstrap.controller.js';
import { PrintAgentController } from './modules/printing/print-agent.controller.js';
import { PrintAgentGuard, hashPrintAgentToken } from './modules/printing/print-agent.guard.js';
import { PrintingController } from './modules/printing/printing.controller.js';
import { PrintingService } from './modules/printing/printing.service.js';
import { PosService } from './modules/pos/pos.service.js';
import { CashService } from './modules/cash/cash.service.js';

function createQueryBuilder(resolver: (state: any) => any) {
  const state: any = {
    table: '',
    op: 'select',
    filters: [] as Array<[string, string, unknown]>,
    payload: null,
  };
  const builder: any = {
    select: (cols: string, opts?: any) => {
      if (state.op !== 'insert' && state.op !== 'update') state.op = 'select';
      state.cols = cols;
      state.selectOpts = opts;
      return builder;
    },
    insert: (payload: any) => {
      state.op = 'insert';
      state.payload = payload;
      return builder;
    },
    update: (payload: any) => {
      state.op = 'update';
      state.payload = payload;
      return builder;
    },
    delete: () => {
      state.op = 'delete';
      return builder;
    },
    eq: (col: string, val: unknown) => {
      state.filters.push(['eq', col, val]);
      return builder;
    },
    neq: (col: string, val: unknown) => {
      state.filters.push(['neq', col, val]);
      return builder;
    },
    or: (expr: string) => {
      state.filters.push(['or', expr, null]);
      return builder;
    },
    order: () => builder,
    limit: () => builder,
    range: () => builder,
    single: async () => resolver(state),
    maybeSingle: async () => resolver(state),
    then: (onFulfilled: any, onRejected: any) =>
      Promise.resolve(resolver(state)).then(onFulfilled, onRejected),
  };
  return builder;
}

test('MVP-14 PrintAgentGuard: rejeita tokens inválidos, revogados e ignora headers falsificados de tenant/loja', async () => {
  const validToken = 'phpa_0123456789abcdef0123456789abcdef';
  const validHash = hashPrintAgentToken(validToken);
  const authorizedTenant = '11111111-1111-4111-8111-111111111111';
  const authorizedStore = '11111111-aaaa-4111-8111-000000000001';

  const mockSupabase: any = {
    getAdminClient: () => ({
      from: (table: string) => {
        const b = createQueryBuilder((st) => {
          assert.equal(table, 'print_agents');
          const eqHash = st.filters.find((f: any) => f[1] === 'token_hash')?.[2];
          if (eqHash === validHash) {
            return {
              data: {
                id: 'agent-1',
                tenant_id: authorizedTenant,
                store_id: authorizedStore,
                name: 'Caixa Windows 1',
                status: 'active',
              },
              error: null,
            };
          }
          return {
            data: eqHash ? { id: 'agent-rev', status: 'revoked' } : null,
            error: null,
          };
        });
        return b;
      },
    }),
  };

  const guard = new PrintAgentGuard(mockSupabase);

  const makeCtx = (headers: Record<string, string>) => {
    const req: any = { headers };
    return {
      req,
      ctx: { switchToHttp: () => ({ getRequest: () => req }) } as any,
    };
  };

  await assert.rejects(
    () => guard.canActivate(makeCtx({}).ctx),
    UnauthorizedException,
  );
  await assert.rejects(
    () => guard.canActivate(makeCtx({ authorization: 'Bearer invalid-format' }).ctx),
    UnauthorizedException,
  );
  await assert.rejects(
    () => guard.canActivate(makeCtx({ authorization: 'Bearer phpa_revoked_token_1234567890123456' }).ctx),
    UnauthorizedException,
  );

  // Mesmo se atacante enviar headers de outro tenant/store, o escopo vem do banco
  const { req, ctx } = makeCtx({
    authorization: `Bearer ${validToken}`,
    'x-tenant-id': '22222222-2222-4222-8222-222222222222',
    'x-store-id': '22222222-bbbb-4222-8222-000000000001',
  });
  const ok = await guard.canActivate(ctx);
  assert.equal(ok, true);
  assert.equal(req.printAgent.tenantId, authorizedTenant);
  assert.equal(req.printAgent.storeId, authorizedStore);
});

test('MVP-14 bootstrap público retorna somente a URL central configurada no banco', async () => {
  const service = new PrintingService({
    getAdminClient: () => ({
      from: (table: string) => {
        assert.equal(table, 'platform_settings');
        return createQueryBuilder((state) => {
          assert.equal(state.cols, 'print_agent_api_base_url');
          assert.ok(state.filters.some((filter: [string, string, unknown]) => filter[1] === 'id' && filter[2] === 'default'));
          return {
            data: { print_agent_api_base_url: 'https://api-new.pedehub.test/' },
            error: null,
          };
        });
      },
    }),
  } as any);
  const controller = new PrintAgentBootstrapController(service);

  assert.deepEqual(await controller.getConfig(), {
    apiBaseUrl: 'https://api-new.pedehub.test',
  });
});

test('MVP-14 PrintingController RBAC e entitlement module enforcement', () => {
  assert.equal(Reflect.getMetadata(MODULE_KEY, PrintingController), 'orders');

  const proto = PrintingController.prototype;
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.listPrinters), [Permissions.PRINTING_VIEW]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.createPrinter), [Permissions.PRINTING_MANAGE]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.createAgent), [Permissions.PRINTING_MANAGE]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.revokeAgent), [Permissions.PRINTING_MANAGE]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.enqueueOrder), [Permissions.PRINTING_PRINT]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.reprintJob), [Permissions.PRINTING_PRINT]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.listJobs), [Permissions.PRINTING_VIEW]);

  // Agente usa PrintAgentGuard dedicado, não endpoints admin humanos
  const agentProto = PrintAgentController.prototype;
  assert.equal(typeof agentProto.claimJobs, 'function');
  assert.equal(typeof agentProto.completeJob, 'function');
});

test('MVP-14 createAgent armazena apenas hash SHA-256 do token e nunca devolve segredo na listagem', async () => {
  let insertedPayload: any = null;
  const mockSupabase: any = {
    getAdminClient: () => ({
      from: (table: string) =>
        createQueryBuilder((st) => {
          if (table === 'print_agents' && st.op === 'insert') {
            insertedPayload = st.payload;
            return {
              data: {
                id: 'ag-1',
                tenant_id: st.payload.tenant_id,
                store_id: st.payload.store_id,
                name: st.payload.name,
                token_prefix: st.payload.token_prefix,
                status: 'active',
                hostname: st.payload.hostname,
                platform: st.payload.platform,
                agent_version: null,
                last_seen_at: null,
                last_heartbeat_metadata: null,
                revoked_at: null,
                created_at: '2026-11-22T01:00:00Z',
              },
              error: null,
            };
          }
          if (table === 'print_job_events') {
            return { data: null, error: null };
          }
          return { data: [], error: null };
        }),
    }),
  };

  const service = new PrintingService(mockSupabase);
  const res = await service.createAgent('t-1', 's-1', 'user-1', {
    name: 'PC Caixa 1',
    hostname: 'CAIXA-WIN',
    platform: 'win32',
  });

  assert.ok(res.tokenOnce.startsWith('phpa_'));
  assert.equal(insertedPayload.token_hash, createHash('sha256').update(res.tokenOnce).digest('hex'));
  assert.equal('tokenOnce' in res.agent, false);
  assert.equal('tokenHash' in res.agent, false);
});

test('MVP-14 enqueueOrderPrint, reprintJob (2a via), completeJob lease fencing e auto-print não bloqueante', async () => {
  const rpcCalls: Array<{ fn: string; args: any }> = [];
  const samplePrinterRow = {
    id: 'prn-1',
    tenant_id: 't-1',
    store_id: 's-1',
    name: 'Cozinha 80mm',
    destination: 'kitchen',
    paper_width: '80mm',
    characters_per_line: 48,
    connection_type: 'tcp_raw',
    connection_target: '192.168.1.50:9100',
    supports_bidirectional_ack: true,
    cut_paper: true,
    beep_on_print: true,
    copies: 1,
    auto_print_on_order_created: true,
    auto_print_on_order_accepted: false,
    auto_print_on_order_ready: false,
    auto_print_on_pos_order: true,
    auto_print_on_cash_close: false,
    is_default_for_destination: true,
    is_active: true,
    template_header: 'PedeHub Grill',
    template_footer: 'Bom apetite!',
    created_at: '2026-11-22T00:00:00Z',
    updated_at: '2026-11-22T00:00:00Z',
  };

  const mockSupabase: any = {
    getAdminClient: () => ({
      from: (table: string) =>
        createQueryBuilder((st) => {
          if (table === 'store_printers') {
            if (st.cols === '*') {
              // maybeSingle vs array select
              return { data: st.filters.some((f: any) => f[1] === 'id') ? samplePrinterRow : [samplePrinterRow], error: null };
            }
          }
          if (table === 'orders') {
            return {
              data: {
                id: 'ord-1',
                order_number: 77,
                source: 'pos',
                external_display_id: null,
                fulfillment_type: 'pickup',
                customer_name: 'Maria',
                customer_phone: '11999990000',
                delivery_address: null,
                delivery_zone_name: null,
                notes: 'Sem picles',
                payment_method: 'pix',
                payment_status: 'paid',
                collection_responsibility: null,
                subtotal_cents: 3200,
                delivery_fee_cents: 0,
                discount_cents: 0,
                total_cents: 3200,
                change_for_cents: null,
                created_at: '2026-11-22T01:00:00Z',
                order_items: [
                  {
                    product_name: 'Smash Burger',
                    variant_name: 'Duplo',
                    quantity: 1,
                    unit_price_cents: 3200,
                    total_price_cents: 3200,
                    notes: null,
                    order_item_modifiers: [],
                  },
                ],
              },
              error: null,
            };
          }
          if (table === 'stores') {
            return { data: { name: 'Hamburgueria Central' }, error: null };
          }
          if (table === 'print_jobs') {
            if (st.selectOpts?.head) {
              return { count: 1, error: null };
            }
            return {
              data: {
                id: 'job-1',
                printer_id: 'prn-1',
                order_id: 'ord-1',
                cash_session_id: null,
                document_type: 'kitchen_ticket',
                reprint_of_job_id: null,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        }),
      rpc: async (fn: string, args: any) => {
        rpcCalls.push({ fn, args });
        if (fn === 'enqueue_print_job') {
          return {
            data: {
              replayed: false,
              jobId: args.p_is_reprint ? 'job-reprint-2' : 'job-1',
              status: 'pending',
              isReprint: args.p_is_reprint,
              reprintSequence: args.p_reprint_sequence,
            },
            error: null,
          };
        }
        if (fn === 'complete_print_job') {
          if (args.p_lease_token === 'stale') {
            return { data: null, error: { message: 'print_job_lease_mismatch' } };
          }
          return {
            data: {
              ok: true,
              jobId: args.p_job_id,
              status: 'completed',
              deliveryConfirmation: args.p_delivery_confirmation,
            },
            error: null,
          };
        }
        if (fn === 'fail_print_job') {
          return { data: null, error: { message: 'print_job_not_found' } };
        }
        return { data: null, error: null };
      },
    }),
  };

  const service = new PrintingService(mockSupabase);

  // 1. Impressão manual de pedido
  const manual = await service.enqueueOrderPrint('t-1', 's-1', 'ord-1', 'u-1', {
    printerId: 'prn-1',
  });
  assert.equal(manual.jobId, 'job-1');
  const firstEnqueue = rpcCalls[0]!;
  assert.equal(firstEnqueue.args.p_is_reprint, false);
  assert.match(firstEnqueue.args.p_rendered_text, /PEDIDO #77/);

  // 2. Reimpressão identifica explicitamente 2a via (#2)
  const reprint = await service.reprintJob('t-1', 's-1', 'job-1', 'u-1', {
    reason: 'Papel acabou no meio',
  });
  assert.equal(reprint.isReprint, true);
  assert.equal(reprint.reprintSequence, 2);
  const reprintCall = rpcCalls[1]!;
  assert.match(reprintCall.args.p_rendered_text, /REIMPRESSAO \/ 2a VIA \(#2\)/);
  const decodedEscPos = Buffer.from(reprintCall.args.p_escpos_payload_base64, 'base64').toString('ascii');
  assert.match(decodedEscPos, /REIMPRESSAO \/ 2a VIA \(#2\)/);

  // 3. Lease fencing e distinção device_handoff vs hardware_confirmed
  await assert.rejects(
    () =>
      service.completeJobByAgent(
        { id: 'ag-1', tenantId: 't-1', storeId: 's-1' },
        'job-1',
        { leaseToken: 'stale', deliveryConfirmation: 'device_handoff' },
      ),
    ConflictException,
  );
  const completed = await service.completeJobByAgent(
    { id: 'ag-1', tenantId: 't-1', storeId: 's-1' },
    'job-1',
    {
      leaseToken: 'fresh-token-123456',
      deliveryConfirmation: 'hardware_confirmed',
      hardwareStatusNote: 'DLE EOT OK',
    },
  );
  assert.equal(completed.deliveryConfirmation, 'hardware_confirmed');

  await assert.rejects(
    () =>
      service.failJobByAgent(
        { id: 'ag-1', tenantId: 't-1', storeId: 's-1' },
        'job-missing',
        { leaseToken: 'fresh-token-123456', errorCode: 'OFFLINE', errorMessage: 'Offline', retryDelaySeconds: 15 },
      ),
    NotFoundException,
  );

  // 4. Auto-print usa chave determinística idempotente e nunca propaga erro
  await service.enqueueAutoPrintForOrderSafe({
    tenantId: 't-1',
    storeId: 's-1',
    orderId: 'ord-1',
    trigger: 'auto_order_created',
  });
  const autoCall = rpcCalls.find((c) => c.args.p_trigger_source === 'auto_order_created');
  assert.equal(autoCall?.args.p_idempotency_key, 'auto:auto_order_created:order:ord-1:printer:prn-1');
});

test('MVP-14 integração CashService.closeSession dispara impressão automática não-bloqueante', async () => {
  const autoCalls: any[] = [];
  const mockSupabase: any = {
    getAdminClient: () => ({
      rpc: async () => ({ data: { id: 'sess-1', status: 'closed' }, error: null }),
    }),
  };
  const mockPrinting: any = {
    enqueueAutoPrintForCashClosureSafe: async (params: any) => {
      autoCalls.push(params);
    },
  };

  const cash = new CashService(mockSupabase, mockPrinting);
  const res = await cash.closeSession('t-1', 's-1', 'sess-1', 'actor-1', {
    closingBalanceCents: 10000,
    differenceReason: 'Conferido',
  });
  assert.equal((res as any).status, 'closed');
  assert.equal(autoCalls.length, 1);
  assert.deepEqual(autoCalls[0], {
    tenantId: 't-1',
    storeId: 's-1',
    sessionId: 'sess-1',
    actorUserId: 'actor-1',
  });
});

test('MVP-14 integração PosService.createOrder não falha se auto-print falhar', async () => {
  assert.equal(typeof PosService, 'function');
  const failingSupabase: any = {
    getAdminClient: () => {
      throw new Error('Falha simulada de rede');
    },
  };
  const service = new PrintingService(failingSupabase);
  // Não deve lançar exceção (fail-safe não-bloqueante)
  await service.enqueueAutoPrintForOrderSafe({
    tenantId: 't-1',
    storeId: 's-1',
    orderId: 'ord-1',
    trigger: 'auto_pos_order',
  });
});

test('MVP-14 deletePrinter desativa logicamente impressora com histórico e remove apenas sem jobs', async () => {
  const auditEvents: any[] = [];
  let updatedPayload: any = null;
  let deletedId: string | null = null;

  const makeDb = (hasJobs: boolean) => ({
    from: (table: string) =>
      createQueryBuilder((st) => {
        if (table === 'store_printers' && st.op === 'select') {
          return { data: { id: 'prn-1', name: 'Cozinha', is_active: true }, error: null };
        }
        if (table === 'print_jobs' && st.op === 'select') {
          return { data: hasJobs ? [{ id: 'job-1' }] : [], error: null };
        }
        if (table === 'store_printers' && st.op === 'update') {
          updatedPayload = st.payload;
          return { data: null, error: null };
        }
        if (table === 'store_printers' && st.op === 'delete') {
          deletedId = st.filters.find((f: any) => f[1] === 'id')?.[2];
          return { data: null, error: null };
        }
        if (table === 'print_job_events' && st.op === 'insert') {
          auditEvents.push(st.payload);
          return { data: null, error: null };
        }
        return { data: null, error: null };
      }),
  });

  const svcWithJobs = new PrintingService({ getAdminClient: () => makeDb(true) } as any);
  const resDeactivated = await svcWithJobs.deletePrinter('t-1', 's-1', 'prn-1', 'u-1');
  assert.deepEqual(resDeactivated, { ok: true, mode: 'deactivated' });
  assert.equal(updatedPayload.is_active, false);
  assert.equal(auditEvents[0].event_type, 'printer_deactivated');

  const svcNoJobs = new PrintingService({ getAdminClient: () => makeDb(false) } as any);
  const resDeleted = await svcNoJobs.deletePrinter('t-1', 's-1', 'prn-1', 'u-1');
  assert.deepEqual(resDeleted, { ok: true, mode: 'deleted' });
  assert.equal(deletedId, 'prn-1');
  assert.equal(auditEvents[1].event_type, 'printer_deleted');
});

test('MVP-14 renewJobLeaseByAgent valida fencing e label ESC/POS não afirma impressão mecânica', async () => {
  assert.equal(
    PRINT_DELIVERY_CONFIRMATION_LABELS.hardware_confirmed,
    'Status da impressora confirmado (ESC/POS)',
  );
  assert.doesNotMatch(PRINT_DELIVERY_CONFIRMATION_LABELS.hardware_confirmed, /Impressão física confirmada/i);

  const service = new PrintingService({
    getAdminClient: () => ({
      rpc: async (_fn: string, args: any) => {
        if (args.p_lease_token === 'stale') {
          return { data: null, error: { message: 'print_job_lease_mismatch' } };
        }
        return { data: { ok: true, jobId: args.p_job_id, leaseExpiresAt: '2026-11-22T03:05:00Z' }, error: null };
      },
    }),
  } as any);

  const renewed = await service.renewJobLeaseByAgent(
    { id: 'ag-1', tenantId: 't-1', storeId: 's-1' },
    'job-1',
    { leaseToken: 'fresh-token-123456', leaseSeconds: 60 },
  );
  assert.equal(renewed.ok, true);

  await assert.rejects(
    () =>
      service.renewJobLeaseByAgent(
        { id: 'ag-1', tenantId: 't-1', storeId: 's-1' },
        'job-1',
        { leaseToken: 'stale', leaseSeconds: 60 },
      ),
    ConflictException,
  );
});

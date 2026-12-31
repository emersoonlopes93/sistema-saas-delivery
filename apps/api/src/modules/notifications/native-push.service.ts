import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  LEGACY_NATIVE_PUSH_CORE_CATEGORIES,
  MERCHANT_NATIVE_PUSH_CATEGORIES,
  nativeInstallationSchema,
  registerNativeDeviceSchema,
  normalizeNotificationPaymentCondition,
  resolveEventAlertBehavior,
  type OperationalNotificationEventType,
  type RoleCode,
} from "@saas/contracts";
import { canUseOperationalNotifications } from "@saas/permissions";
import { SupabaseService } from "../../core/supabase/supabase.service.js";
import { EntitlementsService } from "../../core/guards/entitlements.service.js";
import {
  DRIVER_EVENTS,
  DRIVER_ONLY_EVENTS,
  getAllowedEventTypesForRole,
  getRequiredModulesForNotificationEvent,
  isRowVisibleForActor,
} from "./notification-policy.js";
import {
  decryptNativeToken,
  encryptNativeToken,
  nativeHash,
} from "./native-push.crypto.js";
import { NativeFcmTransport } from "./native-fcm.transport.js";
import { isAssistedUser } from "./web-push.service.js";

@Injectable()
export class NativePushService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private flight?: Promise<void>;
  private stopped = false;
  readonly transport = new NativeFcmTransport();
  constructor(private readonly supabase: SupabaseService) {}
  private get db() {
    return this.supabase.getAdminClient();
  }
  config() {
    return {
      enabled: process.env.NATIVE_PUSH_ENABLED === "true",
      workerEnabled: process.env.NATIVE_PUSH_WORKER_ENABLED === "true",
    };
  }
  onModuleInit() {
    this.timer = setInterval(() => {
      void this.processPendingBatch().catch(() => {
        /* retry durable queue; never log secrets */
      });
    }, 5000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.flight;
  }
  async register(req: any, body: unknown) {
    if (!this.config().enabled)
      throw new ServiceUnavailableException("Push nativo desativado.");
    if (isAssistedUser(req.user, req.headers) || !req.user.sessionId)
      throw new ForbiddenException("Sessão não elegível.");
    const p = registerNativeDeviceSchema.safeParse(body);
    if (!p.success)
      throw new BadRequestException("Registro de dispositivo inválido.");
    const x = p.data;
    let ciphertext: string;
    try {
      ciphertext = encryptNativeToken(x.token, x.installationId);
    } catch {
      throw new ServiceUnavailableException(
        "Criptografia nativa indisponível.",
      );
    }
    const appKind = x.appKind ?? "merchant_mobile";
    const merchantAllowed = new Set<OperationalNotificationEventType>(
      MERCHANT_NATIVE_PUSH_CATEGORIES,
    );
    const filteredCategories =
      appKind === "merchant_mobile"
        ? x.categories.filter((c) => merchantAllowed.has(c))
        : x.categories;
    const targetCategories =
      filteredCategories.length > 0
        ? filteredCategories
        : [...LEGACY_NATIVE_PUSH_CORE_CATEGORIES];

    const callRegisterRpc = (categories: readonly OperationalNotificationEventType[]) =>
      this.db.rpc("register_native_push_device_v2", {
        p_installation: x.installationId,
        p_secret_hash: nativeHash(x.installationSecret),
        p_expected: x.expectedGeneration,
        p_user: req.user.id,
        p_session: req.user.sessionId,
        p_tenant: req.tenant.id,
        p_store: req.store.id,
        p_ciphertext: ciphertext,
        p_token_hash: nativeHash(x.token),
        p_categories: [...categories],
        p_sound: x.sound,
        p_vibration: x.vibration,
        p_app_kind: appKind,
      });

    let { data, error } = await callRegisterRpc(targetCategories);
    // Compatibility fallback while remote databases are still on the pre-#96 8-category CHECK constraint.
    if (
      error &&
      (error.code === "23514" ||
        error.message?.includes("native_push_devices_categories_check")) &&
      appKind === "merchant_mobile"
    ) {
      const legacySet = new Set<OperationalNotificationEventType>(
        LEGACY_NATIVE_PUSH_CORE_CATEGORIES,
      );
      const legacyCategories = targetCategories.filter((c) => legacySet.has(c));
      if (legacyCategories.length > 0 && legacyCategories.length < targetCategories.length) {
        const retry = await callRegisterRpc(legacyCategories);
        data = retry.data;
        error = retry.error;
      }
    }
    if (error?.message?.includes("generation_conflict"))
      throw new ConflictException("Registro mudou. Reconcilie o dispositivo.");
    if (error?.message?.includes("context_forbidden"))
      throw new ForbiddenException("Contexto revogado.");
    if (error || !data?.[0])
      throw new ServiceUnavailableException(
        "Não foi possível registrar o dispositivo neste momento.",
      );
    return data[0];
  }
  async list(user: string, tenant?: string, store?: string) {
    let q = this.db
      .from("native_push_devices")
      .select("id,installation_id,generation,active,sound,vibration,updated_at")
      .eq("user_id", user);
    if (tenant) q = q.eq("tenant_id", tenant);
    if (store) q = q.eq("store_id", store);
    const { data, error } = await q;
    if (error)
      throw new ServiceUnavailableException("Dispositivos indisponíveis.");
    return data;
  }
  async reconcile(body: unknown) {
    const p = nativeInstallationSchema.safeParse(body);
    if (!p.success) throw new BadRequestException("Instalação inválida.");
    // Possession of the encrypted installation capability permits recovering only its counter,
    // including a lost account-switch response. Never disclose the previous account/context.
    const { data, error } = await this.db
      .from("native_push_devices")
      .select("generation")
      .eq("installation_id", p.data.installationId)
      .eq("installation_secret_hash", nativeHash(p.data.installationSecret))
      .maybeSingle();
    if (error)
      throw new ServiceUnavailableException("Reconciliação indisponível.");
    return { generation: data ? Number(data.generation) : 0 };
  }
  async revoke(user: string, body: unknown) {
    const p = nativeInstallationSchema.safeParse(body);
    if (!p.success) throw new BadRequestException("Dispositivo inválido.");
    const { data, error } = await this.db.rpc("revoke_native_push_device", {
      p_user: user,
      p_installation: p.data.installationId,
      p_secret_hash: nativeHash(p.data.installationSecret),
      p_expected: p.data.expectedGeneration,
    });
    if (error) throw new ServiceUnavailableException("Revogação pendente.");
    return { generation: data, revoked: data !== null };
  }
  async revokeCapability(body: unknown) {
    const p = nativeInstallationSchema.safeParse(body);
    if (!p.success) throw new BadRequestException("Dispositivo inválido.");
    const { data, error } = await this.db.rpc("revoke_native_push_capability", {
      p_installation: p.data.installationId,
      p_secret_hash: nativeHash(p.data.installationSecret),
      p_expected: p.data.expectedGeneration,
    });
    if (error) throw new ServiceUnavailableException("Revogação pendente.");
    return { revoked: data === true };
  }
  async processPendingBatch(): Promise<void> {
    if (this.stopped || !this.config().enabled || !this.config().workerEnabled)
      return;
    if (this.flight) return this.flight;
    this.flight = this.batch().finally(() => {
      this.flight = undefined;
    });
    return this.flight;
  }
  private async batch() {
    const { error } = await this.db.rpc("enqueue_native_push_batch");
    if (error) throw new Error("native_enqueue_failed");
    const claimed = await this.db.rpc("claim_native_push_batch");
    if (claimed.error) throw new Error("native_claim_failed");
    await Promise.all((claimed.data ?? []).map((q: any) => this.deliver(q)));
  }
  private async finish(q: any, status: string, code: string, invalid = false) {
    const result = await this.db.rpc("finish_native_push_delivery", {
      p_id: q.id,
      p_lease: q.lease_token,
      p_status: status,
      p_code: code,
      p_invalid: invalid,
    });
    if (result.error) throw new Error("native_finalize_failed");
  }
  private async deliver(q: any) {
    try {
      const { data: d, error: de } = await this.db
        .from("native_push_devices")
        .select("*")
        .eq("id", q.device_id)
        .single();
      const { data: n, error: ne } = await this.db
        .from("operational_notifications")
        .select("*")
        .eq("id", q.notification_id)
        .single();
      if (de || ne) throw new Error("native_read_failed");
      if (
        !d.active ||
        Number(d.generation) !== Number(q.generation) ||
        n.tenant_id !== d.tenant_id ||
        n.store_id !== d.store_id
      )
        return this.finish(q, "skipped", "context_changed");
      const token = decryptNativeToken(d.token_ciphertext, d.installation_id);
      const bearer = await this.transport.prepare();
      const { data: m, error: me } = await this.db
        .from("tenant_memberships")
        .select("roles!inner(code)")
        .eq("tenant_id", d.tenant_id)
        .eq("user_id", d.user_id)
        .eq("status", "active")
        .maybeSingle();
      if (me) throw new Error("native_auth_failed");
      const role = (m as any)?.roles?.code as RoleCode;
      const event = n.event_type as OperationalNotificationEventType;
      const appKind = (d.app_kind as string | undefined) ?? "merchant_mobile";
      if (
        (appKind === "merchant_mobile" && DRIVER_ONLY_EVENTS.has(event)) ||
        (appKind === "driver_mobile" &&
          (role !== "driver" || !DRIVER_EVENTS.includes(event)))
      ) {
        return this.finish(q, "skipped", "audience");
      }
      if (
        !role ||
        !canUseOperationalNotifications(role) ||
        !d.categories.includes(event) ||
        !isRowVisibleForActor(
          n,
          d.user_id,
          role,
          new Set(getAllowedEventTypesForRole(role)),
        )
      )
        return this.finish(q, "skipped", "policy");
      // Para eventos de corrida do entregador, confirma estado e versão atuais no pedido antes de enviar.
      if (
        appKind === "driver_mobile" &&
        n.order_id &&
        (event === "delivery.assigned" || event === "order.ready")
      ) {
        const { data: ord, error: oe } = await this.db
          .from("orders")
          .select("assigned_driver_id,assignment_version,operational_status")
          .eq("tenant_id", d.tenant_id)
          .eq("store_id", d.store_id)
          .eq("id", n.order_id)
          .maybeSingle();
        if (oe) throw new Error("native_order_read_failed");
        const metaVer = n.metadata_sanitized?.assignmentVersion;
        if (
          !ord ||
          String(ord.assigned_driver_id ?? "") !== String(d.user_id) ||
          ord.operational_status === "canceled" ||
          ord.operational_status === "delivered" ||
          (event === "delivery.assigned" &&
            typeof metaVer === "number" &&
            Number(ord.assignment_version) !== metaVer) ||
          (event === "order.ready" && ord.operational_status !== "ready")
        ) {
          return this.finish(q, "skipped", "stale_assignment");
        }
      }
      const ent = await new EntitlementsService(
        this.supabase,
      ).checkTenantModules(
        d.tenant_id,
        getRequiredModulesForNotificationEvent(event),
      );
      if (!ent.ok) {
        if (ent.reason === "transient_error")
          throw new Error("native_entitlements_unavailable");
        return this.finish(q, "skipped", "entitlements");
      }
      const { data: pr, error: pe } = await this.db
        .from("user_operational_alert_preferences")
        .select("preferences")
        .eq("user_id", d.user_id)
        .eq("tenant_id", d.tenant_id)
        .eq("store_id", d.store_id)
        .maybeSingle();
      if (pe) throw new Error("native_preferences_unavailable");
      const prefs = {
        ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
        ...pr?.preferences,
      };
      if (prefs.snoozedUntil && Date.parse(prefs.snoozedUntil) > Date.now())
        return this.finish(q, "skipped", "snoozed");
      const behavior = resolveEventAlertBehavior(event, prefs);
      if (!behavior.enabled)
        return this.finish(q, "skipped", "event_disabled");
      const hasExplicitEventMode = Boolean(prefs.eventModes?.[event]);
      const sound = hasExplicitEventMode
        ? behavior.sound
        : Boolean(d.sound && behavior.sound);
      const voice = Boolean(behavior.voice);
      // Final authoritative session/context/generation/lease gate after OAuth and all policy reads.
      const ready = await this.db.rpc("native_push_ready", {
        p_id: q.id,
        p_lease: q.lease_token,
      });
      if (ready.error) throw new Error("native_final_gate_failed");
      if (!ready.data || !this.config().enabled || !this.config().workerEnabled)
        return this.finish(q, "skipped", "lease_or_context");
      const voiceVolume = Number.isFinite(Number(prefs.voiceVolume))
        ? Math.max(0, Math.min(1, Number(prefs.voiceVolume)))
        : 0.9;
      const result = await this.transport.send(
        token,
        {
          eventId: n.id,
          generation: String(d.generation),
          installationId: d.installation_id,
          channel: `orders_${sound ? "sound" : "silent"}_${d.vibration ? "vibrate" : "quiet"}`,
          eventType: event,
          origin: typeof n.origin === "string" ? n.origin : "system",
          alertMode: behavior.mode,
          sound: sound ? "1" : "0",
          voice: voice ? "1" : "0",
          voiceVolume: voiceVolume.toFixed(2),
          vibrate: d.vibration ? "1" : "0",
          paymentCondition: normalizeNotificationPaymentCondition(n.metadata_sanitized?.paymentCondition),
        },
        bearer,
      );
      await this.finish(
        q,
        result === "sent" ? "sent" : result === "retry" ? "pending" : "failed",
        result,
        result === "invalid",
      );
    } catch {
      await this.finish(q, "pending", "transient");
    }
  }
}

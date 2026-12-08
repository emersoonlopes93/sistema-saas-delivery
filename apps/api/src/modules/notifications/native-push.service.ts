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
  nativeInstallationSchema,
  registerNativeDeviceSchema,
  type OperationalNotificationEventType,
  type RoleCode,
} from "@saas/contracts";
import { hasPermission, Permissions } from "@saas/permissions";
import { SupabaseService } from "../../core/supabase/supabase.service.js";
import { EntitlementsService } from "../../core/guards/entitlements.service.js";
import {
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
    const { data, error } = await this.db.rpc("register_native_push_device", {
      p_installation: x.installationId,
      p_secret_hash: nativeHash(x.installationSecret),
      p_expected: x.expectedGeneration,
      p_user: req.user.id,
      p_session: req.user.sessionId,
      p_tenant: req.tenant.id,
      p_store: req.store.id,
      p_ciphertext: ciphertext,
      p_token_hash: nativeHash(x.token),
      p_categories: x.categories,
      p_sound: x.sound,
      p_vibration: x.vibration,
    });
    if (error?.message?.includes("generation_conflict"))
      throw new ConflictException("Registro mudou. Reconcilie o dispositivo.");
    if (error?.message?.includes("context_forbidden"))
      throw new ForbiddenException("Contexto revogado.");
    if (error || !data?.[0])
      throw new ServiceUnavailableException(
        "Não foi possível registrar o dispositivo.",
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
      if (
        !role ||
        !hasPermission(role, Permissions.ORDERS_VIEW) ||
        !d.categories.includes(event) ||
        !isRowVisibleForActor(
          n,
          d.user_id,
          role,
          new Set(getAllowedEventTypesForRole(role)),
        )
      )
        return this.finish(q, "skipped", "policy");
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
      const categoryPreference: Record<string, string> = {
        "order.created": "newOrderSoundEnabled",
        "order.canceled": "orderCanceledSoundEnabled",
        "order.ready": "orderReadySoundEnabled",
        "courier.arrived_at_store": "courierArrivedSoundEnabled",
        "integration.degraded": "integrationDegradedSoundEnabled",
      };
      const sound =
        d.sound &&
        prefs.soundEnabled &&
        (prefs as any)[categoryPreference[event] ?? "soundEnabled"] !== false;
      // Final authoritative session/context/generation/lease gate after OAuth and all policy reads.
      const ready = await this.db.rpc("native_push_ready", {
        p_id: q.id,
        p_lease: q.lease_token,
      });
      if (ready.error) throw new Error("native_final_gate_failed");
      if (!ready.data || !this.config().enabled || !this.config().workerEnabled)
        return this.finish(q, "skipped", "lease_or_context");
      const result = await this.transport.send(
        token,
        {
          eventId: n.id,
          generation: String(d.generation),
          installationId: d.installation_id,
          channel: `orders_${sound ? "sound" : "silent"}_${d.vibration ? "vibrate" : "quiet"}`,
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

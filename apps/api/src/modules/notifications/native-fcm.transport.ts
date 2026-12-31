import { readFileSync } from "node:fs";
import { createSign } from "node:crypto";

export type NativeMessage = {
  eventId: string;
  generation: string;
  installationId: string;
  channel: string;
  eventType?: string;
  origin?: string;
  alertMode?: string;
  sound?: string;
  voice?: string;
  voiceVolume?: string;
  vibrate?: string;
  paymentCondition?: string;
};
export type NativeSendResult = "sent" | "retry" | "invalid" | "failed";
/** Fixed Google endpoints, strict TLS, no redirects, bounded requests, no provider body in logs. */
export class NativeFcmTransport {
  private bearer?: { token: string; expires: number };
  private flight?: Promise<string>;
  private credentials() {
    const path = process.env.NATIVE_PUSH_FCM_CREDENTIALS_FILE;
    if (!path) throw new Error("native_fcm_unconfigured");
    const c = JSON.parse(readFileSync(path, "utf8"));
    if (
      !/^[a-z][a-z0-9-]{4,62}$/.test(c.project_id) ||
      typeof c.client_email !== "string" ||
      typeof c.private_key !== "string"
    )
      throw new Error("native_fcm_invalid_config");
    return c as {
      project_id: string;
      client_email: string;
      private_key: string;
    };
  }
  async prepare(): Promise<string> {
    if (this.bearer && this.bearer.expires > Date.now() + 60_000)
      return this.bearer.token;
    if (!this.flight)
      this.flight = this.obtain().finally(() => {
        this.flight = undefined;
      });
    return this.flight;
  }
  private async obtain() {
    const c = this.credentials();
    const now = Math.floor(Date.now() / 1000);
    const encode = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString("base64url");
    const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: c.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`;
    const signature = createSign("RSA-SHA256")
      .update(unsigned)
      .sign(c.private_key, "base64url");
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${unsigned}.${signature}`,
      }),
    });
    if (!response.ok) throw new Error("native_fcm_oauth_failed");
    const result = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };
    if (!result.access_token || !Number.isFinite(result.expires_in))
      throw new Error("native_fcm_oauth_failed");
    this.bearer = {
      token: result.access_token,
      expires: Date.now() + result.expires_in * 1000,
    };
    return result.access_token;
  }
  async send(
    token: string,
    data: NativeMessage,
    bearer: string,
  ): Promise<NativeSendResult> {
    const c = this.credentials();
    // Data-only: the native service owns display and persisted deduplication, including cold starts.
    const response = await fetch(
      `https://fcm.googleapis.com/v1/projects/${c.project_id}/messages:send`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: { token, data, android: { priority: "high", ttl: "60s" } },
        }),
      },
    );
    if (response.ok) return "sent";
    if (response.status === 401) {
      this.bearer = undefined;
      return "retry";
    }
    if (response.status === 429 || response.status >= 500) return "retry";
    const body = (await response.json().catch(() => ({}))) as any;
    return body?.error?.details?.some(
      (e: any) => e.errorCode === "UNREGISTERED",
    )
      ? "invalid"
      : "failed";
  }
}

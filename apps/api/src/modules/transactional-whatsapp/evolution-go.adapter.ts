import { normalizeBrazilianWhatsappPhone } from './policy.js';
import type { TransactionalWhatsappTransport, TransportResult } from './transport.js';

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null;
type Fetch = typeof fetch;
export type EvolutionConnection = 'connected' | 'connecting' | 'disconnected' | 'unavailable';

export class EvolutionGoError extends Error {
  constructor(readonly kind: 'rejected' | 'uncertain' | 'invalid_response' | 'pairing_requires_passkey') {
    super('Evolution Go request could not be confirmed');
  }
}

// Base URL and secrets are server-owned, never supplied by a merchant/browser.
export class EvolutionGoAdapter implements TransactionalWhatsappTransport {
  private readonly origin: string;
  constructor(
    baseUrl: string,
    private readonly instanceToken: (storeId: string) => Promise<string | null>,
    private readonly request: Fetch = fetch,
  ) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new Error('Evolution Go requires an HTTPS origin');
    }
    this.origin = url.origin;
  }

  private async call(
    path: string,
    key: string,
    method: 'GET' | 'POST' | 'DELETE',
    body?: JsonObject,
    allowEmptyData = false,
    timeoutMs = 10000,
  ): Promise<JsonObject> {
    if (!key || /[\r\n]/.test(key)) throw new EvolutionGoError('rejected');
    let response: Response;
    try {
      response = await this.request(this.origin + path, {
        method, headers: { apikey: key, accept: 'application/json', ...(body ? {'content-type':'application/json'} : {}) },
        ...(body ? {body: JSON.stringify(body)} : {}),
        redirect: 'error', signal: AbortSignal.timeout(Math.max(250, timeoutMs)),
      });
    } catch {
      throw new EvolutionGoError('uncertain');
    }
    // Do not trust the body of an upstream failure or log recipient/token data.
    if (!response.ok) throw new EvolutionGoError([401,403].includes(response.status) ? 'rejected' : 'uncertain');
    try {
      const raw = object(await response.json());
      const data = object(raw?.data);
      if (raw?.message !== 'success' || (!data && !(allowEmptyData && raw.data === undefined))) throw new Error();
      return data ?? {};
    } catch {
      throw new EvolutionGoError('invalid_response');
    }
  }

  private async key(storeId: string): Promise<string> {
    const key = await this.instanceToken(storeId);
    if (!key) throw new EvolutionGoError('rejected');
    return key;
  }

  // A global key is used exclusively for provisioning, never for sending.
  // Instance name/id/token must be generated and persisted server-side before calling this.
  async createInstance(globalKey: string, input: { instanceId: string; name: string; token: string }): Promise<void> {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(input.instanceId) || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.name) || input.token.length < 32) {
      throw new EvolutionGoError('rejected');
    }
    await this.call('/instance/create', globalKey, 'POST', input);
  }

  async connect(storeId: string): Promise<void> {
    await this.call('/instance/connect', await this.key(storeId), 'POST', {subscribe:['CONNECTION','QRCODE']});
  }

  private async flags(
    key: string,
    timeoutMs = 10000,
  ): Promise<{ connected: boolean; loggedIn: boolean; instanceId: string | null; phone: string | null } | null> {
    const d = await this.call('/instance/status', key, 'GET', undefined, false, timeoutMs);
    const boolean = (a: unknown, b: unknown): boolean | undefined => {
      if (a !== undefined && b !== undefined && a !== b) return undefined;
      const value = a ?? b;
      return typeof value === 'boolean' ? value : undefined;
    };
    const connected = boolean(d.Connected,d.connected);
    const loggedIn = boolean(d.LoggedIn,d.loggedIn);
    if (connected === undefined || loggedIn === undefined) return null;
    const rawInstanceId =
      [d.Id, d.id, d.InstanceId, d.instanceId, d.InstanceName, d.instanceName, d.Name, d.name].find(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      ) ?? null;
    const rawPhone =
      [d.Jid, d.jid, d.OwnerJid, d.ownerJid, d.Phone, d.phone, d.Number, d.number].find(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      ) ?? null;
    const strippedPhone = rawPhone ? rawPhone.trim().replace(/:.*$/, '').replace(/@.*$/, '') : null;
    const normalizedPhone = strippedPhone ? normalizeBrazilianWhatsappPhone(strippedPhone) : null;
    return {
      connected,
      loggedIn,
      instanceId: rawInstanceId ? rawInstanceId.trim() : null,
      phone: normalizedPhone,
    };
  }

  async status(storeId: string): Promise<EvolutionConnection> {
    try {
      const flags = await this.flags(await this.key(storeId));
      if (!flags) return 'unavailable';
      return flags.connected && flags.loggedIn ? 'connected' : flags.connected ? 'connecting' : 'disconnected';
    } catch { return 'unavailable'; }
  }

  // This operation may start an instance on the provider. It must be used
  // solely inside an explicit, serialized pairing flow, never status polling.
  async qr(storeId: string): Promise<string | null> {
    const key = await this.key(storeId);
    const flags = await this.flags(key);
    if (!flags || flags.loggedIn) return null;
    const data = await this.call('/instance/qr', key, 'GET');
    // v0.7.3 may return a WebAuthn ceremony with no QR. Do not expose
    // its token-bearing URL/code or pretend that it is an ordinary QR.
    if (typeof data.passkeyStage === 'string' && data.passkeyStage.trim()) {
      throw new EvolutionGoError('pairing_requires_passkey');
    }
    const value = data.Qrcode ?? data.qrcode;
    if (typeof value !== 'string' || !value || value.length > 750_000) return null;
    const base64 = value.replace(/^data:image\/png;base64,/, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) return null;
    const bytes = Buffer.from(base64,'base64');
    // Accept only PNG image data, not HTML/SVG, links or arbitrary data URIs.
    if (bytes.length < 24 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') return null;
    return 'data:image/png;base64,' + base64;
  }

  async pair(storeId: string, phone: string): Promise<string> {
    const number=normalizeBrazilianWhatsappPhone(phone);
    if(!number) throw new EvolutionGoError('rejected');
    const key=await this.key(storeId);
    const flags=await this.flags(key);
    if(!flags || flags.loggedIn) throw new EvolutionGoError('rejected');
    const data=await this.call('/instance/pair',key,'POST',{phone:number});
    const code=data.PairingCode ?? data.pairingCode;
    if(typeof code!=='string' || !/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(code)) throw new EvolutionGoError('invalid_response');
    return code.toUpperCase();
  }

  async disconnect(storeId: string): Promise<void> {
    await this.call('/instance/disconnect', await this.key(storeId), 'POST', undefined, true);
  }

  async logout(storeId: string): Promise<void> {
    await this.call('/instance/logout', await this.key(storeId), 'DELETE', undefined, true);
  }

  async sendText(input: {
    storeId: string;
    phone: string;
    text: string;
    beforeDispatch?: () => Promise<boolean>;
    timeoutMs?: number;
    expectedIdentity?: { instanceId?: string; senderPhone?: string };
  }): Promise<TransportResult> {
    const number = normalizeBrazilianWhatsappPhone(input.phone);
    if (!number) return {state:'failed',reason:'invalid_recipient'};
    if (!input.text.trim() || input.text.length > 4000) return {state:'failed',reason:'rejected'};
    const deadlineMs = typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? Date.now() + input.timeoutMs : null;
    const remainingMs = (cap: number): number | null => {
      if (!deadlineMs) return cap;
      const left = deadlineMs - Date.now();
      return left >= 250 ? Math.min(cap, left) : null;
    };
    let key: string;
    try {
      key = await this.key(input.storeId);
      const statusTimeout = remainingMs(10000);
      if (statusTimeout === null) return {state:'failed',reason:'rejected'};
      // v0.7.3 sendText can start/reconnect a session internally. Do not
      // initiate sends on an offline, unauthenticated or unknown session.
      const flags = await this.flags(key, statusTimeout);
      if (!flags?.connected || !flags.loggedIn) return {state:'failed',reason:'not_connected'};
      if (
        input.expectedIdentity?.instanceId &&
        flags.instanceId &&
        flags.instanceId.toLowerCase() !== input.expectedIdentity.instanceId.trim().toLowerCase()
      ) {
        return {state:'failed',reason:'rejected'};
      }
      if (input.expectedIdentity?.senderPhone && flags.phone) {
        const expectedPhone = normalizeBrazilianWhatsappPhone(input.expectedIdentity.senderPhone);
        if (!expectedPhone || flags.phone !== expectedPhone) {
          return {state:'failed',reason:'rejected'};
        }
      }
    } catch { return {state:'failed',reason:'not_connected'}; }
    try {
      if (input.beforeDispatch && !(await input.beforeDispatch())) return {state:'suppressed'};
    } catch { return {state:'suppressed'}; }
    const sendTimeout = remainingMs(10000);
    if (sendTimeout === null) return {state:'failed',reason:'rejected'};
    try {
      const data = await this.call('/send/text',key,'POST',{number,text:input.text,formatJid:true},false,sendTimeout);
      const messageId = object(data.Info)?.ID ?? data.messageId;
      if (typeof messageId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(messageId)) return {state:'uncertain'};
      return {state:'accepted',providerMessageId:messageId};
    } catch (err) {
      // After an attempted send, all ambiguous outcomes remain uncertain;
      // the caller must never automatically repeat them.
      return err instanceof EvolutionGoError && err.kind === 'rejected'
        ? {state:'failed',reason:'rejected'} : {state:'uncertain'};
    }
  }
}

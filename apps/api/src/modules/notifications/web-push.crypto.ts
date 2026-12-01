import {
  createCipheriv,
  createECDH,
  createHash,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';

/**
 * Pure Node.js RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) Web Push implementation
 * with strict provider allowlist, DNS-rebinding-resistant IP pinning, and socket-level SSRF protection.
 */

const DEFAULT_ALLOWED_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);

const DEFAULT_ALLOWED_HOST_SUFFIXES = [
  '.push.apple.com',
  '.notify.windows.com',
];

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family?: number }>>;

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0) return true; // IETF protocol assignments
    if (a === 198 && b !== undefined && (b === 18 || b === 19 || b === 51)) return true; // benchmark / TEST-NET-2
    if (a === 203 && b === 0) return true; // TEST-NET-3
    if (a !== undefined && a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe80:') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (lower.startsWith('ff')) return true; // Multicast
    if (lower.startsWith('::ffff:')) return isPrivateOrReservedIp(lower.slice(7));
    return false;
  }
  return true;
}

export function isAllowedPushProviderHost(
  hostname: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host || net.isIP(host)) return false;
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return false;
  }
  if (DEFAULT_ALLOWED_EXACT_HOSTS.has(host)) return true;
  if (DEFAULT_ALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)) {
    return true;
  }
  const extraRaw = env.WEB_PUSH_ALLOWED_HOSTS?.trim();
  if (extraRaw) {
    for (const token of extraRaw.split(',')) {
      const rule = token.trim().toLowerCase();
      if (!rule || net.isIP(rule)) continue;
      if (rule.startsWith('.')) {
        if (host.endsWith(rule) && host.length > rule.length) return true;
      } else if (host === rule) {
        return true;
      }
    }
  }
  return false;
}

export interface ValidatedPushEndpoint {
  url: URL;
  pinnedAddress: string;
  family: 4 | 6;
}

export async function assertSafePushEndpoint(
  rawUrl: string,
  lookup: DnsLookupFn = (h) => dns.lookup(h, { all: true }),
  env: NodeJS.ProcessEnv = process.env,
  dnsTimeoutMs = 2000,
): Promise<ValidatedPushEndpoint> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Endpoint de Web Push inválido.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Endpoint de Web Push deve usar HTTPS sem credenciais.');
  }
  if (url.port && url.port !== '443') {
    throw new Error('Porta não permitida para endpoint de Web Push.');
  }
  const host = url.hostname.toLowerCase();
  if (!isAllowedPushProviderHost(host, env)) {
    throw new Error('Provedor de Web Push não autorizado pela política de segurança.');
  }

  let resolved: Array<{ address: string; family?: number }>;
  try {
    resolved = await Promise.race([
      lookup(host),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('DNS timeout')), dnsTimeoutMs),
      ),
    ]);
  } catch {
    throw new Error('Não foi possível resolver o host do endpoint de Web Push.');
  }

  if (!resolved.length || resolved.some((entry) => isPrivateOrReservedIp(entry.address))) {
    throw new Error('Host de Web Push resolve para endereço privado ou reservado.');
  }

  const chosen = resolved.find((e) => net.isIPv4(e.address)) ?? resolved[0]!;
  const family: 4 | 6 = net.isIPv6(chosen.address) ? 6 : 4;
  return { url, pinnedAddress: chosen.address, family };
}

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const privJwk = privateKey.export({ format: 'jwk' }) as { d: string };
  const rawPublic = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x, 'base64url'),
    Buffer.from(pubJwk.y, 'base64url'),
  ]);
  return {
    publicKey: rawPublic.toString('base64url'),
    privateKey: privJwk.d,
  };
}

export function validateVapidKeyPair(publicKeyBase64Url: string, privateKeyBase64Url: string): void {
  const pub = Buffer.from(publicKeyBase64Url, 'base64url');
  const privBytes = Buffer.from(privateKeyBase64Url, 'base64url');
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error('WEB_PUSH_VAPID_PUBLIC_KEY inválida.');
  }
  if (privBytes.length !== 32 || privBytes.every((b) => b === 0)) {
    throw new Error('WEB_PUSH_VAPID_PRIVATE_KEY inválida.');
  }
  let derivedPub: Buffer;
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(privBytes);
    derivedPub = ecdh.getPublicKey();
  } catch {
    throw new Error('WEB_PUSH_VAPID_PRIVATE_KEY inválida para curva P-256.');
  }
  if (derivedPub.length !== pub.length || !timingSafeEqual(derivedPub, pub)) {
    throw new Error('Par de chaves VAPID inconsistente.');
  }
}

export function buildVapidAuthorizationHeader(params: {
  audience: string;
  subject: string;
  publicKeyBase64Url: string;
  privateKeyBase64Url: string;
  nowSeconds?: number;
}): { authorization: string; cryptoKey: string } {
  validateVapidKeyPair(params.publicKeyBase64Url, params.privateKeyBase64Url);
  const pub = Buffer.from(params.publicKeyBase64Url, 'base64url');
  const x = pub.subarray(1, 33).toString('base64url');
  const y = pub.subarray(33, 65).toString('base64url');
  const keyObj = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x, y, d: params.privateKeyBase64Url },
    format: 'jwk',
  });
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ aud: params.audience, exp: now + 12 * 3600, sub: params.subject }),
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const sig = createSign('sha256').update(signingInput).sign({ key: keyObj, dsaEncoding: 'ieee-p1363' });
  const jwt = `${signingInput}.${sig.toString('base64url')}`;
  return {
    authorization: `vapid t=${jwt}, k=${params.publicKeyBase64Url}`,
    cryptoKey: `p256ecdsa=${params.publicKeyBase64Url}`,
  };
}

/** Validates subscriber p256dh/auth key material before persisting or encrypting. */
export function validateSubscriptionKeyMaterial(p256dhBase64Url: string, authBase64Url: string): void {
  const uaPublic = Buffer.from(p256dhBase64Url, 'base64url');
  const authSecret = Buffer.from(authBase64Url, 'base64url');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('Chave p256dh inválida.');
  if (authSecret.length !== 16) throw new Error('Segredo auth inválido.');
  // Verify point is a valid prime256v1 public key by computing ECDH against ephemeral key
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  ecdh.computeSecret(uaPublic);
}

/** Encrypts UTF-8 payload using RFC 8291 (`aes128gcm`) for Web Push. */
export function encryptWebPushPayload(params: {
  payload: string;
  userPublicKeyBase64Url: string;
  userAuthSecretBase64Url: string;
}): Buffer {
  validateSubscriptionKeyMaterial(params.userPublicKeyBase64Url, params.userAuthSecretBase64Url);
  const uaPublic = Buffer.from(params.userPublicKeyBase64Url, 'base64url');
  const authSecret = Buffer.from(params.userAuthSecretBase64Url, 'base64url');

  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const plaintext = Buffer.concat([Buffer.from(params.payload, 'utf8'), Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, ciphertext]);
}

export function parseRetryAfterSeconds(headerValue: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue || typeof headerValue !== 'string') return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs > 0 ? Math.min(3600, Math.floor(secs)) : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const deltaSec = Math.ceil((dateMs - nowMs) / 1000);
    return deltaSec > 0 ? Math.min(3600, deltaSec) : 1;
  }
  return undefined;
}

function normalizeIpAddress(ip: string): string {
  const lower = ip.trim().toLowerCase();
  return lower.startsWith('::ffff:') ? lower.slice(7) : lower;
}

export async function sendSafeWebPushRequest(params: {
  endpoint: string;
  body: Buffer;
  headers: Record<string, string>;
  timeoutMs: number;
  lookup?: DnsLookupFn;
  env?: NodeJS.ProcessEnv;
  requestImpl?: typeof https.request;
  resolvedEndpoint?: { url: URL; pinnedAddress: string; family: 4 | 6 };
}): Promise<{ status: number; retryAfterSeconds?: number }> {
  let url: URL;
  let pinnedAddress: string;
  let family: 4 | 6;
  if (params.resolvedEndpoint) {
    url = params.resolvedEndpoint.url;
    pinnedAddress = params.resolvedEndpoint.pinnedAddress;
    family = params.resolvedEndpoint.family;
    if (
      url.protocol !== 'https:' ||
      (url.port && url.port !== '443') ||
      !isAllowedPushProviderHost(url.hostname, params.env) ||
      isPrivateOrReservedIp(pinnedAddress)
    ) {
      throw new Error('Endpoint Web Push pré-resolvido inválido ou IP bloqueado.');
    }
  } else {
    const resolved = await assertSafePushEndpoint(
      params.endpoint,
      params.lookup,
      params.env,
      Math.min(2000, params.timeoutMs),
    );
    url = resolved.url;
    pinnedAddress = resolved.pinnedAddress;
    family = resolved.family;
  }
  const reqFn = params.requestImpl ?? https.request;

  return new Promise((resolve, reject) => {
    let settled = false;
    const overallTimer = setTimeout(() => {
      req.destroy(new Error('Timeout total ao enviar Web Push.'));
    }, params.timeoutMs);
    const cleanup = () => clearTimeout(overallTimer);
    const fail = (err: Error) => {
      cleanup();
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = reqFn(
      {
        protocol: 'https:',
        hostname: url.hostname,
        servername: url.hostname,
        port: 443,
        family,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          ...params.headers,
          'Content-Length': String(params.body.byteLength),
        },
        rejectUnauthorized: true,
        timeout: params.timeoutMs,
        lookup: ((_hostname: string, opts: any, cb?: any) => {
          if (typeof opts === 'function') {
            opts(null, pinnedAddress, family);
            return;
          }
          if (opts && opts.all) {
            cb(null, [{ address: pinnedAddress, family }]);
            return;
          }
          cb(null, pinnedAddress, family);
        }) as any,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // Redirects are explicitly blocked and never followed.
        if (status >= 300 && status < 400) {
          res.resume();
          fail(new Error(`Redirecionamento HTTP (${status}) bloqueado para Web Push.`));
          return;
        }
        const retryAfterHeader = Array.isArray(res.headers['retry-after'])
          ? res.headers['retry-after'][0]
          : res.headers['retry-after'];
        res.resume();
        cleanup();
        if (!settled) {
          settled = true;
          resolve({
            status,
            retryAfterSeconds: parseRetryAfterSeconds(retryAfterHeader),
          });
        }
      },
    );

    req.on('socket', (socket) => {
      socket.setTimeout(Math.min(3000, params.timeoutMs), () => {
        req.destroy(new Error('Connect/socket timeout ao enviar Web Push.'));
      });
      socket.on('connect', () => {
        const remoteIp = socket.remoteAddress;
        if (
          !remoteIp ||
          isPrivateOrReservedIp(remoteIp) ||
          normalizeIpAddress(remoteIp) !== normalizeIpAddress(pinnedAddress)
        ) {
          req.destroy(new Error('Conexão bloqueada: IP conectado diverge do IP autorizado.'));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('Timeout na resposta do provedor Web Push.'));
    });

    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error('Erro de transporte Web Push'));
    });

    req.write(params.body);
    req.end();
  });
}

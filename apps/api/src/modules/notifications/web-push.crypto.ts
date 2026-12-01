import {
  createCipheriv,
  createECDH,
  createHash,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Pure Node.js RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) Web Push implementation
 * with strict SSRF protection. Zero third-party push dependencies.
 */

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
    if (a !== undefined && a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe80:') || lower.startsWith('ff')) return true; // Link-local / multicast
    if (lower.startsWith('::ffff:')) return isPrivateOrReservedIp(lower.slice(7));
    return false;
  }
  return true;
}

export async function assertSafePushEndpoint(
  rawUrl: string,
  lookup: (hostname: string) => Promise<Array<{ address: string }>> = (h) => dns.lookup(h, { all: true }),
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Endpoint de Web Push inválido.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Endpoint de Web Push deve usar HTTPS sem credenciais.');
  }
  const host = url.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error('Destino de Web Push não permitido.');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new Error('Endereço IP privado não permitido para Web Push.');
    return url;
  }
  let resolved: Array<{ address: string }>;
  try {
    resolved = await lookup(host);
  } catch {
    throw new Error('Não foi possível resolver o host do endpoint de Web Push.');
  }
  if (!resolved.length || resolved.some((entry) => isPrivateOrReservedIp(entry.address))) {
    throw new Error('Host de Web Push resolve para endereço privado ou reservado.');
  }
  return url;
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

export function buildVapidAuthorizationHeader(params: {
  audience: string;
  subject: string;
  publicKeyBase64Url: string;
  privateKeyBase64Url: string;
  nowSeconds?: number;
}): { authorization: string; cryptoKey: string } {
  const pub = Buffer.from(params.publicKeyBase64Url, 'base64url');
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error('WEB_PUSH_VAPID_PUBLIC_KEY inválida.');
  }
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

/** Encrypts UTF-8 payload using RFC 8291 (`aes128gcm`) for Web Push. */
export function encryptWebPushPayload(params: {
  payload: string;
  userPublicKeyBase64Url: string;
  userAuthSecretBase64Url: string;
}): Buffer {
  const uaPublic = Buffer.from(params.userPublicKeyBase64Url, 'base64url');
  const authSecret = Buffer.from(params.userAuthSecretBase64Url, 'base64url');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('Chave p256dh inválida.');
  if (authSecret.length !== 16) throw new Error('Segredo auth inválido.');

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

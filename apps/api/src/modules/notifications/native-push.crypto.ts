import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

export const nativeHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function key(raw = process.env.NATIVE_PUSH_ENCRYPTION_KEY) {
  if (!raw || !/^[a-f0-9]{64}$/i.test(raw))
    throw new Error("native_encryption_unconfigured");
  return Buffer.from(raw, "hex");
}
export function encryptNativeToken(token: string, installation: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(`pedehub:native-fcm:v1:${installation}`));
  const ciphertext = Buffer.concat([
    cipher.update(token, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}
export function decryptNativeToken(envelope: string, installation: string) {
  const [version, iv, tag, value] = envelope.split(":");
  if (version !== "v1" || !iv || !tag || !value)
    throw new Error("native_invalid_envelope");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key(),
    Buffer.from(iv, "base64"),
  );
  decipher.setAAD(Buffer.from(`pedehub:native-fcm:v1:${installation}`));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(value, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

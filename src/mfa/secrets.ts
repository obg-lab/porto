// What the database holds cannot be read or checked without PORTO_BETTER_AUTH_SECRET: the TOTP secret is
// encrypted with AES-256-GCM and recovery codes are stored as HMAC-SHA-256, both under derived keys.
import { base32Encode } from "./totp";

const encoder = new TextEncoder();
// Hex: the Buffer of the Azion runtime has no base64url.
const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

export function createSecrets(serverSecret: string) {
  const root = crypto.subtle.importKey("raw", encoder.encode(serverSecret), "HKDF", false, ["deriveKey"]);
  const derive = async (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, usages: KeyUsage[]) =>
    crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(info) },
      await root, algorithm, false, usages);
  let sealing: Promise<CryptoKey> | undefined;
  let hashing: Promise<CryptoKey> | undefined;
  const sealingKey = () => sealing ??= derive("porto:mfa:totp-secret", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]);
  const hashingKey = () => hashing ??= derive("porto:mfa:recovery-code", { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign"]);
  // The account is authenticated too, so a row copied to another account does not open.
  const gcm = (iv: Uint8Array, userId: string) => ({ name: "AES-GCM", iv: iv as BufferSource, additionalData: encoder.encode(userId) });

  return {
    async seal(userId: string, secret: Uint8Array) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(gcm(iv, userId), await sealingKey(), secret as BufferSource);
      return `${toHex(iv)}.${toHex(new Uint8Array(sealed))}`;
    },
    async open(userId: string, value: string) {
      const [iv, sealed] = value.split(".").map(fromHex);
      return new Uint8Array(await crypto.subtle.decrypt(gcm(iv, userId), await sealingKey(), sealed));
    },
    async hashRecoveryCode(userId: string, code: string) {
      const normalized = code.toLowerCase().replace(/[\s-]/g, "");
      const mac = await crypto.subtle.sign("HMAC", await hashingKey(), encoder.encode(`${userId}\n${normalized}`));
      return toHex(new Uint8Array(mac));
    },
  };
}

/** Ten random codes of 50 bits each. */
export function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const code = base32Encode(crypto.getRandomValues(new Uint8Array(7))).slice(0, 10).toLowerCase();
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });
}

// RFC 6238 TOTP with the parameters authenticator apps expect: SHA-1, six digits, 30 seconds.
// Web Crypto, not node:crypto: the Azion runtime implements it completely.
import { constantTimeEqual } from "../identity/password";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const period = 30_000;

export function base32Encode(bytes: Uint8Array) {
  let bits = 0;
  let value = 0;
  let text = "";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += alphabet[(value >>> bits) & 31];
    }
  }
  return bits ? text + alphabet[(value << (5 - bits)) & 31] : text;
}

export function base32Decode(text: string) {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of text) {
    value = ((value << 5) | alphabet.indexOf(character)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

export async function hotp(secret: Uint8Array, counter: number, digits = 6) {
  const message = new Uint8Array(8);
  new DataView(message.buffer).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new DataView(await crypto.subtle.sign("HMAC", key, message));
  const offset = mac.getUint8(mac.byteLength - 1) & 15;
  return String((mac.getUint32(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, "0");
}

export const totp = (secret: Uint8Array, now = Date.now()) => hotp(secret, Math.floor(now / period));

/** The time step the code belongs to, one step either side of now and after the last one used. */
export async function matchingStep(secret: Uint8Array, code: string, now: number, lastUsed: number) {
  if (!/^\d{6}$/.test(code)) return undefined;
  const current = Math.floor(now / period);
  const given = new TextEncoder().encode(code);
  let match: number | undefined;
  for (let step = current - 1; step <= current + 1; step++) {
    if (constantTimeEqual(given, new TextEncoder().encode(await hotp(secret, step))) && step > lastUsed) match ??= step;
  }
  return match;
}

export function otpauthUri(secret: string, account: string, issuer: string) {
  const query = new URLSearchParams({ secret, issuer, algorithm: "SHA1", digits: "6", period: "30" });
  // `+` means a space only in forms; authenticator apps expect %20.
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?${query.toString().replaceAll("+", "%20")}`;
}

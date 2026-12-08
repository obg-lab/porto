import { scryptAsync } from "@noble/hashes/scrypt.js";

// Keep Better Auth's default scrypt parameters so hashes created by the Node
// implementation continue to verify. Azion only exposes part of node:crypto.
const parameters = { N: 16384, r: 16, p: 1, dkLen: 64, maxmem: 67108864 };

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string) {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export function constantTimeEqual(left: Uint8Array, right: Uint8Array) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
}

export async function hashPassword(password: string) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = toHex(saltBytes);
  const derived = await scryptAsync(password.normalize("NFKC"), salt, parameters);
  return `${salt}:${toHex(derived)}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }) {
  const [salt, digest, extra] = hash.split(":");
  if (!salt || !digest || extra !== undefined || !/^(?:[0-9a-f]{2})+$/i.test(salt) || !/^(?:[0-9a-f]{2})+$/i.test(digest)) {
    throw new Error("Invalid password hash");
  }
  const derived = await scryptAsync(password.normalize("NFKC"), salt, parameters);
  return constantTimeEqual(derived, fromHex(digest));
}

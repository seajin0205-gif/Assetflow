import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const KEY_LENGTH = 32;

let dummyHash: Promise<string> | null = null;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer;
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1] ?? "", "base64");
  const expected = Buffer.from(parts[2] ?? "", "base64");
  if (salt.length === 0 || expected.length === 0) return false;
  const actual = (await scryptAsync(password, salt, expected.length)) as Buffer;
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/**
 * Missing users and unusable hashes still run scrypt, so the response time
 * does not reveal whether the email is registered.
 */
export async function verifyPasswordOrDummy(
  password: string,
  stored: string | null,
): Promise<boolean> {
  if (!stored || !stored.startsWith("scrypt$")) {
    dummyHash ??= hashPassword("assetflow-dummy-password");
    await verifyPassword(password, await dummyHash);
    return false;
  }
  return verifyPassword(password, stored);
}

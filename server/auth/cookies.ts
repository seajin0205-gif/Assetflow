import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";

export class SessionConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionConfigurationError";
  }
}

export type SessionCookieConfig = {
  name: string;
  sameSite: "lax" | "strict" | "none";
  secure: boolean;
  ttlMs: number;
};

const COOKIE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function sessionCookieConfig(
  env: NodeJS.ProcessEnv = process.env,
): SessionCookieConfig {
  const name = env.SESSION_COOKIE_NAME?.trim() || "assetflow_session";
  if (!COOKIE_NAME.test(name)) {
    throw new SessionConfigurationError(
      "SESSION_COOKIE_NAME must be 1–64 letters, numbers, underscores, or hyphens.",
    );
  }

  const sameSiteRaw = env.SESSION_SAMESITE?.trim().toLowerCase() || "lax";
  if (
    sameSiteRaw !== "lax" &&
    sameSiteRaw !== "strict" &&
    sameSiteRaw !== "none"
  ) {
    throw new SessionConfigurationError(
      "SESSION_SAMESITE must be lax, strict, or none.",
    );
  }
  const sameSite = sameSiteRaw;

  const production =
    env.NODE_ENV === "production" || process.env.NODE_ENV === "production";
  const secureFlag = env.SESSION_COOKIE_SECURE?.trim().toLowerCase();
  let secure = false;
  if (sameSite === "none" || secureFlag === "true" || production) {
    secure = true;
  }
  if (secureFlag === "false") {
    if (production || sameSite === "none") {
      throw new SessionConfigurationError(
        "SESSION_COOKIE_SECURE=false is not allowed in production or with SameSite=None.",
      );
    }
    secure = false;
  }

  const ttlRaw = env.SESSION_TTL_SECONDS?.trim();
  let ttlMs = DEFAULT_TTL_MS;
  if (ttlRaw) {
    const seconds = Number(ttlRaw);
    if (
      !Number.isInteger(seconds) ||
      seconds < 60 ||
      seconds > 30 * 24 * 60 * 60
    ) {
      throw new SessionConfigurationError(
        "SESSION_TTL_SECONDS must be an integer from 60 to 2592000.",
      );
    }
    ttlMs = seconds * 1000;
  }

  return { name, sameSite, secure, ttlMs };
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function writeSessionCookie(
  res: Response,
  token: string,
  config: SessionCookieConfig,
  expiresAt: Date,
): void {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  res.append(
    "Set-Cookie",
    serializeCookie(config, token, maxAge, expiresAt),
  );
}

export function clearSessionCookie(
  res: Response,
  config: SessionCookieConfig,
): void {
  res.append(
    "Set-Cookie",
    serializeCookie(config, "", 0, new Date(0)),
  );
}

function serializeCookie(
  config: SessionCookieConfig,
  value: string,
  maxAge: number,
  expires: Date,
): string {
  const sameSite =
    config.sameSite === "none"
      ? "None"
      : config.sameSite === "strict"
        ? "Strict"
        : "Lax";
  const parts = [
    `${config.name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAge}`,
    `Expires=${expires.toUTCString()}`,
    `SameSite=${sameSite}`,
  ];
  if (config.secure) parts.push("Secure");
  return parts.join("; ");
}

import cors, { type CorsOptions } from "cors";
import type { RequestHandler } from "express";

export class CorsConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorsConfigurationError";
  }
}

export type CorsPolicy =
  | { mode: "development" }
  | { mode: "allowlist"; origins: string[] }
  | { mode: "same-host" };

const ALLOWED_HEADERS = [
  "Content-Type",
  "Idempotency-Key",
  "X-Assetflow-Request",
];

/**
 * Development with no CORS_ORIGIN reflects localhost only and allows
 * credentials. A configured value is an allowlist. Production, including the
 * built server, refuses to start when that value is missing or not a list of
 * origins. Credentialed responses never use Access-Control-Allow-Origin: *.
 */
export function resolveCorsPolicy(
  env: NodeJS.ProcessEnv = process.env,
): CorsPolicy {
  const raw = env.CORS_ORIGIN?.trim() ?? "";
  if (!raw) {
    // The Vercel site calls /api on its own host. Preview URLs change, so the
    // allowlist is the request host instead of a wildcard.
    if (env.VERCEL === "1") return { mode: "same-host" };
    if (isProduction(env)) {
      throw new CorsConfigurationError(
        "CORS_ORIGIN is required in production. Refusing to allow every origin.",
      );
    }
    return { mode: "development" };
  }
  return { mode: "allowlist", origins: parseCorsOrigins(raw) };
}

export function requestHost(req: {
  get(name: string): string | undefined;
}): string {
  const forwarded = req.get("x-forwarded-host")?.split(",")[0]?.trim();
  return forwarded || req.get("host")?.trim() || "";
}

/** Production entry always names its frontend origins, even if NODE_ENV was not set. */
export function assertProductionCors(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const raw = env.CORS_ORIGIN?.trim() ?? "";
  if (!raw) {
    throw new CorsConfigurationError(
      "CORS_ORIGIN is required to start the server. Refusing to allow every origin.",
    );
  }
  return parseCorsOrigins(raw);
}

export function isLocalDevOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export function isOriginPermitted(
  origin: string,
  policy: CorsPolicy,
  host = "",
): boolean {
  if (policy.mode === "allowlist") return policy.origins.includes(origin);
  if (policy.mode === "same-host") {
    if (!host) return false;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return isLocalDevOrigin(origin);
}

export function createCorsMiddleware(
  env: NodeJS.ProcessEnv = process.env,
): RequestHandler {
  const policy = resolveCorsPolicy(env);
  if (policy.mode === "same-host") return sameHostCors(policy);
  const options: CorsOptions = {
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      if (isOriginPermitted(origin, policy)) {
        callback(null, origin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ["GET", "HEAD", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ALLOWED_HEADERS,
    exposedHeaders: ["Idempotent-Replayed"],
  };
  return cors(options);
}

function sameHostCors(policy: CorsPolicy): RequestHandler {
  return (req, res, next) => {
    const origin = req.get("Origin");
    if (origin && isOriginPermitted(origin, policy, requestHost(req))) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Expose-Headers", "Idempotent-Replayed");
    }
    if (req.method.toUpperCase() === "OPTIONS") {
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET,HEAD,POST,DELETE,OPTIONS",
      );
      res.setHeader("Access-Control-Allow-Headers", ALLOWED_HEADERS.join(","));
      res.status(204).end();
      return;
    }
    next();
  };
}

export function parseCorsOrigins(raw: string): string[] {
  const origins = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (origins.length === 0) {
    throw new CorsConfigurationError("CORS_ORIGIN does not contain an origin.");
  }
  for (const origin of origins) {
    if (origin === "*") {
      throw new CorsConfigurationError(
        "CORS_ORIGIN cannot be *. Name the frontend origins explicitly.",
      );
    }
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new CorsConfigurationError(
        `CORS_ORIGIN has an invalid origin: ${origin}`,
      );
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new CorsConfigurationError(
        `CORS_ORIGIN must use http or https: ${origin}`,
      );
    }
    if (url.origin !== origin) {
      throw new CorsConfigurationError(
        `CORS_ORIGIN must be an origin without a path or trailing slash: ${origin}`,
      );
    }
  }
  return origins;
}

function isProduction(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "production" || process.env.NODE_ENV === "production"
  );
}

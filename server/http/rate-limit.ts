import type { RequestHandler, Response } from "express";
import { problem, sendProblem } from "./problem";

type Bucket = {
  timestamps: number[];
};

/**
 * Fixed sliding window: at most `limit` requests per `windowMs` for one client.
 * The client is the session account when the auth middleware has set it,
 * otherwise the socket address. X-User-Id is not a client identity.
 */
export function tradingRateLimit(limit = 10, windowMs = 1000): RequestHandler {
  return slidingWindow(
    limit,
    windowMs,
    (res) => {
      const accountId = res.locals.accountId;
      if (
        typeof accountId === "string" &&
        /^[A-Za-z0-9_-]{1,64}$/.test(accountId)
      ) {
        return `account:${accountId}`;
      }
      return null;
    },
    (limit) =>
      `Trading endpoints accept at most ${limit} requests per second for this client.`,
  );
}

/** IP window for registration and login. A new limiter has its own buckets. */
export function ipRateLimit(
  limit: number,
  windowMs: number,
  detail: string,
): RequestHandler {
  return slidingWindow(limit, windowMs, () => null, () => detail);
}

function slidingWindow(
  limit: number,
  windowMs: number,
  accountKey: (res: Response) => string | null,
  detail: (limit: number) => string,
): RequestHandler {
  const buckets = new Map<string, Bucket>();

  return (req, res, next) => {
    const key = accountKey(res) ?? `ip:${req.socket.remoteAddress || "unknown"}`;
    const now = Date.now();
    const bucket = buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter(
      (stamp) => now - stamp < windowMs,
    );

    if (bucket.timestamps.length >= limit) {
      const oldest = bucket.timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000),
      );
      buckets.set(key, bucket);
      res.setHeader("Retry-After", String(retryAfterSeconds));
      sendProblem(
        res,
        problem(
          429,
          "rate-limited",
          "Too Many Requests",
          detail(limit),
          req.originalUrl,
        ),
      );
      return;
    }

    bucket.timestamps.push(now);
    buckets.set(key, bucket);
    next();
  };
}

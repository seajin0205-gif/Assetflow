import type { RequestHandler } from "express";
import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from "../../shared/api";
import {
  isOriginPermitted,
  requestHost,
  resolveCorsPolicy,
} from "../http/cors";
import { problem, sendProblem } from "../http/problem";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CORS headers are not a CSRF defense. Unsafe methods must send the custom
 * header, and a present Origin must be on the allowlist (localhost in dev).
 * Requests without Origin, such as the test client, still need the header.
 */
export function csrfProtection(
  env: NodeJS.ProcessEnv = process.env,
): RequestHandler {
  const policy = resolveCorsPolicy(env);
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }
    const origin = req.get("Origin");
    const headerOk = req.get(CSRF_HEADER_NAME) === CSRF_HEADER_VALUE;
    const originOk =
      !origin || isOriginPermitted(origin, policy, requestHost(req));
    if (!headerOk || !originOk) {
      sendProblem(
        res,
        problem(
          403,
          "csrf-rejected",
          "Cross-Site Request Blocked",
          "The request origin is not allowed to change account state.",
          req.originalUrl,
        ),
      );
      return;
    }
    next();
  };
}

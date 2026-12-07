import type { RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import { problem, sendProblem } from "../http/problem";
import {
  hashSessionToken,
  readCookie,
  sessionCookieConfig,
} from "./cookies";
import { findAccountIdForUser, takeValidSession } from "./store";

export function isDemoAuthEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // The server bundle replaces process.env.NODE_ENV with "production", so the
  // built server keeps this route off even when the runtime env omits NODE_ENV.
  return (
    env.NODE_ENV !== "production" && process.env.NODE_ENV !== "production"
  );
}

export function requireSession(
  db: DatabaseSync,
  env: NodeJS.ProcessEnv = process.env,
): RequestHandler {
  const cookies = sessionCookieConfig(env);
  return (req, res, next) => {
    const token = readCookie(req, cookies.name);
    const session = token
      ? takeValidSession(db, hashSessionToken(token))
      : null;
    if (!session) {
      sendProblem(
        res,
        problem(
          401,
          "unauthenticated",
          "Unauthenticated",
          "Sign in to continue.",
          req.originalUrl,
        ),
      );
      return;
    }
    const accountId = findAccountIdForUser(db, session.userId);
    if (!accountId) {
      sendProblem(
        res,
        problem(
          403,
          "no-account",
          "No Trading Account",
          "This user has no trading account.",
          req.originalUrl,
        ),
      );
      return;
    }
    res.locals.userId = session.userId;
    res.locals.accountId = accountId;
    next();
  };
}

import { Router } from "express";
import type { RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { AuthResponse } from "@shared/api";
import { problem, ProblemError, sendProblem } from "../http/problem";
import { ipRateLimit } from "../http/rate-limit";
import { transact } from "../orders/db";
import {
  clearSessionCookie,
  hashSessionToken,
  newSessionToken,
  readCookie,
  sessionCookieConfig,
  writeSessionCookie,
  type SessionCookieConfig,
} from "./cookies";
import { hashPassword, verifyPasswordOrDummy } from "./passwords";
import { isDemoAuthEnabled, requireSession } from "./session";
import {
  AuthConflict,
  DemoAccountOwnedError,
  claimDevDemoAccount,
  deleteSession,
  findAccountIdForUser,
  findUserByEmail,
  findUserById,
  insertRegisteredUser,
  insertSession,
} from "./store";

const credentials = z.object({
  email: z.string().trim().min(3).max(254).email(),
  password: z.string().min(8).max(200),
});

export type AuthRouterOptions = {
  env?: NodeJS.ProcessEnv;
  /** Tests can force the dev demo route off. Production always disables it. */
  demoAuth?: boolean;
  authRateLimit?: number;
};

export function createAuthRouter(
  db: DatabaseSync,
  options: AuthRouterOptions = {},
): Router {
  const env = options.env ?? process.env;
  const cookies = sessionCookieConfig(env);
  const limit = ipRateLimit(
    options.authRateLimit ?? 20,
    60_000,
    "Sign-in is temporarily limited for this network.",
  );
  const router = Router();
  const demoEnabled = options.demoAuth !== false && isDemoAuthEnabled(env);

  router.post(
    "/register",
    limit,
    asyncHandler(async (req, res) => {
      const parsed = readCredentials(req.body, req.originalUrl);
      const passwordHash = await hashPassword(parsed.password);
      let created: { userId: string; accountId: string };
      try {
        created = await transact(db, () =>
          insertRegisteredUser(db, {
            email: parsed.email,
            passwordHash,
          }),
        );
      } catch (error) {
        if (error instanceof AuthConflict) {
          sendProblem(
            res,
            problem(
              409,
              "registration-rejected",
              "Registration Rejected",
              "Could not create an account with that email.",
              req.originalUrl,
            ),
          );
          return;
        }
        throw error;
      }
      const body = await issueSession(db, res, cookies, created.userId, created.accountId);
      res.status(201).json(body);
    }),
  );

  router.post(
    "/login",
    limit,
    asyncHandler(async (req, res) => {
      const parsed = readCredentials(req.body, req.originalUrl);
      const user = findUserByEmail(db, parsed.email);
      const matches = await verifyPasswordOrDummy(
        parsed.password,
        user?.passwordHash ?? null,
      );
      if (!user || !matches) {
        sendProblem(
          res,
          problem(
            401,
            "invalid-credentials",
            "Invalid Credentials",
            "The email or password is incorrect.",
            req.originalUrl,
          ),
        );
        return;
      }
      const accountId = findAccountIdForUser(db, user.id);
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
      const body = await issueSession(db, res, cookies, user.id, accountId);
      res.status(200).json(body);
    }),
  );

  router.post("/logout", (req, res) => {
    const token = readCookie(req, cookies.name);
    if (token) deleteSession(db, hashSessionToken(token));
    clearSessionCookie(res, cookies);
    res.status(204).end();
  });

  router.get(
    "/me",
    requireSession(db, env),
    asyncHandler(async (req, res) => {
      const userId = String(res.locals.userId ?? "");
      const user = findUserById(db, userId);
      const accountId = res.locals.accountId;
      if (!user || typeof accountId !== "string") {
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
      const body: AuthResponse = {
        user: { id: user.id, email: user.email },
        accountId,
      };
      res.json(body);
    }),
  );

  router.post(
    "/demo",
    asyncHandler(async (req, res) => {
      if (!demoEnabled) {
        sendProblem(
          res,
          problem(
            404,
            "not-found",
            "Not Found",
            "No endpoint matches POST /api/auth/demo.",
            req.originalUrl,
          ),
        );
        return;
      }
      try {
        const claimed = await claimDevDemoAccount(db);
        const body = await issueSession(
          db,
          res,
          cookies,
          claimed.userId,
          claimed.accountId,
        );
        res.status(200).json(body);
      } catch (error) {
        if (error instanceof DemoAccountOwnedError) {
          sendProblem(
            res,
            problem(
              409,
              "demo-unavailable",
              "Demo Unavailable",
              "The demo account already belongs to another user.",
              req.originalUrl,
            ),
          );
          return;
        }
        throw error;
      }
    }),
  );

  return router;
}

function readCredentials(
  body: unknown,
  instance: string,
): { email: string; password: string } {
  const record =
    body && typeof body === "object"
      ? (body as { email?: unknown; password?: unknown })
      : {};
  const email =
    typeof record.email === "string" ? record.email.trim().toLowerCase() : "";
  const parsed = credentials.safeParse({
    email,
    password: record.password,
  });
  if (!parsed.success || !parsed.data.email || !parsed.data.password) {
    const detail = parsed.success
      ? "Email and password are required."
      : parsed.error.issues.map((issue) => issue.message).join(" ");
    throw new ProblemError(
      problem(400, "validation-error", "Validation Error", detail, instance),
    );
  }
  return { email: parsed.data.email, password: parsed.data.password };
}

async function issueSession(
  db: DatabaseSync,
  res: Parameters<RequestHandler>[1],
  cookies: SessionCookieConfig,
  userId: string,
  accountId: string,
): Promise<AuthResponse> {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + cookies.ttlMs);
  expiresAt.setMilliseconds(0);
  await transact(db, () => {
    insertSession(db, {
      userId,
      secretHash: hashSessionToken(token),
      expiresAt: expiresAt.toISOString(),
    });
  });
  writeSessionCookie(res, token, cookies, expiresAt);
  const user = findUserById(db, userId);
  return {
    user: { id: userId, email: user?.email ?? "" },
    accountId,
  };
}

function asyncHandler(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

import "dotenv/config";
import express from "express";
import type { ErrorRequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import { createAuthRouter } from "./auth/routes";
import { csrfProtection } from "./auth/csrf";
import { requireSession } from "./auth/session";
import { handleDemo } from "./routes/demo";
import { createCorsMiddleware } from "./http/cors";
import { ProblemError, problem, sendProblem } from "./http/problem";
import { tradingRateLimit } from "./http/rate-limit";
import { getSharedDatabase } from "./orders/db";
import { createAccountRouter, createOrderRouter } from "./orders/routes";
import { createQuoteRouter } from "./quotes/routes";

export type ServerOptions = {
  database?: DatabaseSync;
  /** When set, only these origins may call the API from a browser. */
  corsOrigin?: string;
  /** Force the development demo session route off. Production always disables it. */
  demoAuth?: boolean;
  /** Overrides the login and registration limit. Tests use a small window. */
  authRateLimit?: number;
  /** Full environment for CORS and sessions. Tests use this for Vercel mode. */
  env?: NodeJS.ProcessEnv;
};

export function createServer(options: ServerOptions = {}) {
  const app = express();
  const database = options.database ?? getSharedDatabase();
  const corsEnv =
    options.env ??
    (options.corsOrigin === undefined
      ? process.env
      : { ...process.env, CORS_ORIGIN: options.corsOrigin });

  // Middleware
  app.use(createCorsMiddleware(corsEnv));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use("/api", csrfProtection(corsEnv));

  // Example API routes
  app.get("/health", (_req, res) => {
    try {
      const row = database
        .prepare("SELECT COUNT(*) AS n FROM accounts")
        .get() as { n: number | bigint } | undefined;
      if (
        row == null ||
        (typeof row.n !== "number" && typeof row.n !== "bigint")
      ) {
        throw new Error("accounts query returned no count");
      }
      res.status(200).json({ status: "ok" });
    } catch (error) {
      console.error("Health check failed", error);
      if (!res.headersSent) {
        res.status(503).json({ status: "error" });
      }
    }
  });

  app.get("/api/ping", (_req, res) => {
    const ping = process.env.PING_MESSAGE ?? "ping";
    res.json({ message: ping });
  });

  app.get("/api/demo", handleDemo);

  app.use(
    "/api/auth",
    createAuthRouter(database, {
      env: corsEnv,
      demoAuth: options.demoAuth,
      authRateLimit: options.authRateLimit,
    }),
  );
  app.use("/api/quotes", createQuoteRouter());
  app.use("/api/account", requireSession(database, corsEnv));
  app.use("/api/account", createAccountRouter(database));
  app.use("/api/orders", requireSession(database, corsEnv));
  app.use("/api/orders", tradingRateLimit());
  app.use("/api/orders", createOrderRouter(database));

  app.use((req, res, next) => {
    if (!req.originalUrl.startsWith("/api")) {
      next();
      return;
    }
    sendProblem(
      res,
      problem(
        404,
        "not-found",
        "Not Found",
        `No endpoint matches ${req.method} ${req.path}.`,
        req.originalUrl,
      ),
    );
  });

  const handleError: ErrorRequestHandler = (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof ProblemError) {
      sendProblem(res, {
        ...err.problem,
        instance: err.problem.instance ?? req.originalUrl,
      });
      return;
    }
    if (err instanceof SyntaxError && "body" in err) {
      sendProblem(
        res,
        problem(
          400,
          "invalid-json",
          "Invalid JSON",
          "Request body must be valid JSON.",
          req.originalUrl,
        ),
      );
      return;
    }
    sendProblem(
      res,
      problem(
        500,
        "internal-error",
        "Internal Server Error",
        "The request could not be processed.",
        req.originalUrl,
      ),
    );
  };
  app.use(handleError);

  return app;
}

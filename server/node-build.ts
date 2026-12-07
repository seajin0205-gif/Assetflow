import type { Server } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Express } from "express";
import * as express from "express";
import { assertProductionCors } from "./http/cors";
import { createServer } from "./index";

export { createServer };
import {
  closeSharedDatabase,
  DatabaseConfigurationError,
} from "./orders/db";
import { shutdownHttpServer } from "./shutdown";

export function attachSpaFallback(app: Express): void {
  const distPath = path.join(import.meta.dirname, "../spa");

  app.use(express.static(distPath));

  // Registered after /health, so the health route wins. This guard keeps a
  // missed /health request from being rewritten to index.html.
  app.get("/{*splat}", (req, res) => {
    if (req.path.startsWith("/api/") || req.path.startsWith("/health")) {
      res.status(404).json({ error: "API endpoint not found" });
      return;
    }

    res.sendFile(path.join(distPath, "index.html"));
  });
}

/**
 * Production entry. A file database is required here; `pnpm dev` and the
 * tests open an in-memory database through createDatabase() instead.
 */
export function listenProduction(
  port: number | string = process.env.PORT || 3000,
): Server {
  if (!process.env.ORDER_DB_PATH?.trim()) {
    throw new DatabaseConfigurationError(
      "ORDER_DB_PATH is required to start the server. Refusing to start with an in-memory database.",
    );
  }
  assertProductionCors(process.env);

  const app = createServer();
  attachSpaFallback(app);
  const server = app.listen(port, () => {
    const address = server.address();
    const bound =
      address && typeof address === "object" ? address.port : port;
    console.log(`🚀 Fusion Starter server running on port ${bound}`);
    console.log(`📱 Frontend: http://localhost:${bound}`);
    console.log(`🔧 API: http://localhost:${bound}/api`);
  });
  installShutdownHooks(server);
  return server;
}

let shuttingDown = false;

function installShutdownHooks(server: Server): void {
  const onSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down`);
    void finishShutdown(server);
  };
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGINT", () => onSignal("SIGINT"));
}

async function finishShutdown(server: Server): Promise<void> {
  try {
    await shutdownHttpServer(server);
    await closeSharedDatabase();
    console.log("database closed");
    process.exit(0);
  } catch (error) {
    console.error("Shutdown failed", error);
    try {
      await closeSharedDatabase();
    } catch (closeError) {
      console.error("Failed to close the order database", closeError);
    }
    process.exit(1);
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  if (pathToFileURL(path.resolve(entry)).href === import.meta.url) return true;
  return process.argv.some(
    (arg) =>
      arg.endsWith(`${path.sep}server${path.sep}node-build.ts`) ||
      arg.endsWith(`${path.sep}node-build.mjs`) ||
      arg.endsWith("/server/node-build.ts") ||
      arg.endsWith("/node-build.mjs"),
  );
}

if (isDirectRun()) {
  try {
    listenProduction();
  } catch (error) {
    console.error("Server failed to start", error);
    process.exit(1);
  }
}

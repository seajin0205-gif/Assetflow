import { createServer as createHttpServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "./index";
import { closeDatabase, createDatabase } from "./orders/db";
import { resetQuoteBoard } from "./quotes/engine";
import { attachSpaFallback } from "./node-build";

const servers: Server[] = [];

afterEach(async () => {
  resetQuoteBoard();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

describe("health check", () => {
  it("returns ok when the accounts table can be queried", async () => {
    const database = createDatabase();
    const url = await listen(database);
    const response = await fetch(`${url}/health`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
    await closeDatabase(database);
  });

  it("returns 503 when the database is closed", async () => {
    const database = createDatabase();
    const url = await listen(database);
    await closeDatabase(database);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await fetch(`${url}/health`);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ status: "error" });
    expect(errorLog).toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it("is registered ahead of the SPA fallback", async () => {
    const database = createDatabase();
    const app = createServer({ database });
    attachSpaFallback(app);
    const url = await listenApp(app);
    const health = await fetch(`${url}/health`);
    const missed = await fetch(`${url}/health/missing`);

    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: "ok" });
    expect(missed.status).toBe(404);
    await expect(missed.json()).resolves.toEqual({
      error: "API endpoint not found",
    });
    expect(missed.headers.get("content-type")).not.toContain("text/html");
    await closeDatabase(database);
  });
});

async function listen(database: ReturnType<typeof createDatabase>) {
  return listenApp(createServer({ database }));
}

async function listenApp(app: ReturnType<typeof createServer>): Promise<string> {
  const server = createHttpServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  return `http://127.0.0.1:${address.port}`;
}

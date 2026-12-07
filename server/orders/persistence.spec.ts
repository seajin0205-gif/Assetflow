import { createServer as createHttpServer, type Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../index";
import { openDemoSession, withSession } from "../testing/session";
import { resetQuoteBoard } from "../quotes/engine";
import {
  VERCEL_DATABASE_PATH,
  closeDatabase,
  createDatabase,
  databasePathFromEnv,
} from "./db";

const servers: Server[] = [];
const directories: string[] = [];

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
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("database path", () => {
  it("keeps the in-memory database for development and tests", () => {
    expect(databasePathFromEnv({ NODE_ENV: "test" })).toBe(":memory:");
    expect(databasePathFromEnv({ NODE_ENV: "development" })).toBe(":memory:");
    expect(databasePathFromEnv({})).toBe(":memory:");
  });

  it("refuses to start production without ORDER_DB_PATH", () => {
    expect(() => databasePathFromEnv({ NODE_ENV: "production" })).toThrow(
      /ORDER_DB_PATH/,
    );
    expect(() =>
      databasePathFromEnv({ NODE_ENV: "production", ORDER_DB_PATH: "  " }),
    ).toThrow(/ORDER_DB_PATH/);
  });

  it("uses the instance file on Vercel when ORDER_DB_PATH is unset", () => {
    expect(
      databasePathFromEnv({ NODE_ENV: "production", VERCEL: "1" }),
    ).toBe(VERCEL_DATABASE_PATH);
    expect(
      databasePathFromEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        ORDER_DB_PATH: "  /data/orders.sqlite  ",
      }),
    ).toBe("/data/orders.sqlite");
  });

  it("uses a trimmed file path when ORDER_DB_PATH is set", () => {
    expect(
      databasePathFromEnv({
        NODE_ENV: "production",
        ORDER_DB_PATH: "  /data/orders.sqlite  ",
      }),
    ).toBe("/data/orders.sqlite");
  });
});

describe("file database", () => {
  it("creates a missing parent directory and reopens the same orders", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "assetflow-db-"));
    directories.push(directory);
    const databasePath = path.join(directory, "nested", "orders.sqlite");
    expect(fs.existsSync(path.dirname(databasePath))).toBe(false);

    const first = createDatabase(databasePath);
    expect(journalMode(first)).toBe("wal");
    const opened = await listen(first);
    const placed = await placeMarketOrder(opened);
    const buyingPower = await readBuyingPower(opened);
    await closeDatabase(first);
    await closeDatabase(first);

    const second = createDatabase(databasePath);
    const reopened = await listen(second);
    const orders = await fetch(`${reopened.url}/api/orders`, {
      headers: { cookie: reopened.cookie },
    });
    const order = await fetch(`${reopened.url}/api/orders/${placed.id}`, {
      headers: { cookie: reopened.cookie },
    });
    const replay = await fetch(`${reopened.url}/api/orders`, {
      method: "POST",
      headers: orderHeaders(reopened.cookie, "file-db-restart-0001"),
      body: JSON.stringify(marketOrder),
    });

    expect(orders.status).toBe(200);
    await expect(orders.json()).resolves.toEqual([
      expect.objectContaining({
        id: placed.id,
        symbol: "NVDA",
        status: "filled",
      }),
    ]);
    expect(order.status).toBe(200);
    expect(await readBuyingPower(reopened)).toBe(buyingPower);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    await closeDatabase(second);
  });

  it("leaves an in-memory database in memory mode", () => {
    const database = createDatabase();
    expect(journalMode(database)).toBe("memory");
    database.close();
  });
});

const marketOrder = {
  symbol: "NVDA",
  side: "buy",
  type: "market",
  quantity: 1,
};

function journalMode(database: DatabaseSync): string {
  const row = database.prepare("PRAGMA journal_mode").get() as {
    journal_mode: string;
  };
  return row.journal_mode;
}

async function placeMarketOrder(session: Listening) {
  const response = await fetch(`${session.url}/api/orders`, {
    method: "POST",
    headers: orderHeaders(session.cookie, "file-db-restart-0001"),
    body: JSON.stringify(marketOrder),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { id: string };
  return { id: body.id };
}

async function readBuyingPower(session: Listening): Promise<string> {
  const response = await fetch(`${session.url}/api/account`, {
    headers: { cookie: session.cookie },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { buyingPower: string };
  return body.buyingPower;
}

function orderHeaders(cookie: string, key: string): HeadersInit {
  return withSession(cookie, {
    "Content-Type": "application/json",
    "Idempotency-Key": key,
  });
}

type Listening = { url: string; cookie: string };

async function listen(database: DatabaseSync): Promise<Listening> {
  const app = createServer({ database });
  const server = createHttpServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  const url = `http://127.0.0.1:${address.port}`;
  return { url, cookie: await openDemoSession(url) };
}

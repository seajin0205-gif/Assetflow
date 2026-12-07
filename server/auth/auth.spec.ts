import { createHash, randomUUID } from "node:crypto";
import { createServer as createHttpServer, type Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from "@shared/api";
import { sessionCookieConfig } from "./cookies";
import { isDemoAuthEnabled } from "./session";
import { createServer, type ServerOptions } from "../index";
import { createDatabase } from "../orders/db";
import { resetQuoteBoard } from "../quotes/engine";
import { sessionCookie, withSession } from "../testing/session";

const servers: Server[] = [];
const directories: string[] = [];
const csrf = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };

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

describe("session authentication", () => {
  it("rejects account reads that only send X-User-Id", async () => {
    const { url } = await listen();
    const response = await fetch(`${url}/api/account`, {
      headers: { "X-User-Id": "demo" },
    });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      type: "https://assetflow.dev/problems/unauthenticated",
      status: 401,
    });
  });

  it("rejects order placement and cancellation without a session", async () => {
    const { url } = await listen();
    const placed = await fetch(`${url}/api/orders`, {
      method: "POST",
      headers: {
        ...csrf,
        "Content-Type": "application/json",
        "Idempotency-Key": "no-session-place",
        "X-User-Id": "demo",
      },
      body: JSON.stringify({
        symbol: "NVDA",
        side: "buy",
        type: "market",
        quantity: 1,
      }),
    });
    const cancelled = await fetch(`${url}/api/orders/${randomUUID()}`, {
      method: "DELETE",
      headers: {
        ...csrf,
        "Idempotency-Key": "no-session-cancel",
        "X-User-Id": "demo",
      },
    });
    expect(placed.status).toBe(401);
    expect(cancelled.status).toBe(401);
  });

  it("returns the caller's account and orders after login", async () => {
    const { url } = await listen();
    const registered = await register(url, "ada@example.com", "password-ada");
    const account = await fetch(`${url}/api/account`, {
      headers: { cookie: registered.cookie },
    });
    const orders = await fetch(`${url}/api/orders`, {
      headers: { cookie: registered.cookie },
    });
    expect(account.status).toBe(200);
    await expect(account.json()).resolves.toMatchObject({
      accountId: registered.accountId,
      cash: "95830.77",
      positions: [],
    });
    expect(orders.status).toBe(200);
    await expect(orders.json()).resolves.toEqual([]);
    expect(registered.accountId).not.toBe("demo");
  });

  it("hides another user's order and leaves it unchanged on cancel", async () => {
    const { url, database } = await listen();
    const ada = await register(url, "ada@example.com", "password-ada");
    const grace = await register(url, "grace@example.com", "password-grace");
    const placed = await place(url, grace.cookie, "grace-limit-0001", {
      symbol: "NVDA",
      side: "buy",
      type: "limit",
      quantity: 1,
      limitPrice: 1,
    });
    expect(placed.status).toBe(201);
    const orderId = placed.body.id as string;

    const hidden = await fetch(`${url}/api/orders/${orderId}`, {
      headers: { cookie: ada.cookie },
    });
    const cancelled = await fetch(`${url}/api/orders/${orderId}`, {
      method: "DELETE",
      headers: withSession(ada.cookie, { "Idempotency-Key": "ada-cancel-0001" }),
    });
    const status = database
      .prepare(`SELECT status FROM orders WHERE id = ?`)
      .get(orderId) as { status: string };

    expect(hidden.status).toBe(404);
    expect(cancelled.status).toBe(404);
    expect(status.status).toBe("open");
    const visible = await fetch(`${url}/api/orders/${orderId}`, {
      headers: { cookie: grace.cookie },
    });
    expect(visible.status).toBe(200);
  });

  it("keeps idempotency keys independent per account and replays the same one", async () => {
    const { url } = await listen();
    const ada = await register(url, "ada@example.com", "password-ada");
    const grace = await register(url, "grace@example.com", "password-grace");
    const body = {
      symbol: "AAPL",
      side: "buy",
      type: "market",
      quantity: 1,
    };
    const first = await place(url, ada.cookie, "shared-key-0001", body);
    const second = await place(url, grace.cookie, "shared-key-0001", body);
    const replay = await place(url, ada.cookie, "shared-key-0001", body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.id).not.toBe(second.body.id);
    expect(first.body.accountId).toBe(ada.accountId);
    expect(second.body.accountId).toBe(grace.accountId);
    expect(replay.status).toBe(201);
    expect(replay.replayed).toBe(true);
    expect(replay.body.id).toBe(first.body.id);
  });

  it("forgets a session on logout and rejects an expired session", async () => {
    const { url, database } = await listen();
    const ada = await register(url, "ada@example.com", "password-ada");
    const again = await login(url, "ada@example.com", "password-ada");
    expect(again.cookie).not.toBe(ada.cookie);
    const sessions = database
      .prepare(`SELECT COUNT(*) AS n FROM sessions`)
      .get() as { n: number };
    expect(Number(sessions.n)).toBe(2);

    const logout = await fetch(`${url}/api/auth/logout`, {
      method: "POST",
      headers: withSession(ada.cookie),
    });
    const afterLogout = await fetch(`${url}/api/auth/me`, {
      headers: { cookie: ada.cookie },
    });
    expect(logout.status).toBe(204);
    expect(afterLogout.status).toBe(401);
    const me = await fetch(`${url}/api/auth/me`, {
      headers: { cookie: again.cookie },
    });
    expect(me.status).toBe(200);

    database
      .prepare(`UPDATE sessions SET expires_at = ?`)
      .run("2000-01-01T00:00:00.000Z");
    const expired = await fetch(`${url}/api/auth/me`, {
      headers: { cookie: again.cookie },
    });
    expect(expired.status).toBe(401);
  });

  it("stores a password hash and a session hash, not the secrets", async () => {
    const { url, database } = await listen();
    const ada = await register(url, "  Ada@Example.com ", "password-ada");
    const row = database
      .prepare(`SELECT email, password_hash FROM users`)
      .get() as { email: string; password_hash: string };
    expect(row.email).toBe("ada@example.com");
    expect(row.password_hash.startsWith("scrypt$")).toBe(true);
    expect(row.password_hash).not.toContain("password-ada");

    const token = ada.cookie.split("=")[1] ?? "";
    const stored = database
      .prepare(`SELECT secret_hash FROM sessions`)
      .get() as { secret_hash: string };
    expect(stored.secret_hash).toBe(
      createHash("sha256").update(token).digest("hex"),
    );
    expect(stored.secret_hash).not.toContain(token);

    const duplicate = await fetch(`${url}/api/auth/register`, {
      method: "POST",
      headers: { ...csrf, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ada@example.com", password: "password-ada" }),
    });
    const missing = await fetch(`${url}/api/auth/login`, {
      method: "POST",
      headers: { ...csrf, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "missing@example.com",
        password: "password-ada",
      }),
    });
    const wrong = await fetch(`${url}/api/auth/login`, {
      method: "POST",
      headers: { ...csrf, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "ada@example.com",
        password: "password-wrong",
      }),
    });
    expect(duplicate.status).toBe(409);
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await missing.json()).toEqual(await wrong.json());
  });

  it("limits repeated login attempts from one address", async () => {
    const { url } = await listen({ authRateLimit: 2 });
    const body = JSON.stringify({
      email: "ada@example.com",
      password: "password-ada",
    });
    const headers = { ...csrf, "Content-Type": "application/json" };
    const first = await fetch(`${url}/api/auth/login`, { method: "POST", headers, body });
    const second = await fetch(`${url}/api/auth/login`, { method: "POST", headers, body });
    const third = await fetch(`${url}/api/auth/login`, { method: "POST", headers, body });
    expect(first.status).toBe(401);
    expect(second.status).toBe(401);
    expect(third.status).toBe(429);
  });

  it("sets an HttpOnly cookie that expires with the session", async () => {
    const { url, database } = await listen();
    const response = await fetch(`${url}/api/auth/register`, {
      method: "POST",
      headers: { ...csrf, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ada@example.com", password: "password-ada" }),
    });
    const header = response.headers.getSetCookie()[0] ?? "";
    expect(header).toContain("assetflow_session=");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).not.toContain("Secure");
    const row = database
      .prepare(`SELECT expires_at FROM sessions`)
      .get() as { expires_at: string };
    const expires = /Expires=([^;]+)/.exec(header)?.[1] ?? "";
    expect(new Date(expires).toISOString()).toBe(row.expires_at);
  });
});

describe("development demo session", () => {
  it("is unavailable in production and does not claim other accounts", async () => {
    expect(isDemoAuthEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(isDemoAuthEnabled({ NODE_ENV: "test" })).toBe(true);

    const disabled = await listen({ demoAuth: false });
    const refused = await fetch(`${disabled.url}/api/auth/demo`, {
      method: "POST",
      headers: csrf,
    });
    expect(refused.status).toBe(404);

    const { url, database } = await listen();
    database
      .prepare(
        `INSERT INTO accounts (id, cash_cents, reserved_cash_cents, version)
         VALUES ('orphan', 1, 0, 0)`,
      )
      .run();
    const demo = await fetch(`${url}/api/auth/demo`, {
      method: "POST",
      headers: csrf,
    });
    expect(demo.status).toBe(200);
    const owners = database
      .prepare(`SELECT id, user_id FROM accounts ORDER BY id`)
      .all() as Array<{ id: string; user_id: string | null }>;
    const demoRow = owners.find((row) => row.id === "demo");
    const orphan = owners.find((row) => row.id === "orphan");
    expect(demoRow?.user_id).toEqual(expect.any(String));
    expect(orphan?.user_id).toBeNull();

    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const production = await listen({
        database: createDatabase(),
        corsOrigin: "https://app.example.com",
      });
      const response = await fetch(`${production.url}/api/auth/demo`, {
        method: "POST",
        headers: {
          ...csrf,
          Origin: "https://app.example.com",
        },
      });
      expect(response.status).toBe(404);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

describe("cookie CORS and CSRF", () => {
  it("accepts a credentialed request from an allowed origin", async () => {
    const origin = "https://app.example.com";
    const { url } = await listen({ corsOrigin: origin });
    const registered = await register(url, "ada@example.com", "password-ada", origin);
    const account = await fetch(`${url}/api/account`, {
      headers: { Origin: origin, cookie: registered.cookie },
    });
    expect(account.status).toBe(200);
    expect(account.headers.get("access-control-allow-origin")).toBe(origin);
    expect(account.headers.get("access-control-allow-credentials")).toBe("true");
    expect(account.headers.get("access-control-allow-origin")).not.toBe("*");
  });

  it("rejects a state change from an origin outside the allowlist", async () => {
    const { url } = await listen({ corsOrigin: "https://app.example.com" });
    const ada = await register(url, "ada@example.com", "password-ada");
    const placed = await fetch(`${url}/api/orders`, {
      method: "POST",
      headers: withSession(ada.cookie, {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
        "Idempotency-Key": "evil-origin-0001",
      }),
      body: JSON.stringify({
        symbol: "NVDA",
        side: "buy",
        type: "market",
        quantity: 1,
      }),
    });
    const orders = await fetch(`${url}/api/orders`, {
      headers: { cookie: ada.cookie },
    });
    expect(placed.status).toBe(403);
    expect(placed.headers.get("access-control-allow-origin")).toBeNull();
    await expect(orders.json()).resolves.toEqual([]);
  });

  it("rejects a state change that omits the CSRF header", async () => {
    const { url } = await listen();
    const ada = await register(url, "ada@example.com", "password-ada");
    const placed = await fetch(`${url}/api/orders`, {
      method: "POST",
      headers: {
        cookie: ada.cookie,
        "Content-Type": "application/json",
        "Idempotency-Key": "missing-csrf-0001",
      },
      body: JSON.stringify({
        symbol: "NVDA",
        side: "buy",
        type: "market",
        quantity: 1,
      }),
    });
    expect(placed.status).toBe(403);
  });

  it("keeps the public quote stream open without a session", async () => {
    const { url } = await listen();
    const response = await fetch(`${url}/api/quotes/stream`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("missing stream");
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("\n\n")) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    await reader.cancel();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(text).toContain('"symbol":"NVDA"');
    expect(text).not.toContain("buyingPower");
  });
});

describe("existing database migration", () => {
  it("adds ownership columns without deleting accounts or orders", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "assetflow-migrate-"));
    directories.push(directory);
    const databasePath = path.join(directory, "orders.sqlite");
    const raw = new DatabaseSync(databasePath);
    raw.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        cash_cents INTEGER NOT NULL,
        reserved_cash_cents INTEGER NOT NULL,
        version INTEGER NOT NULL
      );
      CREATE TABLE orders (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        order_type TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        limit_price_cents INTEGER,
        status TEXT NOT NULL,
        filled_quantity INTEGER NOT NULL,
        average_price_cents INTEGER,
        reserved_cash_cents INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO accounts (id, cash_cents, reserved_cash_cents, version)
      VALUES ('legacy', 100, 0, 0);
      INSERT INTO orders (
        id, account_id, symbol, side, order_type, quantity, limit_price_cents,
        status, filled_quantity, average_price_cents, reserved_cash_cents, created_at
      ) VALUES (
        'ord-legacy', 'legacy', 'AAPL', 'buy', 'limit', 1, 100,
        'open', 0, NULL, 0, '2020-01-01T00:00:00.000Z'
      );
    `);
    raw.close();

    const migrated = createDatabase(databasePath);
    const again = createDatabase(databasePath);
    const columns = again
      .prepare(`PRAGMA table_info(accounts)`)
      .all() as Array<{ name: string }>;
    const legacy = again
      .prepare(`SELECT user_id, cash_cents FROM accounts WHERE id = 'legacy'`)
      .get() as { user_id: string | null; cash_cents: number };
    const order = again
      .prepare(`SELECT status FROM orders WHERE id = 'ord-legacy'`)
      .get() as { status: string };

    expect(columns.filter((column) => column.name === "user_id")).toHaveLength(1);
    expect(legacy.user_id).toBeNull();
    expect(legacy.cash_cents).toBe(100);
    expect(order.status).toBe("open");
    migrated.close();
    again.close();
  });

  it("does not create a default user or demo account in production", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "assetflow-prod-db-"));
    directories.push(directory);
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const database = createDatabase(path.join(directory, "orders.sqlite"));
      const accounts = database
        .prepare(`SELECT COUNT(*) AS n FROM accounts`)
        .get() as { n: number };
      const users = database
        .prepare(`SELECT COUNT(*) AS n FROM users`)
        .get() as { n: number };
      expect(Number(accounts.n)).toBe(0);
      expect(Number(users.n)).toBe(0);
      database.close();
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

describe("session cookie configuration", () => {
  it("forces a secure cookie in production and when SameSite is None", () => {
    expect(sessionCookieConfig({ NODE_ENV: "test" }).secure).toBe(false);
    expect(sessionCookieConfig({ NODE_ENV: "production" }).secure).toBe(true);
    expect(
      sessionCookieConfig({ NODE_ENV: "test", SESSION_SAMESITE: "none" }).secure,
    ).toBe(true);
    expect(
      sessionCookieConfig({ NODE_ENV: "production", SESSION_SAMESITE: "none" })
        .sameSite,
    ).toBe("none");
  });
});

async function listen(options: ServerOptions = {}) {
  const database = options.database ?? createDatabase();
  const app = createServer({ ...options, database });
  const server = createHttpServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  return { database, url: `http://127.0.0.1:${address.port}` };
}

async function register(
  url: string,
  email: string,
  password: string,
  origin?: string,
) {
  const response = await fetch(`${url}/api/auth/register`, {
    method: "POST",
    headers: {
      ...csrf,
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify({ email, password }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { accountId: string };
  return { cookie: sessionCookie(response), accountId: body.accountId };
}

async function login(url: string, email: string, password: string) {
  const response = await fetch(`${url}/api/auth/login`, {
    method: "POST",
    headers: { ...csrf, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { accountId: string };
  return { cookie: sessionCookie(response), accountId: body.accountId };
}

async function place(
  url: string,
  cookie: string,
  key: string,
  body: Record<string, unknown>,
) {
  const response = await fetch(`${url}/api/orders`, {
    method: "POST",
    headers: withSession(cookie, {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    }),
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    replayed: response.headers.get("idempotent-replayed") === "true",
    body: (await response.json()) as { id: string; accountId: string },
  };
}

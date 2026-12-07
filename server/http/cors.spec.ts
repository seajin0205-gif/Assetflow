import { createServer as createHttpServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../index";
import { createDatabase } from "../orders/db";
import { resolveCorsPolicy } from "./cors";

const servers: Server[] = [];
const allowed = "https://app.example.com";

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

describe("CORS policy", () => {
  it("keeps open development CORS when CORS_ORIGIN is unset", () => {
    expect(resolveCorsPolicy({ NODE_ENV: "development" })).toEqual({
      mode: "development",
    });
    expect(resolveCorsPolicy({ NODE_ENV: "test" })).toEqual({
      mode: "development",
    });
  });

  it("refuses a production boot without a usable origin list", () => {
    expect(() => resolveCorsPolicy({ NODE_ENV: "production" })).toThrow(
      /CORS_ORIGIN/,
    );
    expect(() =>
      resolveCorsPolicy({ NODE_ENV: "production", CORS_ORIGIN: "*" }),
    ).toThrow(/cannot be \*/);
    expect(() =>
      resolveCorsPolicy({
        NODE_ENV: "production",
        CORS_ORIGIN: "https://app.example.com/trade",
      }),
    ).toThrow(/without a path/);
    expect(() =>
      resolveCorsPolicy({
        NODE_ENV: "production",
        CORS_ORIGIN: "https://app.example.com/",
      }),
    ).toThrow(/trailing slash/);
  });

  it("allows only the deployment host on Vercel when CORS_ORIGIN is unset", () => {
    expect(
      resolveCorsPolicy({ NODE_ENV: "production", VERCEL: "1" }),
    ).toEqual({ mode: "same-host" });
  });

  it("accepts a comma-separated allowlist", () => {
    expect(
      resolveCorsPolicy({
        NODE_ENV: "production",
        CORS_ORIGIN: "https://app.example.com, http://localhost:5173",
      }),
    ).toEqual({
      mode: "allowlist",
      origins: ["https://app.example.com", "http://localhost:5173"],
    });
  });
});

describe("CORS requests", () => {
  it("answers an allowed preflight and a same allowlist GET", async () => {
    const url = await listen(allowed);
    const preflight = await fetch(`${url}/api/orders`, {
      method: "OPTIONS",
      headers: {
        Origin: allowed,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers":
          "content-type,idempotency-key,x-assetflow-request",
      },
    });
    const quote = await fetch(`${url}/api/quotes`, {
      headers: { Origin: allowed },
    });

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(allowed);
    expect(preflight.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );
    expect(preflight.headers.get("access-control-allow-methods")).toMatch(
      /POST/,
    );
    expect(preflight.headers.get("access-control-allow-methods")).toMatch(
      /DELETE/,
    );
    const allowHeaders =
      preflight.headers.get("access-control-allow-headers")?.toLowerCase() ??
      "";
    expect(allowHeaders).toContain("content-type");
    expect(allowHeaders).toContain("idempotency-key");
    expect(allowHeaders).toContain("x-assetflow-request");
    expect(quote.status).toBe(200);
    expect(quote.headers.get("access-control-allow-origin")).toBe(allowed);
  });

  it("does not grant CORS to an origin outside the allowlist", async () => {
    const url = await listen(allowed);
    const preflight = await fetch(`${url}/api/orders`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "DELETE",
        "Access-Control-Request-Headers": "idempotency-key,x-assetflow-request",
      },
    });
    const account = await fetch(`${url}/api/account`, {
      headers: { Origin: "https://evil.example" },
    });

    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    expect(account.status).toBe(401);
    expect(account.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("reflects the Vercel host and rejects a different origin", async () => {
    const host = "assetflow-amber-one.vercel.app";
    const url = await listen(undefined, {
      NODE_ENV: "production",
      VERCEL: "1",
    });
    const same = await fetch(`${url}/api/quotes`, {
      headers: {
        Origin: `https://${host}`,
        "x-forwarded-host": host,
      },
    });
    const other = await fetch(`${url}/api/orders`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "x-forwarded-host": host,
        "Content-Type": "application/json",
        "X-Assetflow-Request": "1",
      },
      body: "{}",
    });

    expect(same.status).toBe(200);
    expect(same.headers.get("access-control-allow-origin")).toBe(
      `https://${host}`,
    );
    expect(same.headers.get("access-control-allow-credentials")).toBe("true");
    expect(other.status).toBe(403);
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("reflects localhost and credentials when development CORS is unset", async () => {
    const url = await listen("");
    const response = await fetch(`${url}/api/ping`, {
      headers: { Origin: "http://localhost:8080" },
    });
    const foreign = await fetch(`${url}/api/ping`, {
      headers: { Origin: "https://evil.example" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:8080",
    );
    expect(response.headers.get("access-control-allow-credentials")).toBe(
      "true",
    );
    expect(response.headers.get("access-control-allow-origin")).not.toBe("*");
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
  });
});

async function listen(
  corsOrigin?: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const app = createServer({
    database: createDatabase(),
    ...(env ? { env } : {}),
    ...(corsOrigin === undefined ? {} : { corsOrigin }),
  });
  const server = createHttpServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  return `http://127.0.0.1:${address.port}`;
}

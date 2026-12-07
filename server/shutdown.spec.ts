import { spawn, type ChildProcess } from "node:child_process";
import { createServer as createHttpServer, type Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createServer } from "./index";
import { openDemoSession, withSession } from "./testing/session";
import { closeDatabase, createDatabase } from "./orders/db";
import { resetQuoteBoard } from "./quotes/engine";
import { closeQuoteStreams } from "./quotes/routes";
import { shutdownHttpServer } from "./shutdown";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const servers: Server[] = [];
const children: ChildProcess[] = [];
const directories: string[] = [];

afterEach(async () => {
  closeQuoteStreams();
  resetQuoteBoard();
  for (const child of children.splice(0)) {
    if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
  }
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("shutdown", () => {
  it("finishes the current request and stops accepting new ones", async () => {
    let release: () => void = () => {};
    let markArrived: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrived = new Promise<void>((resolve) => {
      markArrived = resolve;
    });
    const app = express();
    app.get("/slow", async (_req, res) => {
      markArrived();
      await gate;
      res.json({ done: true });
    });
    const server = createHttpServer(app);
    servers.push(server);
    const url = await listen(server);

    const pending = fetch(`${url}/slow`).then((response) => response.json());
    await arrived;
    const stopping = shutdownHttpServer(server);
    await expect(fetch(`${url}/after`)).rejects.toThrow();
    release();

    await expect(pending).resolves.toEqual({ done: true });
    await stopping;
  });

  it("ends an open quote stream while draining", async () => {
    const database = createDatabase();
    const server = createHttpServer(createServer({ database }));
    servers.push(server);
    const url = await listen(server);
    const stream = await fetch(`${url}/api/quotes/stream`);
    const reader = stream.body?.getReader();
    if (!reader) throw new Error("missing stream");
    const first = await reader.read();
    expect(first.done).toBe(false);

    const started = Date.now();
    await shutdownHttpServer(server);
    expect(Date.now() - started).toBeLessThan(5_000);
    await closeDatabase(database);
    await reader.cancel().catch(() => undefined);
  });
});

describe("production process", () => {
  it("refuses to boot without ORDER_DB_PATH", async () => {
    const child = startChild({
      ORDER_DB_PATH: "",
      CORS_ORIGIN: "https://app.example.com",
    });
    const result = await waitForExit(child);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/ORDER_DB_PATH/);
    expect(result.stdout).not.toMatch(/running on port/);
  });

  it("refuses to boot without CORS_ORIGIN", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "assetflow-cors-"));
    directories.push(directory);
    const child = startChild({
      ORDER_DB_PATH: path.join(directory, "orders.sqlite"),
      CORS_ORIGIN: "",
    });
    const result = await waitForExit(child);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/CORS_ORIGIN/);
    expect(result.stdout).not.toMatch(/running on port/);
  });

  it("keeps an order after SIGTERM and a new process", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "assetflow-run-"));
    directories.push(directory);
    const databasePath = path.join(directory, "nested", "orders.sqlite");

    const first = await boot(databasePath);
    const stream = await fetch(`${first.url}/api/quotes/stream`);
    const reader = stream.body?.getReader();
    if (!reader) throw new Error("missing stream");
    expect((await reader.read()).done).toBe(false);
    const health = await fetch(`${first.url}/health`);
    expect(health.status).toBe(200);

    const cookie = await openDemoSession(first.url);
    const placed = await fetch(`${first.url}/api/orders`, {
      method: "POST",
      headers: withSession(cookie, {
        "Content-Type": "application/json",
        "Idempotency-Key": "process-restart-0001",
      }),
      body: JSON.stringify({
        symbol: "AAPL",
        side: "buy",
        type: "market",
        quantity: 2,
      }),
    });
    expect(placed.status).toBe(201);
    const order = (await placed.json()) as { id: string; status: string };
    expect(order.status).toBe("filled");

    const stopped = waitForExit(first.child);
    first.child.kill("SIGTERM");
    const result = await stopped;
    await reader.cancel().catch(() => undefined);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("database closed");
    expect(fs.existsSync(databasePath)).toBe(true);

    const second = await boot(databasePath);
    const loaded = await fetch(`${second.url}/api/orders/${order.id}`, {
      headers: { cookie },
    });
    expect(loaded.status).toBe(200);
    await expect(loaded.json()).resolves.toMatchObject({
      id: order.id,
      symbol: "AAPL",
      quantity: 2,
      status: "filled",
    });
    const again = await fetch(`${second.url}/health`);
    expect(again.status).toBe(200);

    const ended = waitForExit(second.child);
    second.child.kill("SIGINT");
    const secondResult = await ended;
    expect(secondResult.code).toBe(0);
    expect(secondResult.stdout).toContain("Received SIGINT");
    expect(secondResult.stdout).toContain("database closed");
  });
});

function startChild(env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "server/node-build.ts"],
    {
      cwd: repoRoot,
      env: { ...process.env, PORT: "0", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.push(child);
  return child;
}

async function boot(databasePath: string) {
  const child = startChild({
    ORDER_DB_PATH: databasePath,
    CORS_ORIGIN: "https://app.example.com",
  });
  const port = await waitForPort(child);
  return { child, url: `http://127.0.0.1:${port}` };
}

function waitForPort(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`server did not listen\n${stdout}\n${stderr}`));
    }, 15_000);
    const onStdout = (chunk: Buffer) => {
      stdout += chunk.toString();
      const match = stdout.match(/running on port (\d+)/);
      if (!match) return;
      cleanup();
      resolve(Number(match[1]));
    };
    const onStderr = (chunk: Buffer) => {
      stderr += chunk.toString();
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`exited ${code} before listen\n${stdout}\n${stderr}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout?.off("data", onStdout);
      child.stderr?.off("data", onStderr);
      child.off("exit", onExit);
    };
    child.stdout?.on("data", onStdout);
    child.stderr?.on("data", onStderr);
    child.on("exit", onExit);
  });
}

function waitForExit(child: ChildProcess): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`shutdown timed out\n${stdout}\n${stderr}`));
    }, 15_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  return `http://127.0.0.1:${address.port}`;
}

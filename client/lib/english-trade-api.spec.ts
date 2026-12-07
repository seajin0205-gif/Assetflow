import { createServer as createHttpServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabase } from "../../server/orders/db";
import { resetQuoteBoard } from "../../server/quotes/engine";
import { createServer } from "../../server";
import { openDemoSession } from "../../server/testing/session";
import {
  connectQuoteStream,
  createEnglishTradeClient,
  createOrderGate,
  englishTradeMessages,
  isTradeFailure,
  orderFingerprint,
} from "./english-trade-api";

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

describe("english trade client", () => {
  it("buys, reads the order back, and replays the same idempotency key", async () => {
    const { url, cookie } = await listen();
    const client = authedClient(url, cookie);
    const key = "english-buy-0001";
    const body = {
      symbol: "AAPL",
      side: "buy" as const,
      type: "market" as const,
      quantity: 1,
    };

    const placed = await client.place(body, key);
    const replay = await client.place(body, key);
    expect(placed.ok).toBe(true);
    expect(replay.ok).toBe(true);
    if (!placed.ok || !replay.ok) return;
    expect(placed.data.status).toBe("filled");
    expect(replay.replayed).toBe(true);
    expect(replay.data.id).toBe(placed.data.id);

    const listed = await client.orders();
    const loaded = await client.order(placed.data.id);
    expect(listed.ok).toBe(true);
    expect(loaded.ok).toBe(true);
    if (!listed.ok || !loaded.ok) return;
    expect(listed.data).toHaveLength(1);
    expect(loaded.data).toMatchObject({
      id: placed.data.id,
      side: "buy",
      symbol: "AAPL",
      status: "filled",
    });
  });

  it("sells shares the seeded account holds", async () => {
    const { url, cookie } = await listen();
    const client = authedClient(url, cookie);
    const placed = await client.place(
      { symbol: "NVDA", side: "sell", type: "market", quantity: 1 },
      "english-sell-0001",
    );
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    const loaded = await client.order(placed.data.id);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data).toMatchObject({ side: "sell", status: "filled", quantity: 1 });

    const account = await client.account();
    expect(account.ok).toBe(true);
    if (!account.ok) return;
    expect(
      account.data.positions.find((position) => position.symbol === "NVDA")?.quantity,
    ).toBe(11);
  });

  it("cancels an open limit order and does not report a rejected cancel as success", async () => {
    const { url, cookie } = await listen();
    const client = authedClient(url, cookie);
    const placed = await client.place(
      {
        symbol: "NVDA",
        side: "buy",
        type: "limit",
        quantity: 2,
        limitPrice: 100,
      },
      "english-limit-0001",
    );
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    expect(placed.data.status).toBe("open");

    const cancelled = await client.cancel(placed.data.id, "english-cancel-0001");
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    const loaded = await client.order(placed.data.id);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.status).toBe("cancelled");

    const missing = await client.cancel("missing-order", "english-cancel-0002");
    expect(isTradeFailure(missing)).toBe(true);
    if (!isTradeFailure(missing)) return;
    expect(missing.message.length).toBeGreaterThan(0);
  });

  it("ignores a second click and reuses the key after a dropped request", async () => {
    const gate = createOrderGate();
    const body = {
      symbol: "MSFT",
      side: "buy" as const,
      type: "market" as const,
      quantity: 1,
    };
    const fingerprint = orderFingerprint(body);
    const first = gate.start(fingerprint);
    const second = gate.start(fingerprint);
    expect(first).toEqual(expect.any(String));
    expect(second).toBeNull();
    gate.retry();
    expect(gate.start(fingerprint)).toBe(first);
  });

  it("reports a lost connection instead of a filled order", async () => {
    const client = createEnglishTradeClient({
      fetch: () => Promise.reject(new Error("offline")),
    });
    const result = await client.place(
      { symbol: "NVDA", side: "buy", type: "market", quantity: 1 },
      "english-offline-0001",
    );
    expect(isTradeFailure(result)).toBe(true);
    if (!isTradeFailure(result)) return;
    expect(result.status).toBe(0);
    expect(result.message).toBe(englishTradeMessages.serverDown);
  });

  it("reads the quote snapshot and a live stream event", async () => {
    const { url } = await listen();
    const client = createEnglishTradeClient({ baseUrl: url });
    const snapshot = await client.quotes();
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    const nvda = snapshot.data.quotes.find((quote) => quote.symbol === "NVDA");
    expect(nvda?.price).toBe(892.4);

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

    let boardPrice = 0;
    let failed = false;
    const stop = connectQuoteStream(
      {
        onBoard: (board) => {
          boardPrice = board.quotes.find((quote) => quote.symbol === "NVDA")?.price ?? 0;
        },
        onError: () => {
          failed = true;
        },
      },
      () => {
        const source = {
          onmessage: null as ((event: { data: string }) => void) | null,
          onerror: null as (() => void) | null,
          close: () => undefined,
        };
        queueMicrotask(() => {
          source.onmessage?.({
            data: text.replace(/^data: /, "").trim(),
          });
        });
        return source;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop();
    expect(failed).toBe(false);
    expect(boardPrice).toBe(892.4);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
  });

  it("surfaces a broken quote stream", () => {
    let failed = false;
    const stop = connectQuoteStream(
      {
        onBoard: () => undefined,
        onError: () => {
          failed = true;
        },
      },
      () => {
        const source = {
          onmessage: null as ((event: { data: string }) => void) | null,
          onerror: null as (() => void) | null,
          close: () => undefined,
        };
        queueMicrotask(() => source.onerror?.());
        return source;
      },
    );
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        stop();
        expect(failed).toBe(true);
        resolve();
      }, 0);
    });
  });
});

async function listen() {
  const database = createDatabase();
  const app = createServer({ database });
  const server = createHttpServer(app);
  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  const url = `http://127.0.0.1:${address.port}`;
  const cookie = await openDemoSession(url);
  return { url, cookie };
}

function authedClient(url: string, cookie: string) {
  return createEnglishTradeClient({
    baseUrl: url,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("cookie", cookie);
      return fetch(input, { ...init, headers });
    },
  });
}

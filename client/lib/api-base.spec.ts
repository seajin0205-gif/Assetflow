import { afterEach, describe, expect, it, vi } from "vitest";
import { apiUrl, quoteStreamUrl, readApiBase } from "@/lib/api-base";
import {
  connectQuoteStream,
  createEnglishTradeClient,
} from "@/lib/english-trade-api";

describe("API base URL", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("keeps same-origin paths when VITE_API_BASE_URL is unset", () => {
    expect(readApiBase()).toBe("");
    expect(apiUrl("/api/orders")).toBe("/api/orders");
    expect(apiUrl("/api/account")).toBe("/api/account");
    expect(quoteStreamUrl()).toBe("/api/quotes/stream");
  });

  it("strips trailing slashes before joining /api paths", () => {
    const base = "https://api.example.com/";
    expect(readApiBase(base)).toBe("https://api.example.com");
    expect(apiUrl("/api/orders", base)).toBe(
      "https://api.example.com/api/orders",
    );
    expect(apiUrl("/api/orders/order-1", base)).toBe(
      "https://api.example.com/api/orders/order-1",
    );
    expect(apiUrl("/api/account", base)).toBe(
      "https://api.example.com/api/account",
    );
    expect(quoteStreamUrl(base)).toBe(
      "https://api.example.com/api/quotes/stream",
    );
  });

  it("sends orders and account requests to the external API", async () => {
    const urls: string[] = [];
    const client = createEnglishTradeClient({
      baseUrl: "https://api.example.com///",
      fetch: async (input) => {
        urls.push(String(input));
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });

    await client.orders();
    await client.order("abc");
    await client.place(
      { symbol: "NVDA", side: "buy", type: "market", quantity: 1 },
      "external-place-0001",
    );
    await client.cancel("abc", "external-cancel-0001");
    await client.account();

    expect(urls).toEqual([
      "https://api.example.com/api/orders",
      "https://api.example.com/api/orders/abc",
      "https://api.example.com/api/orders",
      "https://api.example.com/api/orders/abc",
      "https://api.example.com/api/account",
    ]);
  });

  it("opens EventSource on the external quote stream and leaves reconnect to the browser", () => {
    const opened: string[] = [];
    let closed = false;
    class FakeEventSource {
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(url: string) {
        opened.push(url);
      }
      close() {
        closed = true;
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com/");

    const stop = connectQuoteStream({
      onBoard: () => undefined,
      onError: () => undefined,
    });
    const source = opened[0];
    expect(source).toBe("https://api.example.com/api/quotes/stream");
    expect(closed).toBe(false);
    stop();
    expect(closed).toBe(true);
  });
});

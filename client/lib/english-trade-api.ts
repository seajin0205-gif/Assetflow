import type {
  AccountResponse,
  OrderResponse,
  PlaceOrderRequest,
  ProblemDetails,
} from "@shared/api";
import type { ChartPoint, LiveQuote, QuoteSymbol } from "@shared/market";

/** Demo account already seeded by the order service. */
export const ENGLISH_TRADE_ACCOUNT_ID = "demo";

export const englishTradeMessages = {
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  offline: "Offline",
  serverDown: "Unable to reach the trading server.",
  waiting: "Market data is not available yet.",
  loadingOrders: "Loading orders…",
  loadingPositions: "Loading…",
  noOrders: "No orders yet.",
  noHoldings: "No holdings.",
  submitting: "Submitting…",
  cancelling: "Cancelling…",
  cancel: "Cancel",
  cancelled: "Cancelled",
  orderRejected: "The order was not accepted.",
  cancelRejected: "The order could not be cancelled.",
  unexpected: "The trading server returned an unexpected response.",
  cancelledOrder: "Order cancelled.",
} as const;

export type QuoteBoard = {
  sequence: number;
  quotes: LiveQuote[];
  charts: Record<QuoteSymbol, ChartPoint[]>;
};

export type TradeFailure = {
  ok: false;
  status: number;
  message: string;
};

export type TradeSuccess<T> = {
  ok: true;
  status: number;
  data: T;
  replayed: boolean;
};

export type TradeResult<T> = TradeSuccess<T> | TradeFailure;

export function isTradeFailure<T>(
  result: TradeResult<T>,
): result is TradeFailure {
  return result.ok === false;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type QuoteStreamHandlers = {
  onBoard: (board: QuoteBoard) => void;
  onError: () => void;
};

type QuoteStreamSource = {
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  close: () => void;
};

export function createEnglishTradeClient(options?: {
  fetch?: FetchLike;
  baseUrl?: string;
  accountId?: string;
}) {
  const fetchImpl = options?.fetch ?? fetch;
  const baseUrl = options?.baseUrl ?? "";
  const accountId = options?.accountId ?? ENGLISH_TRADE_ACCOUNT_ID;

  const accountHeaders = (idempotencyKey?: string) => {
    const headers = new Headers();
    headers.set("X-User-Id", accountId);
    if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
    return headers;
  };

  async function read<T>(response: Response): Promise<TradeResult<T>> {
    const replayed = response.headers.get("Idempotent-Replayed") === "true";
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        return {
          ok: false,
          status: response.status,
          message: englishTradeMessages.unexpected,
        };
      }
    }
    if (!response.ok) {
      const problem = body as Partial<ProblemDetails> | null;
      return {
        ok: false,
        status: response.status,
        message:
          problem?.detail ||
          (response.status === 404
            ? englishTradeMessages.cancelRejected
            : englishTradeMessages.orderRejected),
      };
    }
    return { ok: true, status: response.status, data: body as T, replayed };
  }

  async function send<T>(
    path: string,
    init: RequestInit,
    idempotencyKey?: string,
  ): Promise<TradeResult<T>> {
    try {
      const headers = accountHeaders(idempotencyKey);
      const extra = new Headers(init.headers);
      extra.forEach((value, key) => headers.set(key, value));
      const response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers });
      return await read<T>(response);
    } catch {
      return {
        ok: false,
        status: 0,
        message: englishTradeMessages.serverDown,
      };
    }
  }

  return {
    quotes: () => send<QuoteBoard>("/api/quotes", { method: "GET" }),
    account: () => send<AccountResponse>("/api/account", { method: "GET" }),
    orders: () => send<OrderResponse[]>("/api/orders", { method: "GET" }),
    order: (id: string) =>
      send<OrderResponse>(`/api/orders/${encodeURIComponent(id)}`, {
        method: "GET",
      }),
    place: (body: PlaceOrderRequest, idempotencyKey: string) =>
      send<OrderResponse>(
        "/api/orders",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        idempotencyKey,
      ),
    cancel: (id: string, idempotencyKey: string) =>
      send<OrderResponse>(
        `/api/orders/${encodeURIComponent(id)}`,
        { method: "DELETE" },
        idempotencyKey,
      ),
  };
}

export function createIdempotencyKey(): string {
  return crypto.randomUUID();
}

/**
 * One key per order attempt. A second click while the request is open does
 * nothing. A network retry of the same order reuses the key.
 */
export function createOrderGate() {
  let pending: { fingerprint: string; key: string } | null = null;
  let busy = false;

  return {
    start(fingerprint: string): string | null {
      if (busy) return null;
      if (!pending || pending.fingerprint !== fingerprint) {
        pending = { fingerprint, key: createIdempotencyKey() };
      }
      busy = true;
      return pending.key;
    },
    succeed() {
      busy = false;
      pending = null;
    },
    retry() {
      busy = false;
    },
    fail() {
      busy = false;
      pending = null;
    },
  };
}

export function orderFingerprint(body: PlaceOrderRequest): string {
  return JSON.stringify({
    symbol: body.symbol,
    side: body.side,
    type: body.type,
    quantity: body.quantity,
    limitPrice: body.limitPrice ?? null,
  });
}

export function connectQuoteStream(
  handlers: QuoteStreamHandlers,
  open: () => QuoteStreamSource = () =>
    new EventSource("/api/quotes/stream") as unknown as QuoteStreamSource,
): () => void {
  const source = open();
  source.onmessage = (event) => {
    try {
      const board = JSON.parse(event.data) as QuoteBoard;
      if (!Array.isArray(board.quotes) || !board.charts) {
        handlers.onError();
        return;
      }
      handlers.onBoard(board);
    } catch {
      handlers.onError();
    }
  };
  source.onerror = () => handlers.onError();
  return () => source.close();
}

export function isQuoteSymbol(symbol: string): symbol is QuoteSymbol {
  return (
    symbol === "NVDA" ||
    symbol === "AAPL" ||
    symbol === "TSLA" ||
    symbol === "MSFT"
  );
}

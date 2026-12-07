import { useCallback, useEffect, useRef, useState } from "react";
import type { OrderResponse, PlaceOrderRequest } from "@shared/api";
import type { LiveQuote } from "@shared/market";
import {
  connectQuoteStream,
  createEnglishTradeClient,
  createIdempotencyKey,
  createOrderGate,
  englishTradeMessages,
  isTradeFailure,
  orderFingerprint,
  type QuoteBoard,
} from "@/lib/english-trade-api";

export type EnglishLink = "connecting" | "live" | "reconnecting" | "offline";

export type EnglishHolding = {
  symbol: string;
  qty: number;
  available: number;
  avg: number;
  value: number;
  pnl: number;
};

export type EnglishOrder = {
  id: string;
  side: "buy" | "sell";
  symbol: string;
  qty: number;
  price: number;
  status: "filled" | "open" | "cancelled";
};

export type EnglishActionResult =
  | { ok: true; order: OrderResponse }
  | { ok: false; ignored?: boolean; message: string };

export function actionError(result: EnglishActionResult): string | null {
  if (result.ok !== false) return null;
  if (result.ignored) return null;
  return result.message;
}

type Position = {
  symbol: string;
  quantity: number;
  reservedQuantity: number;
  avgCost: string;
};

function toOrder(order: OrderResponse): EnglishOrder {
  const raw = order.averagePrice ?? order.limitPrice ?? "0";
  return {
    id: order.id,
    side: order.side,
    symbol: order.symbol,
    qty: order.quantity,
    price: Number(raw),
    status: order.status,
  };
}

export function holdingsFrom(
  quotes: LiveQuote[],
  positions: Position[],
): EnglishHolding[] {
  return positions.map((position) => {
    const mark =
      quotes.find((quote) => quote.symbol === position.symbol)?.price ??
      Number(position.avgCost);
    const avg = Number(position.avgCost);
    const pnl =
      avg === 0 ? 0 : Math.round(((mark - avg) / avg) * 1000) / 10;
    return {
      symbol: position.symbol,
      qty: position.quantity,
      available: Math.max(0, position.quantity - position.reservedQuantity),
      avg,
      value: position.quantity * mark,
      pnl,
    };
  });
}

export function useEnglishTrade(enabled: boolean) {
  const client = useRef(createEnglishTradeClient());
  const gate = useRef(createOrderGate());
  const cancelLock = useRef<string | null>(null);
  const quotesRef = useRef<LiveQuote[]>([]);
  const [board, setBoard] = useState<QuoteBoard | null>(null);
  const [link, setLink] = useState<EnglishLink>("connecting");
  const [notice, setNotice] = useState<string | null>(null);
  const [buyingPower, setBuyingPower] = useState<number | null>(null);
  const [holdings, setHoldings] = useState<EnglishHolding[] | null>(null);
  const [orders, setOrders] = useState<EnglishOrder[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);

  const noteAuth = useCallback((result: { ok: boolean; status?: number }) => {
    if (result.ok || result.status !== 401) return false;
    setSignedIn(false);
    setNeedsSignIn(true);
    setNotice(null);
    return true;
  }, []);

  const applyBoard = useCallback((next: QuoteBoard) => {
    quotesRef.current = next.quotes;
    setBoard(next);
    setLink("live");
    setNotice((current) =>
      current === englishTradeMessages.serverDown ? null : current,
    );
    setHoldings((current) =>
      current ? holdingsFrom(next.quotes, current.map(asPosition)) : current,
    );
  }, []);

  const reloadLedger = useCallback(async () => {
    const [accountResult, orderResult] = await Promise.all([
      client.current.account(),
      client.current.orders(),
    ]);
    if (noteAuth(accountResult) || noteAuth(orderResult)) {
      return "unauthenticated";
    }
    if (isTradeFailure(accountResult)) {
      setNotice(accountResult.message);
      return accountResult.message;
    }
    if (isTradeFailure(orderResult)) {
      setNotice(orderResult.message);
      return orderResult.message;
    }
    setSignedIn(true);
    setNeedsSignIn(false);
    setNotice(null);
    setBuyingPower(Number(accountResult.data.buyingPower));
    setHoldings(
      holdingsFrom(quotesRef.current, accountResult.data.positions),
    );
    setOrders(orderResult.data.map(toOrder));
    return null;
  }, [noteAuth]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void client.current.quotes().then((result) => {
      if (cancelled) return;
      if (isTradeFailure(result)) {
        setLink("offline");
        setNotice(result.message);
        return;
      }
      applyBoard(result.data);
    });
    void reloadLedger();
    const stop = connectQuoteStream({
      onBoard: (next) => {
        if (!cancelled) applyBoard(next);
      },
      onError: () => {
        if (cancelled) return;
        setLink((current) => (current === "live" ? "reconnecting" : "offline"));
        setNotice((current) => {
          if (quotesRef.current.length > 0) return current;
          return current ?? englishTradeMessages.serverDown;
        });
      },
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [applyBoard, enabled, reloadLedger]);

  const submit = useCallback(
    async (body: PlaceOrderRequest): Promise<EnglishActionResult> => {
      const key = gate.current.start(orderFingerprint(body));
      if (!key) {
        return {
          ok: false,
          ignored: true,
          message: englishTradeMessages.submitting,
        };
      }
      setSubmitting(true);
      try {
        const placed = await client.current.place(body, key);
        if (isTradeFailure(placed)) {
          if (noteAuth(placed)) {
            gate.current.fail();
            return { ok: false, message: placed.message };
          }
          if (placed.status === 0) {
            gate.current.retry();
            setNotice(placed.message);
          } else {
            gate.current.fail();
          }
          return { ok: false, message: placed.message };
        }
        const confirmed = await client.current.order(placed.data.id);
        if (isTradeFailure(confirmed)) {
          gate.current.succeed();
          await reloadLedger();
          return { ok: false, message: confirmed.message };
        }
        gate.current.succeed();
        await reloadLedger();
        return { ok: true, order: confirmed.data };
      } finally {
        setSubmitting(false);
      }
    },
    [noteAuth, reloadLedger],
  );

  const cancel = useCallback(
    async (orderId: string): Promise<EnglishActionResult> => {
      if (cancelLock.current) {
        return {
          ok: false,
          ignored: true,
          message: englishTradeMessages.cancelling,
        };
      }
      cancelLock.current = orderId;
      setCancellingId(orderId);
      try {
        const result = await client.current.cancel(orderId, createIdempotencyKey());
        if (isTradeFailure(result)) {
          if (noteAuth(result)) return { ok: false, message: result.message };
          if (result.status === 0) setNotice(result.message);
          return { ok: false, message: result.message };
        }
        const confirmed = await client.current.order(result.data.id);
        if (isTradeFailure(confirmed)) {
          await reloadLedger();
          return { ok: false, message: confirmed.message };
        }
        if (confirmed.data.status !== "cancelled") {
          await reloadLedger();
          return { ok: false, message: englishTradeMessages.cancelRejected };
        }
        await reloadLedger();
        return { ok: true, order: confirmed.data };
      } finally {
        cancelLock.current = null;
        setCancellingId(null);
      }
    },
    [noteAuth, reloadLedger],
  );

  const signOut = useCallback(async () => {
    await client.current.logout();
    setSignedIn(false);
    setNeedsSignIn(true);
    setBuyingPower(null);
    setHoldings(null);
    setOrders(null);
  }, []);

  return {
    ready: board !== null,
    link,
    notice: enabled ? notice : null,
    quotes: board?.quotes ?? [],
    charts: board?.charts ?? null,
    buyingPower: enabled ? buyingPower : null,
    holdings: enabled ? holdings : null,
    orders: enabled ? orders : null,
    submitting,
    cancellingId,
    submit,
    cancel,
    signedIn: enabled && signedIn,
    needsSignIn: enabled && needsSignIn,
    signOut,
  };
}

function asPosition(holding: EnglishHolding): Position {
  return {
    symbol: holding.symbol,
    quantity: holding.qty,
    reservedQuantity: holding.qty - holding.available,
    avgCost: holding.avg.toFixed(2),
  };
}

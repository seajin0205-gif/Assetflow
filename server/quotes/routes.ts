import { Router } from "express";
import type { MarketSnapshot } from "@shared/market";
import { currentQuoteBoard, subscribeQuotes } from "./engine";

export type QuoteBoard = Pick<MarketSnapshot, "sequence" | "quotes" | "charts">;

const streamClosers = new Set<() => void>();

/** Ends every open quote stream so a process shutdown can drain the server. */
export function closeQuoteStreams(): void {
  for (const close of [...streamClosers]) close();
}

export function createQuoteRouter(): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(toBoard(currentQuoteBoard()));
  });

  router.get("/stream", (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();

    const state = { closed: false };
    const send = (next: MarketSnapshot) => {
      if (state.closed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(toBoard(next))}\n\n`);
      const flushable = res as typeof res & { flush?: () => void };
      flushable.flush?.();
    };
    send(currentQuoteBoard());
    const unsubscribe = subscribeQuotes(send);
    const heartbeat = setInterval(() => {
      if (state.closed || res.writableEnded) return;
      res.write(": keep-alive\n\n");
    }, 15000);

    const closeStream = () => {
      if (state.closed) return;
      state.closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      streamClosers.delete(closeStream);
      if (!res.writableEnded) res.end();
    };
    streamClosers.add(closeStream);
    req.on("close", closeStream);
  });

  return router;
}

function toBoard(snapshot: MarketSnapshot): QuoteBoard {
  return {
    sequence: snapshot.sequence,
    quotes: snapshot.quotes,
    charts: snapshot.charts,
  };
}

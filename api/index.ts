import type { IncomingMessage, ServerResponse } from "node:http";
import type { Express } from "express";

export const maxDuration = 60;

let appPromise: Promise<Express> | undefined;

function loadApp(): Promise<Express> {
  appPromise ??= import("../server").then((server) => server.createServer());
  return appPromise;
}

function sendFailure(res: ServerResponse, error: unknown): void {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  const body = [
    "Assetflow API failed to start",
    `node ${process.version}`,
    `VERCEL=${process.env.VERCEL ?? ""}`,
    `NODE_ENV=${process.env.NODE_ENV ?? ""}`,
    detail,
  ].join("\n");
  if (!res.headersSent) {
    res.statusCode = 500;
    res.setHeader("content-type", "text/plain; charset=utf-8");
  }
  res.end(body);
}

/**
 * Express writes the Node response directly so the quote stream is not
 * buffered. A startup failure is returned as text so the Vercel log is
 * visible on the public site.
 */
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!res || typeof res.setHeader !== "function") {
    throw new Error("Vercel did not provide a Node response");
  }
  try {
    const app = await loadApp();
    app(req, res);
  } catch (error) {
    appPromise = undefined;
    sendFailure(res, error);
  }
}

import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "../server";

const app = createServer();

/**
 * Hand the Node response to Express. serverless-http waits for the body to
 * finish, which holds the quote stream until the function closes.
 */
export default function handler(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  app(req, res);
}

export const maxDuration = 60;

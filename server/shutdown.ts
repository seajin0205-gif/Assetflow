import type { Server } from "node:http";
import { closeQuoteStreams } from "./quotes/routes";

const DRAIN_MS = 10_000;

/**
 * Stops new connections, ends quote streams, and waits for requests already
 * in progress. The caller closes the database after this resolves.
 */
export async function shutdownHttpServer(server: Server): Promise<void> {
  closeQuoteStreams();
  server.closeIdleConnections();

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      console.error(
        "Timed out waiting for open connections to finish; closing them",
      );
      server.closeAllConnections();
      reject(new Error("Shutdown drain timed out"));
    }, DRAIN_MS);

    server.close((error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    });
  });
}

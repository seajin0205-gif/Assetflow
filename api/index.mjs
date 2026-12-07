let app;
let bootError;

try {
  const server = await import("../dist/server/node-build.mjs");
  app = server.createServer();
} catch (error) {
  bootError = error;
}

export const maxDuration = 60;

function sendFailure(res, error) {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  if (!res.headersSent) {
    res.statusCode = 500;
    res.setHeader("content-type", "text/plain; charset=utf-8");
  }
  res.end(
    [
      "Assetflow API failed to start",
      `node ${process.version}`,
      `VERCEL=${process.env.VERCEL ?? ""}`,
      detail,
    ].join("\n"),
  );
}

export default function handler(req, res) {
  if (!res || typeof res.setHeader !== "function") {
    throw new Error("Vercel did not provide a Node response");
  }
  if (!app) {
    sendFailure(res, bootError);
    return;
  }
  try {
    app(req, res);
  } catch (error) {
    sendFailure(res, error);
  }
}

import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PLEXUS_FAVICON_MARKER,
  PLEXUS_PAGE_MARKER,
  inspectPort,
  probeHttp,
  probePlexusFavicon,
  probePlexusServer,
} from "../src/server.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function listenHttp(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return (server.address() as AddressInfo).port;
}

async function listenRaw(onSocket: (socket: net.Socket) => void): Promise<number> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    onSocket(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return (server.address() as AddressInfo).port;
}

async function getUnusedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const PLEXUS_HTML =
  "<!DOCTYPE html><html><head><title>Plexus Agent Config</title></head><body>dashboard</body></html>";

const PLEXUS_FAVICON = readFileSync(
  path.resolve(import.meta.dirname, "../../web/public/favicon.svg"),
  "utf8",
);

describe("probeHttp", () => {
  it("detects the Plexus dashboard marker early, even when the body streams slowly", async () => {
    const port = await listenHttp((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.write("<!DOCTYPE html><html><head>");
      setTimeout(() => {
        res.write("<title>Plexus Agent Config</title>");
        setTimeout(() => res.end("</head><body>rest of page</body></html>"), 50);
      }, 10);
    });
    const result = await probeHttp(`http://127.0.0.1:${port}/`, { timeoutMs: 1000 });
    expect(result.kind).toBe("plexus");
    expect(PLEXUS_PAGE_MARKER).toContain("Plexus Agent Config");
  });

  it("reports a non-Plexus HTTP response as 'response'", async () => {
    const port = await listenHttp((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><title>Some other app</title></html>");
    });
    const result = await probeHttp(`http://127.0.0.1:${port}/`, { timeoutMs: 1000 });
    expect(result.kind).toBe("response");
    expect(result.statusCode).toBe(200);
  });

  it("reports a refused connection when nothing is listening", async () => {
    const port = await getUnusedPort();
    const result = await probeHttp(`http://127.0.0.1:${port}/`, { timeoutMs: 500 });
    expect(result.kind).toBe("refused");
  });

  it("times out when the peer accepts the connection but never responds", async () => {
    const port = await listenRaw(() => undefined);
    const started = Date.now();
    const result = await probeHttp(`http://127.0.0.1:${port}/`, { timeoutMs: 80 });
    expect(result.kind).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("returns an error result for malformed URLs", async () => {
    const result = await probeHttp("not-a-url");
    expect(result.kind).toBe("error");
  });
});

describe("probePlexusServer", () => {
  it("returns true when the base URL serves the Plexus dashboard", async () => {
    const port = await listenHttp((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(PLEXUS_HTML);
    });
    expect(await probePlexusServer(`http://127.0.0.1:${port}`)).toBe(true);
    expect(await probePlexusServer(`http://127.0.0.1:${port}/`)).toBe(true);
  });

  it("returns false for another app or an unreachable port", async () => {
    const otherPort = await listenHttp((_req, res) => {
      res.writeHead(200);
      res.end("<html><title>Other</title></html>");
    });
    expect(await probePlexusServer(`http://127.0.0.1:${otherPort}`)).toBe(false);

    const closedPort = await getUnusedPort();
    expect(await probePlexusServer(`http://127.0.0.1:${closedPort}`)).toBe(false);
  });
});

describe("Plexus favicon identity", () => {
  it("keeps the favicon marker in sync with the dashboard favicon", () => {
    expect(PLEXUS_FAVICON).toContain(PLEXUS_FAVICON_MARKER);
  });

  it("recognizes a Plexus dashboard by its static favicon", async () => {
    const port = await listenHttp((req, res) => {
      if (req.url === "/favicon.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(PLEXUS_FAVICON);
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><title>Compiling…</title></html>");
    });
    expect(await probePlexusFavicon(`http://127.0.0.1:${port}`)).toBe(true);
  });

  it("does not treat another app's favicon as Plexus", async () => {
    const port = await listenHttp((_req, res) => {
      res.writeHead(200, { "content-type": "image/svg+xml" });
      res.end("<svg viewBox='0 0 24 24'><circle r='10'/></svg>");
    });
    expect(await probePlexusFavicon(`http://127.0.0.1:${port}`)).toBe(false);
  });
});

describe("inspectPort", () => {
  it("classifies a running Plexus dashboard as 'plexus'", async () => {
    const port = await listenHttp((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(PLEXUS_HTML);
    });
    expect(await inspectPort(port, { host: "127.0.0.1" })).toBe("plexus");
  });

  it("classifies another HTTP app on the port as 'occupied'", async () => {
    const port = await listenHttp((_req, res) => {
      res.writeHead(404);
      res.end("not found");
    });
    expect(await inspectPort(port, { host: "127.0.0.1" })).toBe("occupied");
  });

  it("classifies a hanging TCP listener as 'occupied'", async () => {
    const port = await listenRaw(() => undefined);
    expect(await inspectPort(port, { host: "127.0.0.1", timeoutMs: 80 })).toBe("occupied");
  });

  it("reuses a Plexus dev server even while its first page request is still compiling", async () => {
    const port = await listenHttp((req, res) => {
      if (req.url === "/favicon.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(PLEXUS_FAVICON);
        return;
      }
      // Simulate Next dev holding the first page request while it compiles.
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(PLEXUS_HTML);
      }, 400);
    });
    expect(await inspectPort(port, { host: "127.0.0.1", timeoutMs: 80 })).toBe("plexus");
  });

  it("classifies an unused port as 'free'", async () => {
    const port = await getUnusedPort();
    expect(await inspectPort(port, { host: "127.0.0.1", timeoutMs: 200 })).toBe("free");
  });
});

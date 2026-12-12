// The test stand-in for the desktop app's native LiveKit tunnel: a local
// listener that serves only paths under its token, strips the token and
// forwards the request (a WebSocket upgrade or a plain HTTP request such as
// LiveKit's /rtc/validate) to the server's own /livekit proxy, as the Rust
// tunnel does. The client reaches the media server only through the server.
import http from "node:http";
import https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import type { TestServer } from "./server";
import { loadUpstreamTLS } from "./upstreamGateway";

export interface LiveKitTunnel {
  readonly port: number;
  close(): Promise<void>;
}

export async function startLiveKitTunnel(
  testServer: TestServer,
  token: string,
): Promise<LiveKitTunnel> {
  const target = new URL(testServer.origin);
  const secure = target.protocol === "https:";
  const client = secure ? https : http;
  // Trust exactly the test server's own certificate, as the app's pin does.
  const tls = secure ? (await loadUpstreamTLS(testServer, "LiveKit tunnel")).upstreamTLS : {};
  const prefix = `/${token}/`;
  const sockets = new Set<Socket>();
  const forward = (req: http.IncomingMessage) => {
    const path = req.url?.startsWith(prefix) ? req.url.slice(prefix.length - 1) : null;
    if (path === null) return null;
    return client.request({
      host: target.hostname,
      port: target.port,
      method: req.method,
      path,
      headers: { ...req.headers, host: target.host },
      ...tls,
    });
  };
  // Node has already de-chunked a body it hands over, so a framing header is dropped and the
  // connection closed after the body instead.
  const framing = new Set(["transfer-encoding", "content-length", "connection"]);
  const head = (status: number, message: string, raw: string[], body: boolean) => {
    const lines = [`HTTP/1.1 ${status} ${message}`];
    for (let i = 0; i < raw.length; i += 2)
      if (!body || !framing.has(raw[i]!.toLowerCase())) lines.push(`${raw[i]}: ${raw[i + 1]}`);
    if (body) lines.push("Connection: close");
    return `${lines.join("\r\n")}\r\n\r\n`;
  };
  const server = http.createServer((req, res) => {
    const upstream = forward(req);
    if (!upstream) {
      res.writeHead(404).end();
      return;
    }
    upstream.on("response", (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket: Socket, early: Buffer) => {
    socket.on("error", () => socket.destroy());
    const upstream = forward(req);
    if (!upstream) {
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
      return;
    }
    socket.on("close", () => upstream.destroy());
    upstream.on("upgrade", (answer, upSocket: Socket, upEarly: Buffer) => {
      sockets.add(upSocket);
      upSocket.on("close", () => sockets.delete(upSocket));
      socket.write(head(101, "Switching Protocols", answer.rawHeaders, false));
      if (upEarly.length > 0) socket.write(upEarly);
      if (early.length > 0) upSocket.write(early);
      upSocket.pipe(socket).on("error", () => upSocket.destroy());
      socket.pipe(upSocket).on("error", () => socket.destroy());
      upSocket.on("close", () => socket.destroy());
      socket.on("close", () => upSocket.destroy());
    });
    upstream.on("response", (answer) => {
      socket.write(
        head(answer.statusCode ?? 502, answer.statusMessage ?? "", answer.rawHeaders, true),
      );
      answer.pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    upstream.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

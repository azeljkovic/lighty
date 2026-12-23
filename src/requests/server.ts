import { once } from "node:events";
import { createServer, Server, type RequestListener } from "node:http";
import type { Socket } from "node:net";
import { createClient } from "./client.js";
import type { Client } from "./types.js";

/** How long open requests may take to finish after the callback settles. */
const shutdownGraceMs = 500;
const idleCheckIntervalMs = 10;

/**
 * Runs `run` with a client connected to a local server and returns its awaited
 * result.
 *
 * A request listener or an idle `node:http` server is started on a free
 * loopback port and stopped once `run` settles, whether or not it succeeds.
 * Requests still open at that point get a short grace period before their
 * connections are destroyed, so consume or cancel streams inside `run`.
 *
 * A server that is already listening on a TCP port belongs to the caller and
 * is left running.
 */
export async function withServer<TValue>(
  handlerOrServer: RequestListener | Server,
  run: (client: Client) => TValue | Promise<TValue>,
): Promise<TValue> {
  const server = toHttpServer(handlerOrServer);

  if (server.listening) {
    return run(createClient({ baseUrl: getServerUrl(server) }));
  }

  // closeAllConnections() skips upgraded sockets, which would block close().
  const sockets = new Set<Socket>();
  const trackSocket = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  server.on("connection", trackSocket);

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    let value: TValue;
    try {
      value = await run(createClient({ baseUrl: getServerUrl(server) }));
    } catch (error) {
      // The callback's failure matters more than a failed cleanup.
      await stopServer(server, sockets).catch(() => {});
      throw error;
    }

    await stopServer(server, sockets);
    return value;
  } finally {
    server.off("connection", trackSocket);
  }
}

function toHttpServer(handlerOrServer: RequestListener | Server): Server {
  if (handlerOrServer instanceof Server) {
    return handlerOrServer;
  }

  if (typeof handlerOrServer === "function") {
    return createServer(handlerOrServer);
  }

  throw new TypeError(
    "withServer expects a request listener or a node:http Server. For any other server, start it yourself and pass its URL to createClient as baseUrl",
  );
}

function getServerUrl(server: Server): string {
  const address = server.address();

  if (address === null || typeof address === "string") {
    throw new TypeError(
      "withServer needs a server that listens on a TCP port, not on a pipe or Unix socket",
    );
  }

  if (address.address.includes("%")) {
    throw new TypeError(
      `withServer cannot connect to ${address.address}: URLs do not support IPv6 zones. Listen on a loopback address instead`,
    );
  }

  // Wildcard addresses accept connections but are not destinations.
  if (address.family === "IPv6") {
    const host = address.address === "::" ? "::1" : address.address;
    return `http://[${host}]:${address.port}`;
  }

  const host = address.address === "0.0.0.0" ? "127.0.0.1" : address.address;
  return `http://${host}:${address.port}`;
}

async function stopServer(
  server: Server,
  sockets: ReadonlySet<Socket>,
): Promise<void> {
  const destroySockets = () => {
    for (const socket of sockets) {
      socket.destroy();
    }
  };
  // close() drops idle connections only once. Keep-alive would hold the ones
  // that finish a request later open for seconds.
  const idleCheck = setInterval(
    () => server.closeIdleConnections(),
    idleCheckIntervalMs,
  );
  const deadline = setTimeout(destroySockets, shutdownGraceMs);

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        // The callback may have closed the server itself.
        if (error && !isNotRunningError(error)) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  } finally {
    clearInterval(idleCheck);
    clearTimeout(deadline);
    destroySockets();
  }
}

function isNotRunningError(error: Error): boolean {
  return "code" in error && error.code === "ERR_SERVER_NOT_RUNNING";
}

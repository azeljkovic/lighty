import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { getRequest, lightyAssert, withServer } from "../../dist/index.js";
import { sendJson } from "../helpers/server.js";

// These tests use raw Node servers, not withServer, for anything caller-owned.
const hangTimeout = { timeout: 10_000 };
const respond = (_req, res) => sendJson(res, 200, { ok: true });

async function originOf(client) {
  const { response } = await client.getRequest("/");
  return new URL(response.url).origin;
}

async function assertRefused(origin) {
  await assert.rejects(getRequest(origin), (error) => {
    assert.equal(error.cause?.code, "ECONNREFUSED");
    return true;
  });
}

async function listen(server, ...args) {
  server.listen(...args);
  await once(server, "listening");
}

async function close(server) {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

function findScopedAddress() {
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (addresses.some(({ address }) => address.startsWith("fe80:"))) {
      const { address } = addresses.find((entry) =>
        entry.address.startsWith("fe80:"),
      );
      return `${address.split("%")[0]}%${name}`;
    }
  }
}

describe("withServer", () => {
  it("serves a handler and returns the callback's value", async () => {
    const paths = [];
    const value = await withServer(
      (req, res) => {
        paths.push(req.url);
        respond(req, res);
      },
      async (client) => {
        const result = await client.getRequest("/health", {
          params: { verbose: true },
        });
        lightyAssert.responseIsOk(result);
        return result.data;
      },
    );

    assert.deepEqual(value, { ok: true });
    assert.deepEqual(paths, ["/health?verbose=true"]);
    assert.equal(await withServer(respond, () => "sync"), "sync");
  });

  it("releases the listener when the callback resolves", async () => {
    await assertRefused(await withServer(respond, originOf));
  });

  it("gives parallel calls independent ports", async () => {
    let arrivals = 0;
    let release;
    const allRunning = new Promise((resolve) => (release = resolve));

    const origins = await Promise.all(
      Array.from({ length: 5 }, (_, id) =>
        withServer(
          (_req, res) => sendJson(res, 200, { id }),
          async (client) => {
            if (++arrivals === 5) release();
            await allRunning;
            lightyAssert.bodyEquals(await client.getRequest("/"), { id });
            return originOf(client);
          },
        ),
      ),
    );

    assert.equal(new Set(origins).size, 5);
  });

  for (const [name, fail] of [
    ["rejects", () => Promise.reject(new Error("callback failed"))],
    [
      "throws synchronously",
      () => {
        throw new Error("callback failed");
      },
    ],
    [
      "fails an assertion",
      async (client) =>
        lightyAssert.responseIsNotFound(await client.getRequest("/")),
    ],
  ]) {
    it(`releases the listener when the callback ${name}`, async () => {
      const server = createServer(respond);
      let origin;
      let failure;

      await assert.rejects(
        withServer(server, (client) => {
          origin = `http://127.0.0.1:${server.address().port}`;
          try {
            const outcome = fail(client);
            return outcome.catch((error) => {
              failure = error;
              throw error;
            });
          } catch (error) {
            failure = error;
            throw error;
          }
        }),
        (error) => error === failure,
      );
      assert.equal(server.listening, false);
      await assertRefused(origin);
    });
  }

  it("starts and stops an idle server, which can be used again", async () => {
    const server = createServer(respond);
    const events = ["connection", "error", "listening", "close"];
    const countListeners = () =>
      events.map((event) => server.listenerCount(event));
    const before = countListeners();

    for (let run = 0; run < 2; run += 1) {
      const origin = await withServer(server, originOf);
      assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal(server.listening, false);
    }

    assert.deepEqual(countListeners(), before);
  });

  it("accepts a callback that closes the server itself", async () => {
    const server = createServer(respond);

    await withServer(server, async (client) => {
      lightyAssert.responseIsOk(await client.getRequest("/"));
      await close(server);
    });
    assert.equal(server.listening, false);
  });

  it("rejects promptly when the server cannot start", hangTimeout, async () => {
    const occupied = createServer(respond);
    await listen(occupied, 0, "127.0.0.1");

    class BusyServer extends Server {
      listen() {
        return super.listen(occupied.address().port, "127.0.0.1");
      }
    }
    const server = new BusyServer();
    let ran = false;

    try {
      await assert.rejects(
        withServer(server, () => {
          ran = true;
        }),
        { code: "EADDRINUSE" },
      );
      assert.equal(ran, false);
      assert.equal(server.listenerCount("connection"), 1);
    } finally {
      await close(occupied);
    }
  });

  describe("with a server that is already listening", () => {
    for (const [host, expectedHost] of [
      ["127.0.0.1", "127.0.0.1"],
      ["0.0.0.0", "127.0.0.1"],
      ["::1", "[::1]"],
      ["::", "[::1]"],
    ]) {
      it(`connects to ${host} and leaves it running`, async (t) => {
        const server = createServer(respond);
        try {
          await listen(server, 0, host);
        } catch (error) {
          if (["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(error.code)) {
            t.skip("IPv6 is not available");
            return;
          }
          throw error;
        }

        try {
          const origin = await withServer(server, originOf);
          assert.equal(
            origin,
            `http://${expectedHost}:${server.address().port}`,
          );

          const failure = new Error("callback failed");
          await assert.rejects(
            withServer(server, () => Promise.reject(failure)),
            (error) => error === failure,
          );

          assert.equal(server.listening, true);
          lightyAssert.responseIsOk(await getRequest(origin));
        } finally {
          await close(server);
        }
      });
    }

    it("rejects a Unix socket", async (t) => {
      if (process.platform === "win32") {
        t.skip("uses a Unix socket path");
        return;
      }
      const directory = await mkdtemp(join(tmpdir(), "lighty-"));
      const server = createServer(respond);

      try {
        await listen(server, join(directory, "s"));
        await assert.rejects(
          withServer(server, () => assert.fail("must not run")),
          { name: "TypeError", message: /TCP port/ },
        );
        assert.equal(server.listening, true);
      } finally {
        await close(server);
        await rm(directory, { recursive: true, force: true });
      }
    });

    it("rejects an address that needs an IPv6 zone", async (t) => {
      const host = findScopedAddress();
      if (!host) {
        t.skip("no link-local address");
        return;
      }
      const server = createServer(respond);
      await listen(server, 0, host);

      try {
        if (!server.address().address.includes("%")) {
          t.skip("Node does not report the zone here");
          return;
        }
        await assert.rejects(
          withServer(server, () => assert.fail("must not run")),
          { name: "TypeError", message: /zone/ },
        );
      } finally {
        await close(server);
      }
    });
  });

  it("rejects anything but a handler or an HTTP server", async () => {
    for (const target of [
      undefined,
      null,
      {},
      "http://127.0.0.1",
      createHttpsServer(),
    ]) {
      await assert.rejects(
        withServer(target, () => assert.fail("must not run")),
        { name: "TypeError", message: /request listener or a node:http/ },
      );
    }
  });

  describe("shutdown", () => {
    it("lets a request that is still in flight finish", async () => {
      let pending;
      await withServer(
        async (req, res) => {
          await delay(50);
          respond(req, res);
        },
        async (client) => {
          pending = client.getRequest("/");
          await delay(20);
        },
      );
      lightyAssert.responseIsOk(await pending);
    });

    it("cuts off a request that never finishes", hangTimeout, async () => {
      let pending;
      await withServer(
        () => {},
        async (client) => {
          pending = assert.rejects(client.getRequest("/"));
          await delay(20);
        },
      );
      await pending;
    });

    it("cuts off an unconsumed stream", hangTimeout, async () => {
      const stream = await withServer(
        (_req, res) => {
          res.write("first");
        },
        async (client) =>
          (await client.getRequest("/", { responseType: "stream" })).data,
      );
      await assert.rejects(async () => {
        for await (const chunk of stream) assert.ok(chunk);
      });
    });

    it("cuts off an upgraded connection", hangTimeout, async () => {
      const server = createServer();
      server.on("upgrade", (_req, socket) => {
        socket.on("error", () => {});
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n",
        );
      });

      const socket = await withServer(server, async () => {
        const client = connect(server.address().port, "127.0.0.1");
        client.on("error", () => {});
        client.write(
          "GET / HTTP/1.1\r\nHost: test\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n",
        );
        await once(client, "data");
        return client;
      });
      socket.resume();
      if (!socket.closed) await once(socket, "close");
      assert.equal(server.listening, false);
    });

    it("keeps the callback's failure when cleanup also fails", async () => {
      const cleanupError = new Error("cleanup failed");
      const callbackError = new Error("callback failed");

      for (const [run, expected] of [
        [() => Promise.reject(callbackError), callbackError],
        [() => "value", cleanupError],
      ]) {
        const server = createServer(respond);
        const closeServer = server.close.bind(server);
        server.close = () => {
          closeServer();
          throw cleanupError;
        };
        await assert.rejects(
          withServer(server, run),
          (error) => error === expected,
        );
      }
    });
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  lightyAssert,
  ResponseParserError,
  withServer,
} from "../../dist/index.js";
import { sendJson } from "../helpers/server.js";

describe("eventually over HTTP", () => {
  it("polls until the third read succeeds", async () => {
    let reads = 0;

    const job = await withServer(
      (_req, res) => {
        reads += 1;
        sendJson(res, 200, { state: reads < 3 ? "running" : "done" });
      },
      (client) =>
        lightyAssert.eventually(
          async (signal) => {
            const result = await client.getRequest("/jobs/42", { signal });
            lightyAssert.bodyContains(result, { state: "done" });
            return result;
          },
          { timeoutMs: 5_000, intervalMs: 5 },
        ),
    );

    assert.deepEqual(job.data, { state: "done" });
    assert.equal(reads, 3);
  });

  it("aborts a request that is still open at the deadline", async () => {
    let reads = 0;
    let closed;
    const connectionClosed = new Promise((resolve) => {
      closed = resolve;
    });

    await withServer(
      (_req, res) => {
        reads += 1;
        if (reads === 1) {
          sendJson(res, 200, { state: "running" });
        } else {
          res.on("close", closed);
        }
      },
      async (client) => {
        await assert.rejects(
          lightyAssert.eventually(
            async (signal) => {
              const result = await client.getRequest("/jobs/42", { signal });
              lightyAssert.bodyContains(result, { state: "done" });
            },
            { timeoutMs: 300, intervalMs: 5 },
          ),
          (error) => {
            assert.ok(error instanceof assert.AssertionError);
            assert.match(
              error.message,
              /made 2 attempts in \d+ ms, the last still running/,
            );
            assert.match(
              error.cause.message,
              /^GET http:\/\/127\.0\.0\.1:\d+\/jobs\/42 → 200 · bodyContains/,
            );
            return true;
          },
        );
        await connectionClosed;
      },
    );

    assert.equal(reads, 2);
  });

  it("does not retry transport, timeout or parser errors", async () => {
    let reads = 0;

    await withServer(
      (req, res) => {
        reads += 1;
        if (req.url === "/reset") {
          req.socket.destroy();
        } else if (req.url === "/json") {
          sendJson(res, 200, {});
        }
      },
      async (client) => {
        const poll = (url, config) =>
          lightyAssert.eventually(
            (signal) => client.getRequest(url, { ...config, signal }),
            { timeoutMs: 5_000, intervalMs: 5 },
          );

        await assert.rejects(poll("/reset"), TypeError);
        assert.equal(reads, 1);

        await assert.rejects(poll("/slow", { timeoutMs: 20 }), {
          name: "TimeoutError",
        });
        assert.equal(reads, 2);

        await assert.rejects(
          poll("/json", { responseParser: () => assert.fail("invalid") }),
          ResponseParserError,
        );
        assert.equal(reads, 3);
      },
    );
  });
});

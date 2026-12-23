import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { getRequest, lightyAssert } from "../../dist/index.js";
import { sendJson, withLocalHttpServer } from "../helpers/server.js";

const DELAY_MS = 50;
// Timers can fire slightly early relative to the monotonic clock.
const MIN_MS = DELAY_MS - 5;
// Far above any real duration here, so a slow CI machine cannot fail it.
const GENEROUS_LIMIT_MS = 60_000;

describe("request duration over HTTP", () => {
  it("covers a delayed response", async () => {
    await withLocalHttpServer(
      async (_req, res) => {
        await delay(DELAY_MS);
        sendJson(res, 404, { code: "not_found" });
      },
      async (baseUrl) => {
        const result = await getRequest(`${baseUrl}/slow`);

        assert.ok(Number.isFinite(result.durationMs));
        assert.ok(result.durationMs >= MIN_MS, String(result.durationMs));
        lightyAssert.responseTimeIsBelow(result, GENEROUS_LIMIT_MS);
        assert.throws(() => lightyAssert.responseTimeIsBelow(result, 1), {
          message:
            /^GET http:\/\/127\.0\.0\.1:\d+\/slow → 404 · responseTimeIsBelow\nResponse took [\d.]+ ms; expected less than 1 ms$/,
        });
      },
    );
  });

  it("covers a delayed body", async () => {
    await withLocalHttpServer(
      async (_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("first,");
        await delay(DELAY_MS);
        res.end("last");
      },
      async (baseUrl) => {
        const result = await getRequest(baseUrl);

        assert.equal(result.data, "first,last");
        assert.ok(result.durationMs >= MIN_MS, String(result.durationMs));
      },
    );
  });

  it("covers followed redirects", async () => {
    await withLocalHttpServer(
      async (req, res) => {
        if (req.url === "/start") {
          await delay(DELAY_MS);
          res.writeHead(302, { location: "/end" }).end();
          return;
        }
        sendJson(res, 200, { ok: true });
      },
      async (baseUrl) => {
        const result = await getRequest(`${baseUrl}/start`);

        lightyAssert.responseWasRedirectedTo(result, "/end");
        assert.ok(result.durationMs >= MIN_MS, String(result.durationMs));
      },
    );
  });

  it("does not wait for or consume a stream", async () => {
    // The body only ends once the result is back, so waiting would hang.
    const returned = Promise.withResolvers();

    await withLocalHttpServer(
      async (_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("first,");
        await returned.promise;
        res.end("last");
      },
      async (baseUrl) => {
        const result = await getRequest(baseUrl, {
          responseType: "stream",
          timeoutMs: 5_000,
        }).finally(returned.resolve);

        lightyAssert.responseTimeIsBelow(result, GENEROUS_LIMIT_MS);
        assert.equal(result.response.bodyUsed, false);
        assert.equal(await result.response.text(), "first,last");
      },
    );
  });
});

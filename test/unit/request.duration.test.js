import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { customRequest, HttpRequestError } from "../../dist/index.js";
import { jsonResponse } from "../helpers/responses.js";

const FETCH_MS = 100;
const BODY_MS = 20.5;
const EXCLUDED_MS = 10_000;

/** Replaces the monotonic clock with one that only moves when told to. */
function fakeClock(t) {
  let now = 5_000;
  t.mock.method(performance, "now", () => now);

  return {
    advance(ms) {
      now += ms;
    },
  };
}

/** Mocks a fetch that takes `FETCH_MS`, with a body that takes `BODY_MS` to read. */
function mockTimedFetch(t, clock, init) {
  t.mock.method(globalThis, "fetch", async () => {
    clock.advance(FETCH_MS);
    const response = jsonResponse({ id: 1 }, init);

    for (const method of ["text", "arrayBuffer", "blob"]) {
      const read = response[method].bind(response);
      response[method] = async () => {
        clock.advance(BODY_MS);
        return read();
      };
    }

    return response;
  });
}

describe("request duration", () => {
  it("measures fetch and the body read", async (t) => {
    const clock = fakeClock(t);
    mockTimedFetch(t, clock);

    for (const responseType of [
      undefined,
      "json",
      "text",
      "arrayBuffer",
      "blob",
    ]) {
      const result = await customRequest({
        method: "GET",
        url: "https://example.test/users/1",
        responseType,
      });

      assert.equal(result.durationMs, FETCH_MS + BODY_MS, responseType);
    }
  });

  it("stops at response availability when the body is not read", async (t) => {
    const clock = fakeClock(t);
    mockTimedFetch(t, clock);

    for (const responseType of ["stream", "none"]) {
      const result = await customRequest({
        method: "GET",
        url: "https://example.test/users/1",
        responseType,
      });

      assert.equal(result.durationMs, FETCH_MS, responseType);
      assert.equal(result.response.bodyUsed, false, responseType);
    }
  });

  it("excludes request setup, logging and the response parser", async (t) => {
    const clock = fakeClock(t);
    mockTimedFetch(t, clock);
    const slow = async () => clock.advance(EXCLUDED_MS);

    const result = await customRequest({
      method: "POST",
      url: "https://example.test/users",
      body: {
        toJSON() {
          clock.advance(EXCLUDED_MS);
          return { name: "Ada" };
        },
      },
      responseParser: async (body) => {
        await slow();
        return body;
      },
      logger: {
        level: "verbose",
        requestStart: slow,
        response: slow,
        requestEnd: slow,
      },
    });

    assert.equal(result.durationMs, FETCH_MS + BODY_MS);
  });

  it("is set on returned non-2xx results", async (t) => {
    const clock = fakeClock(t);
    mockTimedFetch(t, clock, { status: 503 });
    const config = { method: "GET", url: "https://example.test/users/1" };

    const result = await customRequest(config);

    assert.equal(result.ok, false);
    assert.equal(result.durationMs, FETCH_MS + BODY_MS);
    await assert.rejects(
      customRequest({ ...config, throwOnHttpError: true }),
      HttpRequestError,
    );
  });
});

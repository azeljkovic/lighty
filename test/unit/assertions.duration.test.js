import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lightyAssert } from "../../dist/index.js";
import { makeResponse, makeResult } from "../helpers/responses.js";

function timedResult(durationMs, status = 200) {
  return { ...makeResult(status, { id: 1 }), durationMs };
}

describe("responseTimeIsBelow", () => {
  it("passes below the limit, whatever the status", () => {
    lightyAssert.responseTimeIsBelow(timedResult(0), 500);
    lightyAssert.responseTimeIsBelow(timedResult(499), 500);
    lightyAssert.responseTimeIsBelow(timedResult(0.2), 0.5);
    lightyAssert.responseTimeIsBelow(timedResult(20, 503), 500);
  });

  it("fails at and above the limit", () => {
    for (const durationMs of [500, 500.1, 812]) {
      assert.throws(
        () => lightyAssert.responseTimeIsBelow(timedResult(durationMs), 500),
        {
          name: "AssertionError",
          message: `status 200 · responseTimeIsBelow\nResponse took ${durationMs} ms; expected less than 500 ms`,
          actual: durationMs,
          expected: 500,
          operator: "<",
        },
      );
    }
  });

  it("compares before rounding", () => {
    lightyAssert.responseTimeIsBelow(timedResult(499.99999), 500);
    assert.throws(
      () => lightyAssert.responseTimeIsBelow(timedResult(500.00001), 500),
      { message: /Response took 500 ms; expected less than 500 ms$/ },
    );
    assert.throws(
      () => lightyAssert.responseTimeIsBelow(timedResult(812.3847561), 500),
      { message: /Response took 812\.385 ms;/, actual: 812.3847561 },
    );
  });

  it("reports the request and points the stack at the caller", () => {
    const result = {
      ...timedResult(812, 503),
      request: { method: "GET", url: "https://example.test/users?token=abc" },
    };

    assert.throws(
      () => lightyAssert.responseTimeIsBelow(result, 500),
      (error) => {
        assert.match(
          error.message,
          /^GET https:\/\/example\.test\/users\?token=%5BREDACTED%5D → 503 · responseTimeIsBelow\n/,
        );
        assert.match(
          error.stack.split("\n").find((line) => /^\s+at /.test(line)),
          /assertions\.duration\.test\.js/,
        );
        return true;
      },
    );
  });

  it("explains missing timing", () => {
    for (const target of [makeResult(200), makeResponse(200)]) {
      assert.throws(() => lightyAssert.responseTimeIsBelow(target, 500), {
        name: "AssertionError",
        message:
          /Response time is unknown because durationMs is missing; pass the complete result returned by a lighty request/,
      });
    }
  });

  it("rejects invalid measurements", () => {
    for (const durationMs of [NaN, Infinity, -1, "20", null]) {
      assert.throws(
        () => lightyAssert.responseTimeIsBelow(timedResult(durationMs), 500),
        {
          name: "AssertionError",
          message: /durationMs must be a finite, nonnegative number; received /,
        },
      );
    }
  });

  it("rejects invalid limits before checking the result", () => {
    for (const limitMs of [0, -1, NaN, Infinity, "500", undefined]) {
      assert.throws(
        () => lightyAssert.responseTimeIsBelow(timedResult(1), limitMs),
        {
          name: "TypeError",
          message: "limitMs must be a finite, positive number",
        },
      );
    }
  });

  it("rejects targets that are not responses", () => {
    assert.throws(
      () => lightyAssert.responseTimeIsBelow({ durationMs: 1 }, 500),
      {
        name: "AssertionError",
        message: /Expected response assertion target/,
      },
    );
  });
});

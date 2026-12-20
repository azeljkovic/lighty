import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lightyAssert } from "../../dist/index.js";
import { makeResponse, makeResult } from "../helpers/responses.js";

function captureFailure(run) {
  try {
    run();
  } catch (error) {
    assert.equal(error.name, "AssertionError");
    return error;
  }

  assert.fail("Expected the assertion to fail");
}

function firstStackFrame(error) {
  return error.stack.split("\n").find((line) => /^\s+at /.test(line)) ?? "";
}

function withRequest(result, method, url) {
  return { ...result, request: { method, url } };
}

/** Everything a reporter may print for an assertion error. */
function printable(error) {
  return [
    error.message,
    JSON.stringify(error.actual ?? null),
    JSON.stringify(error.expected ?? null),
  ].join("\n");
}

describe("failure diagnostics", () => {
  it("identifies the request and the first mismatched field", () => {
    const result = withRequest(
      makeResult(200, { profile: { role: "viewer", name: "Ada" } }),
      "GET",
      "https://api.example.test/users/42",
    );

    const error = captureFailure(() =>
      lightyAssert.bodyContains(result, { profile: { role: "admin" } }),
    );

    assert.equal(
      error.message,
      [
        "GET https://api.example.test/users/42 → 200 · bodyContains",
        "Response body did not contain the expected partial body",
        `$.profile.role expected 'admin', received 'viewer'`,
      ].join("\n"),
    );
    assert.equal(error.operator, "==");
  });

  it("distinguishes missing keys from unequal values", () => {
    const body = { profile: { name: "Ada" } };

    assert.match(
      captureFailure(() =>
        lightyAssert.bodyContains(body, { profile: { role: "admin" } }),
      ).message,
      /^bodyContains\n.*\n\$\.profile\.role is missing; expected 'admin'$/,
    );
    assert.match(
      captureFailure(() =>
        lightyAssert.bodyContains(body, { profile: { name: "Grace" } }),
      ).message,
      /\$\.profile\.name expected 'Grace', received 'Ada'$/,
    );
    assert.match(
      captureFailure(() =>
        lightyAssert.bodyContains(
          { profile: { name: undefined } },
          {
            profile: { name: "Ada" },
          },
        ),
      ).message,
      /\$\.profile\.name expected 'Ada', received undefined$/,
    );
  });

  it("keeps partial array index semantics in mismatch paths", () => {
    const body = { items: [{ id: 1 }, { id: 2, tags: ["a"] }] };

    lightyAssert.bodyContains(body, { items: [{ id: 1 }] });

    assert.match(
      captureFailure(() =>
        lightyAssert.bodyContains(body, {
          items: [{ id: 1 }, { id: 2, tags: ["b"] }],
        }),
      ).message,
      /\$\.items\[1\]\.tags\[0\] expected 'b', received 'a'$/,
    );
    assert.match(
      captureFailure(() =>
        lightyAssert.bodyContains(body, { items: [{}, {}, {}] }),
      ).message,
      /\$\.items expected an array of at least 3 items, received 2 items$/,
    );
    assert.match(
      captureFailure(() =>
        lightyAssert.bodyContains({ items: "none" }, { items: [{ id: 1 }] }),
      ).message,
      /\$\.items expected \[ \{ id: 1 \} \], received 'none'$/,
    );
  });

  it("reports the first difference for exact body equality", () => {
    const body = { id: 1, tags: ["a", "b"], extra: true };

    const unequal = captureFailure(() =>
      lightyAssert.bodyEquals(body, { id: 2, tags: ["a", "b"], extra: true }),
    );
    assert.match(unequal.message, /\n\$\.id expected 2, received 1/);
    assert.equal(unequal.operator, "deepStrictEqual");
    assert.equal(unequal.actual, 1);
    assert.equal(unequal.expected, 2);

    assert.match(
      captureFailure(() =>
        lightyAssert.bodyEquals(body, { id: 1, tags: ["a"], extra: true }),
      ).message,
      /\n\$\.tags expected an array of 1 items, received 2 items/,
    );
    assert.match(
      captureFailure(() =>
        lightyAssert.bodyEquals(body, { id: 1, tags: ["a", "b"] }),
      ).message,
      /\n\$\.extra was not expected; received true/,
    );
    assert.match(
      captureFailure(() =>
        lightyAssert.bodyEquals(body, {
          id: 1,
          tags: ["a", "b"],
          extra: true,
          missing: null,
        }),
      ).message,
      /\n\$\.missing is missing; expected null/,
    );
  });

  it("quotes path segments that are not identifiers", () => {
    assert.match(
      captureFailure(() =>
        lightyAssert.bodyContains(
          { "content-type": { "a b": 1 } },
          { "content-type": { "a b": 2 } },
        ),
      ).message,
      /\$\["content-type"\]\["a b"\] expected 2, received 1/,
    );
  });

  it("supports raw bodies and plain responses without invented metadata", () => {
    assert.match(
      captureFailure(() => lightyAssert.bodyEquals({ id: 1 }, { id: 2 }))
        .message,
      /^bodyEquals\nResponse body did not match/,
    );
    assert.match(
      captureFailure(() => lightyAssert.statusCodeIs(makeResponse(500), 200))
        .message,
      /^status 500 · statusCodeIs\n/,
    );
    assert.match(
      captureFailure(() => lightyAssert.responseIsNotFound(makeResult(200)))
        .message,
      /^status 200 · responseIsNotFound\nResponse status 200 does not match the expected status code 404(\n|$)/,
    );
  });

  it("redacts URL credentials, sensitive query parameters and fragments", () => {
    const response = {
      status: 500,
      statusText: "",
      url: "https://user:pa55@api.example.test/users?access_token=abc123&page=2#frag",
      headers: new Headers(),
    };

    const error = captureFailure(() =>
      lightyAssert.statusCodeIs(response, 200),
    );

    assert.match(
      error.message,
      /^https:\/\/api\.example\.test\/users\?access_token=%5BREDACTED%5D&page=2 → 500 · statusCodeIs/,
    );
    for (const secret of ["pa55", "abc123", "frag", "user:"]) {
      assert.ok(!printable(error).includes(secret), secret);
    }
  });

  it("redacts sensitive fields in actual and expected values, including nested previews", () => {
    const result = makeResult(200, {
      user: { name: "Ada", password: "hunter2" },
      session: { id: "session-secret" },
      apiToken: "token-secret",
    });

    const failures = [
      () =>
        lightyAssert.bodyContains(result, {
          user: { name: "Grace", password: "expected-pass" },
        }),
      () => lightyAssert.bodyContains(result, { session: { id: "other" } }),
      () => lightyAssert.bodyEquals(result, { apiToken: "expected-token" }),
      () => lightyAssert.bodyHasProperty(result, "apiToken", "expected-token"),
      () => lightyAssert.bodyPathEquals(result, "session.id", "x"),
      () => lightyAssert.bodyPathEquals(result, "user.password", "x"),
      () => lightyAssert.bodyMatches(result, () => false),
      () => lightyAssert.bodyHasProperty(result, "missing"),
      () =>
        lightyAssert.bodyMatches(result, () => {
          throw new Error("boom");
        }),
    ];

    for (const run of failures) {
      const error = captureFailure(run);
      const output = printable(error);

      for (const secret of [
        "hunter2",
        "session-secret",
        "token-secret",
        "expected-pass",
        "expected-token",
      ]) {
        assert.ok(!output.includes(secret), `${secret} leaked in ${output}`);
      }
    }

    assert.match(
      captureFailure(failures[4]).message,
      /path "session\.id" did not match the expected value; expected '\[REDACTED\]', received '\[REDACTED\]'/,
    );
  });

  it("redacts sensitive header values but keeps header names", () => {
    const result = makeResult(200, undefined, {
      "set-cookie": "sid=cookie-secret",
      authorization: "Bearer bearer-secret",
    });

    const failures = [
      () => lightyAssert.headerIs(result, "set-cookie", "sid=expected-secret"),
      () => lightyAssert.headerIncludes(result, "authorization", "nope"),
      () => lightyAssert.headerMatches(result, "set-cookie", /^x/),
      () => lightyAssert.headerSatisfies(result, "authorization", () => false),
    ];

    for (const run of failures) {
      const output = printable(captureFailure(run));

      assert.ok(!output.includes("cookie-secret"), output);
      assert.ok(!output.includes("bearer-secret"), output);
      assert.ok(!output.includes("expected-secret"), output);
    }

    assert.match(
      captureFailure(failures[0]).message,
      /Response header "set-cookie" did not match the expected value; expected '\[REDACTED\]', received '\[REDACTED\]'; available headers: 'authorization', 'set-cookie'/,
    );
  });

  it("applies custom redaction rules captured from the request logger", async (t) => {
    t.mock.method(
      globalThis,
      "fetch",
      async () =>
        new Response(JSON.stringify({ ssn: "123-45-6789", name: "Ada" }), {
          headers: { "content-type": "application/json" },
        }),
    );

    const { customRequest } = await import("../../dist/index.js");

    for (const logger of [
      { level: "off", redactKeys: ["ssn"] },
      {
        level: "basic",
        shouldRedact: ({ key }) => key === "ssn",
        requestStart() {},
        requestEnd() {},
      },
      {
        level: "verbose",
        redactKeys: ["ssn"],
        requestStart() {},
        response() {},
        requestEnd() {},
      },
    ]) {
      const result = await customRequest({
        method: "GET",
        url: "https://example.test/people/1?ssn=123-45-6789",
        logger,
      });

      assert.deepEqual(result.request, {
        method: "GET",
        url: "https://example.test/people/1?ssn=%5BREDACTED%5D",
      });

      for (const run of [
        () => lightyAssert.bodyContains(result, { ssn: "000-00-0000" }),
        () => lightyAssert.bodyMatches(result, () => false),
        () => lightyAssert.bodyContains(result.data, { ssn: "000" }),
      ]) {
        const output = printable(captureFailure(run));
        assert.ok(!output.includes("123-45-6789"), output);
        assert.ok(!output.includes("000-00-0000"), output);
      }
    }
  });

  it("bounds output for large and cyclic values", () => {
    const cyclic = { name: "loop", items: [] };
    cyclic.self = cyclic;
    for (let index = 0; index < 5_000; index += 1) {
      cyclic.items.push({ index, payload: "x".repeat(200) });
    }
    let deep = cyclic;
    for (let depth = 0; depth < 50; depth += 1) {
      deep.next = { depth };
      deep = deep.next;
    }

    for (const run of [
      () => lightyAssert.bodyMatches(cyclic, () => false),
      () => lightyAssert.bodyContains(cyclic, { name: "other" }),
      () => lightyAssert.bodyEquals(cyclic, { name: "loop" }),
      () => lightyAssert.bodyTextContains("y".repeat(100_000), "z"),
    ]) {
      const error = captureFailure(run);
      assert.ok(error.message.length < 5_000, `${error.message.length}`);
      assert.ok(printable(error).length < 20_000);
    }

    const small = { name: "loop" };
    small.self = small;
    assert.match(
      captureFailure(() => lightyAssert.bodyMatches(small, () => false))
        .message,
      /received <ref \*1> \{ name: 'loop', self: '\[Circular\]' \}|received \{ name: 'loop', self: '\[Circular\]' \}/,
    );
  });

  it("summarizes binary and stream bodies without reading them", () => {
    let pulled = false;
    const stream = new ReadableStream({
      pull() {
        pulled = true;
      },
    });

    assert.match(
      captureFailure(() => lightyAssert.bodyIsNoContent(stream)).message,
      /received '\[ReadableStream\]'/,
    );
    assert.equal(pulled, false);
    assert.equal(stream.locked, false);

    assert.match(
      captureFailure(() =>
        lightyAssert.bodyIsPng(
          makeResult(200, new ArrayBuffer(16), { "content-type": "image/png" }),
        ),
      ).message,
      /received '\[ArrayBuffer 16 bytes\]'/,
    );
  });

  it("points the stack at the caller and keeps predicate causes", () => {
    const cause = new Error("predicate failure");
    const error = captureFailure(() =>
      lightyAssert.bodyMatches({ id: 1 }, () => {
        throw cause;
      }),
    );

    assert.equal(error.cause, cause);
    assert.equal(error.operator, "bodyMatches predicate");
    assert.ok(!Object.keys(error).includes("cause"));
    assert.match(firstStackFrame(error), /assertions\.diagnostics\.test\.js/);

    const statusError = captureFailure(() =>
      lightyAssert.responseIsNotFound(makeResult(200)),
    );
    assert.match(
      firstStackFrame(statusError),
      /assertions\.diagnostics\.test\.js/,
    );
  });

  it("does not format anything for passing assertions", () => {
    let reads = 0;
    const body = {
      get expensive() {
        reads += 1;
        return "value";
      },
    };

    lightyAssert.bodyMatches(body, () => true);
    lightyAssert.bodyHasProperty(body, "expensive");

    assert.equal(reads, 0);
  });
});

describe("headerIsAbsent", () => {
  it("passes when the header is missing", () => {
    lightyAssert.headerIsAbsent(makeResult(200), "x-debug");
    lightyAssert.headerIsAbsent(makeResponse(200), "x-debug");
  });

  it("matches header names case-insensitively", () => {
    const result = makeResult(200, undefined, { "X-Debug": "1" });

    assert.throws(() => lightyAssert.headerIsAbsent(result, "x-debug"), {
      name: "AssertionError",
    });
    assert.throws(() => lightyAssert.headerIsAbsent(result, "X-DEBUG"), {
      name: "AssertionError",
    });
  });

  it("treats an empty header as present", () => {
    assert.throws(
      () =>
        lightyAssert.headerIsAbsent(
          makeResult(200, undefined, { "x-empty": "" }),
          "x-empty",
        ),
      /Expected response header 'x-empty' to be absent/,
    );
  });

  it("names the header without printing its value", () => {
    const error = captureFailure(() =>
      lightyAssert.headerIsAbsent(
        makeResult(200, undefined, { "x-internal": "very-secret-value" }),
        "x-internal",
      ),
    );

    assert.match(
      error.message,
      /^status 200 · headerIsAbsent\nExpected response header 'x-internal' to be absent; it was present \(value not shown\)$/,
    );
    assert.ok(!printable(error).includes("very-secret-value"));
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setImmediate } from "node:timers";
import { bodyMatchesSchema, customRequest } from "../../dist/index.js";
import { makeResult } from "../helpers/responses.js";

/** A schema double that records its calls and rejects with the given error. */
function failingSchema(error) {
  return {
    parse() {
      throw error;
    },
  };
}

class SchemaError extends Error {
  name = "SchemaError";

  constructor(issues, message = "schema-message") {
    super(message);
    this.issues = issues;
  }
}

async function failureOf(target, schema) {
  try {
    await bodyMatchesSchema(target, schema);
  } catch (error) {
    assert.ok(error instanceof assert.AssertionError);
    return error;
  }
  return assert.fail("expected an assertion failure");
}

/** Everything a reporter may print for an assertion error, except its cause. */
function printable(error) {
  return [
    error.message,
    error.stack,
    JSON.stringify(error.actual ?? null),
    JSON.stringify(error.expected ?? null),
  ].join("\n");
}

describe("bodyMatchesSchema", () => {
  it("returns the transformed body and leaves the result unchanged", async () => {
    const data = { id: "7", createdAt: "2026-01-02T00:00:00.000Z" };
    const result = makeResult(200, data);
    const calls = [];
    const schema = {
      offset: 1,
      parse(...args) {
        calls.push(args);
        return {
          id: Number(args[0].id) + this.offset,
          createdAt: new Date(args[0].createdAt),
        };
      },
    };

    assert.deepEqual(await bodyMatchesSchema(result, schema), {
      id: 8,
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].length, 1);
    assert.equal(calls[0][0], data);
    assert.equal(result.data, data);
    assert.deepEqual(data, { id: "7", createdAt: "2026-01-02T00:00:00.000Z" });
  });

  it("accepts raw bodies, empty bodies and asynchronous schemas", async () => {
    const identity = { parse: async (body) => body };

    assert.deepEqual(await bodyMatchesSchema([1, 2], identity), [1, 2]);
    assert.equal(await bodyMatchesSchema(null, identity), null);
    assert.equal(
      await bodyMatchesSchema(makeResult(204, undefined), identity),
      undefined,
    );
  });

  it("reports the first issue path and keeps the validator error as cause", async () => {
    const cause = new SchemaError([
      { path: ["users", 1, "role"], message: "issue-message" },
      { path: ["users", 2, "role"], message: "issue-message" },
    ]);
    const result = {
      ...makeResult(200, {
        users: [{ role: "admin" }, { role: "viewer" }, { role: "other" }],
      }),
      request: { method: "GET", url: "https://api.example.test/users" },
    };
    const error = await failureOf(result, failingSchema(cause));

    assert.equal(
      error.message,
      [
        "GET https://api.example.test/users → 200 · bodyMatchesSchema",
        "Response body did not match the schema: SchemaError with 2 issues (see error.cause)",
        "First issue at $.users[1].role; received 'viewer'",
      ].join("\n"),
    );
    assert.equal(error.cause, cause);
    assert.equal(error.actual, "viewer");
    assert.equal(error.operator, "bodyMatchesSchema");
    assert.equal(Object.keys(error).includes("cause"), false);
  });

  it("wraps rejected promises and keeps the stack at the caller", async () => {
    const cause = new SchemaError([{ path: ["id"] }]);

    for (const parse of [
      () => Promise.reject(cause),
      async () => {
        await new Promise((resolve) => setImmediate(resolve));
        throw cause;
      },
      () => {
        throw cause;
      },
    ]) {
      const error = await failureOf({ id: "x" }, { parse });

      assert.equal(error.cause, cause);
      assert.match(error.message, /SchemaError with 1 issue \(/);
      assert.match(error.stack.split("\n    at ")[1], /assertions\.schema/);
    }
  });

  it("reads path segments given as objects with a key", async () => {
    const error = await failureOf(
      { items: [{ "a b": 1 }] },
      failingSchema(
        new SchemaError([
          { path: [{ key: "items" }, { key: 0 }, { key: "a b" }] },
        ]),
      ),
    );

    assert.match(error.message, /First issue at \$\.items\[0\]\["a b"\]; /);
  });

  it("says when the issue path is not in the body", async () => {
    for (const body of [{ profile: {} }, { profile: null }, {}, "text", null]) {
      const error = await failureOf(
        body,
        failingSchema(new SchemaError([{ path: ["profile", "toString"] }])),
      );

      assert.match(
        error.message,
        /First issue at \$\.profile\.toString, which is not in the response body$/,
      );
    }
  });

  it("does not depend on the validator's error shape", async () => {
    const thrown = [
      [new TypeError("thrown-message"), /schema: TypeError \(see/],
      ["thrown-message", /schema: string value thrown \(see/],
      [undefined, /schema: undefined value thrown \(see/],
      [null, /schema: null value thrown \(see/],
      [{ issues: "thrown-message" }, /schema: object value thrown \(see/],
      [new SchemaError([]), /schema: SchemaError \(see/],
      [new SchemaError([null]), /schema: SchemaError with 1 issue \(see/],
      [new SchemaError([{ path: "id" }]), /SchemaError with 1 issue \(see/],
      [new SchemaError([{ path: [] }]), /SchemaError with 1 issue \(see/],
      [new SchemaError([{ path: [{}] }]), /SchemaError with 1 issue \(see/],
    ];

    for (const [cause, expected] of thrown) {
      const error = await failureOf({ id: "body-value" }, failingSchema(cause));

      assert.match(error.message, expected);
      assert.equal(error.cause, cause);
      assert.equal(error.message.split("\n").length, 2);
      assert.doesNotMatch(printable(error), /thrown-message|body-value/);
    }
  });

  it("never prints validator messages or unredacted values", async (t) => {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ user: { ssn: "secret-1", password: "secret-2" } }),
    );
    const result = await customRequest({
      method: "GET",
      url: "https://example.test/people/1",
      logger: { level: "off", redactKeys: ["ssn"] },
    });

    for (const path of [["user"], ["user", "ssn"], ["user", "password"]]) {
      for (const target of [result, result.data]) {
        const error = await failureOf(
          target,
          failingSchema(
            new SchemaError([{ path, message: "got secret-1" }], "secret-2"),
          ),
        );

        assert.match(error.message, /REDACTED/);
        assert.doesNotMatch(printable(error), /secret-/);
      }
    }
  });

  it("rejects with a TypeError when the schema has no parse method", async () => {
    for (const schema of [undefined, null, {}, () => ({})]) {
      await assert.rejects(bodyMatchesSchema({}, schema), {
        name: "TypeError",
        message: "bodyMatchesSchema expects a schema with a parse(body) method",
      });
    }
  });
});
